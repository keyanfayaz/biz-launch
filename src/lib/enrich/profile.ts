import { desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import {
  businessTags,
  businesses,
  evidence,
  profiles,
  tags,
  type RevenueBand,
  type RevenueInfo,
} from "@/db/schema";
import { MODELS, structured } from "@/lib/llm/claude";
import { TagCache, setTierTags, slugify, type TagInput } from "@/lib/taxonomy/tags";
import { collectEvidence } from "./collect";

export const REVENUE_BANDS: RevenueBand[] = ["lt1m", "1to5m", "5to10m", "10to50m", "gt50m"];
export const REVENUE_BAND_LABEL: Record<RevenueBand, string> = {
  lt1m: "< $1M",
  "1to5m": "$1–5M",
  "5to10m": "$5–10M",
  "10to50m": "$10–50M",
  gt50m: "$50M+",
};

export function bandForAmount(usd: number): RevenueBand {
  if (usd < 1_000_000) return "lt1m";
  if (usd < 5_000_000) return "1to5m";
  if (usd < 10_000_000) return "5to10m";
  if (usd < 50_000_000) return "10to50m";
  return "gt50m";
}

const CHANNELS = [
  "walk_in",
  "appointments",
  "delivery",
  "takeout",
  "catering",
  "online_ordering",
  "ecommerce",
  "subscription",
  "wholesale",
  "events",
  "mobile_service",
  "social_media",
  "marketplace_apps",
] as const;

const BUSINESS_MODELS = [
  "retail",
  "food_service",
  "personal_service",
  "professional_service",
  "trades_service",
  "healthcare",
  "hospitality",
  "membership",
  "b2b",
  "manufacturing",
  "other",
] as const;

export const ProfileSchema = z.object({
  summary: z.string().describe("2–3 sentences: what the business does, for whom, and what stands out."),
  naics: z.string().describe("Best-fit 6-digit 2022 NAICS code."),
  offerings: z
    .array(z.string())
    .describe("Products/services as short lowercase noun phrases, e.g. 'espresso drinks', 'gluten-free pastries'."),
  customer_segments: z
    .array(z.string())
    .describe("Who buys, as short lowercase phrases, e.g. 'remote workers', 'families with kids', 'small businesses'."),
  price_tier: z.enum(["1", "2", "3", "4", "unknown"]).describe("1 = budget … 4 = premium, relative to its category."),
  business_model: z.enum(BUSINESS_MODELS),
  channels: z.array(z.enum(CHANNELS)),
  attributes: z
    .array(z.string())
    .describe("Distinctive traits as short lowercase phrases, e.g. 'locally roasted', 'dog friendly', 'women-owned'."),
  strengths: z.array(z.string()).describe("What customers or press praise, from the evidence. Max 5."),
  complaints: z.array(z.string()).describe("Recurring criticisms in the evidence. Max 5. Empty if none."),
  signals: z.object({
    hiring: z.boolean(),
    expanding: z.boolean().describe("New locations, renovations, new product lines in the last 3 years."),
    recent_news: z.array(z.string()).describe("Notable dated events from the evidence, newest first. Max 4."),
  }),
  employees: z.object({ min: z.number().nullable(), max: z.number().nullable() }),
  ownership: z.enum(["independent", "franchise", "chain_owned", "unknown"]),
  year_founded: z.number().nullable(),
  revenue: z.object({
    kind: z.enum(["reported", "estimated", "unknown"]),
    amount_usd: z.number().nullable().describe("Only for kind=reported: the figure as published."),
    year: z.number().nullable().describe("Only for kind=reported: the year the figure covers."),
    band: z.enum(REVENUE_BANDS as [RevenueBand, ...RevenueBand[]]).nullable(),
    confidence: z.enum(["low", "medium", "high"]).nullable(),
    rationale: z.string().describe("One or two sentences on what the figure or estimate rests on."),
    evidence_refs: z.array(z.string()).describe("Evidence ids (e.g. 'E3') the revenue rests on."),
  }),
  identity_mismatch: z
    .boolean()
    .describe("True if most evidence is about a different business with a similar name."),
});
export type ProfileOutput = z.infer<typeof ProfileSchema>;

export const SYSTEM = `You build factual profiles of local businesses from web evidence, for a market-intelligence tool that compares businesses in the same area.

Rules:
- Use only the evidence provided plus the listing data. Never invent facts, prices, people, or figures. If something is not in the evidence, leave the list empty or use "unknown"/null.
- Evidence about a different business that merely shares the name (another city, a person, a product) must be ignored. If most of it is about a different business, set identity_mismatch to true.
- Write offerings, customer segments and attributes as short, lowercase, generic noun phrases so they compare across businesses ("cold brew", not "Our famous Cold Brew!"). Reuse phrases from the vocabulary list in the request when they fit.
- Price tier is relative to the business's own category (a $6 latte is tier 2 for a coffee shop).

Revenue (annual, USD):
- kind "reported": only when the evidence states a revenue or sales figure for this business (press, ranked lists such as Inc. 5000, filings, a parent company's reports). Give amount_usd and year, cite the evidence ids, set band from the amount.
- kind "estimated": otherwise, when there is a reasonable basis. Reason from employee count and hiring, number of locations, ownership, price tier, review volume, years operating, and typical revenue per employee for the industry (e.g. full-service restaurants ~$70–90k per employee, coffee shops ~$50–70k, professional services ~$120–200k, retail ~$150–250k). Give a band, a confidence, and the evidence ids you relied on.
- A location owned by a national chain or public company takes the parent company's revenue: kind "estimated" (or "reported" if the parent's figure is in the evidence), band "gt50m".
- kind "unknown": when there is no reasonable basis. Do not guess wildly; a low-confidence band is fine when there is some basis.

Cite evidence by its id (E1, E2, …) exactly as given.`;

/** Builds the per-business prompt; evidence gets short ids so Claude can cite it. */
export function buildPrompt(
  b: typeof businesses.$inferSelect,
  ev: Array<{ ref: string; url: string; title: string | null; kind: string; publishedDate: string | null; content: string }>,
  vocabulary: string[],
): string {
  const listing = {
    name: b.name,
    category: b.primaryCategory,
    categories: b.categories,
    address: [b.address, b.city, b.region, b.postcode].filter(Boolean).join(", "),
    website: b.websiteUrl,
    phone: b.phone,
    brand: b.brand,
    listed_as_chain: b.isChain,
  };
  const evText = ev
    .map(
      (e) =>
        `<evidence id="${e.ref}" kind="${e.kind}" url="${e.url}"${e.publishedDate ? ` date="${e.publishedDate}"` : ""}>\n${e.title ? `${e.title}\n` : ""}${e.content}\n</evidence>`,
    )
    .join("\n");
  return `<listing>\n${JSON.stringify(listing, null, 1)}\n</listing>\n\n<vocabulary>\n${vocabulary.join(", ")}\n</vocabulary>\n\n${evText || "<no web evidence found/>"}\n\nProfile this business.`;
}

/** The most-used offering/segment/attribute phrases, so new profiles reuse them. */
export async function vocabulary(limit = 150): Promise<string[]> {
  const rows = await db
    .select({ label: tags.label, n: sql<number>`count(*)` })
    .from(businessTags)
    .innerJoin(tags, eq(tags.id, businessTags.tagId))
    .where(inArray(tags.facet, ["offering", "segment", "attribute"]))
    .groupBy(tags.id)
    .orderBy(desc(sql`count(*)`))
    .limit(limit);
  return rows.map((r) => r.label);
}

export type EnrichResult = {
  businessId: string;
  ranClaude: boolean;
  reason: string;
  evidence: number;
  revenue?: RevenueInfo;
};

/**
 * Deep-enriches one business: Tavily evidence → Claude profile → tags. With `force` false, Claude only
 * re-runs when the business's own website content changed since the last profile.
 */
export async function deepEnrich(
  businessId: string,
  /** force: re-run Claude even if the site is unchanged. refetch: pay for fresh evidence even if it is under 24h old. */
  opts: { force?: boolean; refetch?: boolean; ref?: string } = {},
): Promise<EnrichResult> {
  const ref = opts.ref ?? businessId;
  const [b] = await db.select().from(businesses).where(eq(businesses.id, businessId));
  if (!b) throw new Error(`Business ${businessId} not found`);
  const [prev] = await db.select().from(profiles).where(eq(profiles.businessId, businessId));

  // Checked before spending anything: an owner-edited profile is only rebuilt on request.
  if (prev?.ownerEdited && !opts.force) {
    return { businessId, ranClaude: false, reason: "profile edited by owner", evidence: 0 };
  }
  const collected = await collectEvidence(businessId, { ref, refetch: opts.refetch });
  if (prev && !opts.force && prev.contentHash === collected.siteHash && collected.websitePages > 0) {
    return {
      businessId,
      ranClaude: false,
      reason: collected.reused ? "profiled from evidence fetched in the last 24 hours" : "website unchanged",
      evidence: collected.ids.length,
    };
  }

  const evRows = collected.ids.length
    ? await db.select().from(evidence).where(inArray(evidence.id, collected.ids))
    : [];
  const refToId = new Map<string, string>();
  const ev = evRows.map((e, i) => {
    const r = `E${i + 1}`;
    refToId.set(r, e.id);
    return { ref: r, url: e.url, title: e.title, kind: e.kind, publishedDate: e.publishedDate, content: e.content };
  });

  const out = await structured({
    model: MODELS.tagging,
    system: SYSTEM,
    user: buildPrompt(b, ev, await vocabulary()),
    schema: ProfileSchema,
    effort: "medium",
    maxTokens: 8_000,
    budgetUsd: 0.15,
    operation: "profile",
    ref,
  });

  await saveProfile(b, out, refToId, collected.siteHash);
  const [saved] = await db.select().from(profiles).where(eq(profiles.businessId, businessId));
  return {
    businessId,
    ranClaude: true,
    reason: out.identity_mismatch ? "evidence mostly about a different business" : "profiled",
    evidence: collected.ids.length,
    revenue: saved?.revenue,
  };
}

export function normalizeRevenue(r: ProfileOutput["revenue"], refToId: Map<string, string>): RevenueInfo {
  const evidenceIds = r.evidence_refs.map((x) => refToId.get(x.trim())).filter((x): x is string => Boolean(x));
  if (r.kind === "reported" && r.amount_usd && r.amount_usd > 0 && evidenceIds.length) {
    return {
      kind: "reported",
      amountUsd: r.amount_usd,
      year: r.year,
      band: bandForAmount(r.amount_usd),
      confidence: "high",
      rationale: r.rationale,
      evidenceIds,
    };
  }
  if ((r.kind === "estimated" || r.kind === "reported") && r.band) {
    return {
      kind: "estimated",
      amountUsd: null,
      year: null,
      band: r.band,
      confidence: r.confidence ?? "low",
      rationale: r.rationale,
      evidenceIds,
    };
  }
  return { kind: "unknown", band: null, confidence: null, rationale: r.rationale, evidenceIds };
}

async function saveProfile(
  b: typeof businesses.$inferSelect,
  out: ProfileOutput,
  refToId: Map<string, string>,
  siteHash: string,
): Promise<void> {
  const revenue = normalizeRevenue(out.revenue, refToId);
  const tier = out.price_tier === "unknown" ? null : Number(out.price_tier);
  const row = {
    summary: out.summary,
    offerings: out.offerings.slice(0, 25),
    customerSegments: out.customer_segments.slice(0, 15),
    priceTier: tier,
    businessModel: out.business_model,
    channels: out.channels,
    attributes: out.attributes.slice(0, 15),
    strengths: out.strengths.slice(0, 5),
    complaints: out.complaints.slice(0, 5),
    signals: { hiring: out.signals.hiring, expanding: out.signals.expanding, recentNews: out.signals.recent_news.slice(0, 4) },
    employeeMin: out.employees.min,
    employeeMax: out.employees.max,
    ownership: out.ownership,
    yearFounded: out.year_founded,
    revenue,
    revenueBand: revenue.band ?? null,
    revenueKind: revenue.kind,
    model: MODELS.tagging,
    contentHash: siteHash,
    enrichedAt: new Date(),
  };

  const tagInput: TagInput[] = [
    ...row.offerings.map((s) => ({ facet: "offering" as const, slug: slugify(s), label: s })),
    ...row.customerSegments.map((s) => ({ facet: "segment" as const, slug: slugify(s), label: s })),
    ...row.attributes.map((s) => ({ facet: "attribute" as const, slug: slugify(s), label: s })),
    ...row.channels.map((s) => ({ facet: "channel" as const, slug: s })),
    { facet: "model" as const, slug: out.business_model },
    ...(tier ? [{ facet: "price" as const, slug: `tier_${tier}`, label: "$".repeat(tier) }] : []),
  ];

  await db.transaction(async (tx) => {
    await tx
      .insert(profiles)
      .values({ businessId: b.id, ...row })
      .onConflictDoUpdate({ target: profiles.businessId, set: row });
    const naics = /^\d{4,6}$/.test(out.naics) && !out.identity_mismatch ? out.naics : b.naics;
    await tx
      .update(businesses)
      .set({
        profileTier: "deep",
        naics,
        ...(out.ownership === "chain_owned" || out.ownership === "franchise" ? { isChain: true } : {}),
      })
      .where(eq(businesses.id, b.id));
    if (!out.identity_mismatch) await setTierTags(tx, new TagCache(tx), b.id, "deep", tagInput);
  });
}
