/**
 * The network page: your business at the center, what is known about it (its tags), and the nearby
 * businesses that compete with it, could partner with or buy from it, or can help it. Plus two on-demand,
 * cached Claude results: a pairwise comparison with one business, and a business's profile as Claude would
 * write it from the map listing alone (to show what Tavily's web evidence adds).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import {
  aiResults,
  businesses,
  evidence,
  profiles,
  type ComparisonPoint,
  type ComparisonSource,
  type PairComparison,
  type ScoreBreakdown,
} from "@/db/schema";
import { features, loadCandidates, type Candidate } from "@/lib/analysis/run";
import { ProfileSchema, SYSTEM as PROFILE_SYSTEM, buildPrompt, normalizeRevenue, vocabulary, type ProfileOutput } from "@/lib/enrich/profile";
import { haversineM } from "@/lib/geo";
import { helpersFor } from "@/lib/helpers";
import { HttpError } from "@/lib/http";
import { MODELS, structured } from "@/lib/llm/claude";
import { competitorScore, complementScore } from "@/lib/match/score";
import { tagsFor, type BusinessTag } from "@/lib/taxonomy/tags";

type Biz = typeof businesses.$inferSelect;
type Prof = typeof profiles.$inferSelect;

/** Tag facets that describe what a business is like (industry tags are the category tree: not shown). */
const FACETS = ["offering", "segment", "attribute", "channel"] as const;
const tagKey = (t: { facet: string; slug: string }) => `${t.facet}:${t.slug}`;

export type ProfileLite = {
  summary: string;
  offerings: string[];
  segments: string[];
  priceTier: number | null;
  channels: string[];
  attributes: string[];
  strengths: string[];
  complaints: string[];
  hiring: boolean;
  expanding: boolean;
  recentNews: string[];
  employees: string | null;
  ownership: string | null;
  revenue: { kind: string; band: string | null; confidence: string | null; rationale: string };
};

const emp = (min: number | null, max: number | null) =>
  min == null && max == null ? null : min === max || max == null ? `${min}` : min == null ? `up to ${max}` : `${min}–${max}`;

function liteFromRow(p: Prof): ProfileLite {
  return {
    summary: p.summary,
    offerings: p.offerings,
    segments: p.customerSegments,
    priceTier: p.priceTier,
    channels: p.channels,
    attributes: p.attributes,
    strengths: p.strengths,
    complaints: p.complaints,
    hiring: p.signals.hiring,
    expanding: p.signals.expanding,
    recentNews: p.signals.recentNews,
    employees: emp(p.employeeMin, p.employeeMax),
    ownership: p.ownership,
    revenue: { kind: p.revenue.kind, band: p.revenue.band ?? null, confidence: p.revenue.confidence ?? null, rationale: p.revenue.rationale ?? "" },
  };
}

function liteFromOutput(o: ProfileOutput): ProfileLite {
  const r = normalizeRevenue(o.revenue, new Map());
  return {
    summary: o.summary,
    offerings: o.offerings,
    segments: o.customer_segments,
    priceTier: o.price_tier === "unknown" ? null : Number(o.price_tier),
    channels: o.channels,
    attributes: o.attributes,
    strengths: o.strengths,
    complaints: o.complaints,
    hiring: o.signals.hiring,
    expanding: o.signals.expanding,
    recentNews: o.signals.recent_news,
    employees: emp(o.employees.min, o.employees.max),
    ownership: o.ownership,
    revenue: { kind: r.kind, band: r.band ?? null, confidence: r.confidence ?? null, rationale: r.rationale ?? "" },
  };
}

export type StoredPair = PairComparison & { createdAt: number };
export type StoredNoTavily = { profile: ProfileLite; createdAt: number };
export type EvidenceLink = { title: string | null; url: string; date: string | null; kind: string };

export type NetNode = {
  id: string;
  name: string;
  category: string | null;
  relation: "competitor" | "partner" | "helps";
  score: number;
  breakdown: ScoreBreakdown;
  distanceM: number;
  isChain: boolean;
  profile: ProfileLite | null;
  sharedTags: string[];
  helpNote: string | null;
  evidence: EvidenceLink[];
  evidenceCount: number;
  comparison: StoredPair | null;
  noTavily: StoredNoTavily | null;
};

export type NetTag = { key: string; facet: string; label: string; sharedBy: number };

export type Network = {
  radiusM: number;
  base: {
    id: string;
    name: string;
    category: string | null;
    profile: ProfileLite | null;
    ownerProvided: boolean;
    evidence: EvidenceLink[];
    evidenceCount: number;
    noTavily: StoredNoTavily | null;
  };
  tags: NetTag[];
  nodes: NetNode[];
};

const KIND_RANK: Record<string, number> = { news: 0, mention: 1, website: 2, listing: 3 };

async function evidenceByBusiness(ids: string[]): Promise<Map<string, Array<typeof evidence.$inferSelect>>> {
  const out = new Map<string, Array<typeof evidence.$inferSelect>>();
  if (!ids.length) return out;
  const rows = await db.select().from(evidence).where(inArray(evidence.businessId, ids));
  for (const r of rows) {
    if (!r.businessId) continue;
    const list = out.get(r.businessId) ?? [];
    list.push(r);
    out.set(r.businessId, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => (KIND_RANK[a.kind] ?? 4) - (KIND_RANK[b.kind] ?? 4) || (b.publishedDate ?? "").localeCompare(a.publishedDate ?? ""));
  }
  return out;
}

const link = (e: typeof evidence.$inferSelect): EvidenceLink => ({ title: e.title, url: e.url, date: e.publishedDate, kind: e.kind });

async function latest(kind: "pair" | "no_tavily", businessId: string, otherId: string | null) {
  const [row] = await db
    .select()
    .from(aiResults)
    .where(
      and(
        eq(aiResults.kind, kind),
        eq(aiResults.businessId, businessId),
        otherId ? eq(aiResults.otherBusinessId, otherId) : isNull(aiResults.otherBusinessId),
      ),
    )
    .orderBy(desc(aiResults.createdAt))
    .limit(1);
  return row ?? null;
}

/** The graph for one business: up to ~30 related businesses within the radius, and the tags it shares with them. */
export async function networkFor(baseId: string, radiusM: number): Promise<Network> {
  const [b] = await db.select().from(businesses).where(eq(businesses.id, baseId));
  if (!b) throw new HttpError(404, "Business not found");
  const [p] = await db.select().from(profiles).where(eq(profiles.businessId, baseId));
  const baseTags = ((await tagsFor(db, [baseId])).get(baseId) ?? []).filter((t) => (FACETS as readonly string[]).includes(t.facet));
  const baseF = features(b, p ?? null, baseTags, 0);
  const baseKeys = new Set(baseTags.map(tagKey));

  const all = await loadCandidates(b, radiusM);
  const scored = all.map((c) => ({ c, comp: competitorScore(baseF, c.f, radiusM), compl: complementScore(baseF, c.f, radiusM) }));
  const picked = new Map<string, { c: Candidate; relation: NetNode["relation"]; score: number; breakdown: ScoreBreakdown; helpNote: string | null }>();

  // Businesses with a web profile: what is known about them is what makes the graph useful.
  // A partner must share a trait with you or at least have a real profile (a different offer alone, from an empty profile, is noise).
  const deep = scored
    .filter((s) => s.c.p)
    .map((s) => {
      const competitor = s.comp.score >= 0.35 && s.comp.score >= s.compl.score;
      const sc = competitor ? s.comp : s.compl;
      const shares = s.c.tags.some((t) => baseKeys.has(tagKey(t)));
      return { s, relation: (competitor ? "competitor" : "partner") as NetNode["relation"], sc, shares };
    })
    .filter((d) => d.relation === "competitor" || d.shares || (d.s.c.p?.offerings.length ?? 0) > 0)
    .sort((x, y) => y.sc.score - x.sc.score)
    .slice(0, 18);
  for (const d of deep) picked.set(d.s.c.b.id, { c: d.s.c, relation: d.relation, score: d.sc.score, breakdown: d.sc.breakdown, helpNote: null });

  // Close competitors known only from map data.
  for (const s of scored
    .filter((s) => !s.c.p && !picked.has(s.c.b.id) && s.comp.score >= 0.45)
    .sort((x, y) => y.comp.score - x.comp.score)
    .slice(0, 6)) {
    picked.set(s.c.b.id, { c: s.c, relation: "competitor", score: s.comp.score, breakdown: s.comp.breakdown, helpNote: null });
  }

  // One business per kind of help (marketing, printing, suppliers, …).
  const byId = new Map(all.map((c) => [c.b.id, c]));
  const { groups } = await helpersFor(baseId, radiusM, 3);
  for (const g of groups) {
    const h = g.items.find((i) => !picked.has(i.id) && byId.has(i.id));
    if (!h) continue;
    const c = byId.get(h.id)!;
    const closeness = Math.round(Math.exp(-h.distanceM / Math.max(radiusM / 2, 100)) * 1000) / 1000;
    picked.set(h.id, { c, relation: "helps", score: closeness, breakdown: { distance: closeness }, helpNote: `${g.label}: ${h.why}` });
  }

  const ids = [...picked.keys()];
  const ev = await evidenceByBusiness([baseId, ...ids]);
  const pairs = await db
    .select()
    .from(aiResults)
    .where(and(eq(aiResults.kind, "pair"), eq(aiResults.businessId, baseId)))
    .orderBy(desc(aiResults.createdAt));
  const pairBy = new Map<string, StoredPair>();
  for (const r of pairs) {
    if (r.otherBusinessId && !pairBy.has(r.otherBusinessId)) {
      pairBy.set(r.otherBusinessId, { ...(r.result as unknown as PairComparison), createdAt: r.createdAt.getTime() });
    }
  }
  const noT = await db
    .select()
    .from(aiResults)
    .where(and(eq(aiResults.kind, "no_tavily"), inArray(aiResults.businessId, [baseId, ...ids])))
    .orderBy(desc(aiResults.createdAt));
  const noTBy = new Map<string, StoredNoTavily>();
  for (const r of noT) {
    if (!noTBy.has(r.businessId)) noTBy.set(r.businessId, { profile: r.result as unknown as ProfileLite, createdAt: r.createdAt.getTime() });
  }

  const sharedCount = new Map<string, number>();
  const nodes: NetNode[] = ids.map((id) => {
    const x = picked.get(id)!;
    const shared = [...new Set(x.c.tags.map(tagKey))].filter((k) => baseKeys.has(k));
    for (const k of shared) sharedCount.set(k, (sharedCount.get(k) ?? 0) + 1);
    const list = ev.get(id) ?? [];
    return {
      id,
      name: x.c.b.name,
      category: x.c.b.primaryCategory,
      relation: x.relation,
      score: x.score,
      breakdown: x.breakdown,
      distanceM: Math.round(x.c.distanceM),
      isChain: x.c.b.isChain,
      profile: x.c.p ? liteFromRow(x.c.p) : null,
      sharedTags: shared,
      helpNote: x.helpNote,
      evidence: list.slice(0, 4).map(link),
      evidenceCount: list.length,
      comparison: pairBy.get(id) ?? null,
      noTavily: noTBy.get(id) ?? null,
    };
  });

  const seen = new Set<string>();
  const tags: NetTag[] = baseTags
    .filter((t) => !seen.has(tagKey(t)) && seen.add(tagKey(t)))
    .map((t) => ({ key: tagKey(t), facet: t.facet, label: t.label, sharedBy: sharedCount.get(tagKey(t)) ?? 0 }))
    .sort((x, y) => y.sharedBy - x.sharedBy)
    .slice(0, 24);

  const baseEv = ev.get(baseId) ?? [];
  return {
    radiusM,
    base: {
      id: b.id,
      name: b.name,
      category: b.primaryCategory,
      profile: p ? liteFromRow(p) : null,
      ownerProvided: Boolean(p?.ownerEdited) || b.coordsSource === "user",
      evidence: baseEv.slice(0, 4).map(link),
      evidenceCount: baseEv.length,
      noTavily: noTBy.get(baseId) ?? null,
    },
    tags,
    nodes,
  };
}

// ---------------------------------------------------------------------------------------------------
// Pairwise comparison (Claude Sonnet, cached)

const Point = z.object({
  text: z.string().describe("One or two sentences, using business names."),
  sources: z.array(z.string()).describe('E-ids of the web evidence, or "P0"/"P1" when the point comes from B0\'s or B1\'s profile.'),
});

const PairSchema = z.object({
  headline: z.string().describe("One sentence for B0's owner: how B1 relates to them and the most useful takeaway."),
  relationship: z.enum(["competitor", "partner", "supplier", "customer", "peer", "unrelated"]),
  similarities: z.array(Point).describe("2–5 things B0 and B1 genuinely have in common: customers, offerings, positioning, price, location."),
  differences: z.array(Point).describe("2–5 meaningful differences."),
  their_moves: z.array(Point).describe("Up to 4 things B1 has been doing lately (launches, news, hiring, expansion, events). Empty if the evidence shows nothing recent."),
  opportunities: z
    .array(Point.extend({ title: z.string().describe("Under 70 characters.") }))
    .describe("2–4 concrete things B0 could do about B1 this quarter: differentiate, compete, partner, refer, sell to them, buy from them."),
});

const PAIR_SYSTEM = `You compare two local businesses for the owner of the first one (B0), to show how the second (B1) relates to them and what to do about it.

Rules:
- Use only the profiles, scores and evidence given. Every point must cite its sources: E-ids for web evidence, P0 or P1 for a fact taken from B0's or B1's profile. If you can't source a point, leave it out.
- Write business names in the text, never B-ids, E-ids or P-ids.
- Be specific and practical: name the offering, the customer group, the price point. No generic advice.
- Revenue marked "est." is an estimate; never present it as fact.`;

function promptBiz(ref: string, b: Biz, p: Prof | null, tags: BusinessTag[], distanceM: number | null) {
  const profile = p
    ? JSON.stringify({
        summary: p.summary,
        offerings: p.offerings,
        customer_segments: p.customerSegments,
        price_tier: p.priceTier,
        channels: p.channels,
        attributes: p.attributes,
        strengths: p.strengths,
        complaints: p.complaints,
        signals: p.signals,
        employees: emp(p.employeeMin, p.employeeMax),
        ownership: p.ownership,
        revenue: p.revenue.band ? `${p.revenue.band} ${p.revenue.kind === "reported" ? "reported" : "est."}` : "unknown",
      })
    : JSON.stringify({ tags: tags.map((t) => `${t.facet}:${t.label}`) });
  return `<business id="${ref}" name="${b.name}" category="${b.primaryCategory ?? "unknown"}"${distanceM != null ? ` distance_m="${Math.round(distanceM)}"` : ""}${b.isChain ? ` chain="true"` : ""}>\n${profile}\n</business>`;
}

function fixNames(text: string, names: Record<string, string>): string {
  return text
    .replace(/\s*\((?:B|P)[01]\)/g, "")
    .replace(/\b(?:B|P)([01])\b/g, (_, n: string) => names[n] ?? _)
    .replace(/\s*\(E\d+(?:,\s*E\d+)*\)/g, "");
}

/** Compares a business with one other, citing evidence. Cached: a stored result is returned unless `force`. */
export async function comparePair(baseId: string, otherId: string, force = false): Promise<StoredPair> {
  if (!force) {
    const hit = await latest("pair", baseId, otherId);
    if (hit) return { ...(hit.result as unknown as PairComparison), createdAt: hit.createdAt.getTime() };
  }
  const load = async (id: string) => {
    const [b] = await db.select().from(businesses).where(eq(businesses.id, id));
    if (!b) throw new HttpError(404, "Business not found");
    const [p] = await db.select().from(profiles).where(eq(profiles.businessId, id));
    const tags = (await tagsFor(db, [id])).get(id) ?? [];
    return { b, p: p ?? null, tags };
  };
  const [A, B] = await Promise.all([load(baseId), load(otherId)]);
  const distanceM = haversineM(A.b, B.b);
  const fa = features(A.b, A.p, A.tags, 0);
  const fb = features(B.b, B.p, B.tags, distanceM);
  const radius = Math.max(1_609, distanceM * 1.2);
  const scores = { competitor: competitorScore(fa, fb, radius), complement: complementScore(fa, fb, radius) };

  const ev = await evidenceByBusiness([baseId, otherId]);
  const refs = new Map<string, ComparisonSource>();
  const evText: string[] = [];
  for (const [who, id] of [["B0", baseId], ["B1", otherId]] as const) {
    for (const e of (ev.get(id) ?? []).slice(0, 8)) {
      const ref = `E${refs.size + 1}`;
      refs.set(ref, { label: e.title || new URL(e.url).hostname, url: e.url, evidenceId: e.id });
      evText.push(
        `<evidence id="${ref}" about="${who}" kind="${e.kind}"${e.publishedDate ? ` date="${e.publishedDate}"` : ""} url="${e.url}">\n${e.title ? `${e.title}\n` : ""}${e.content.slice(0, 1_200)}\n</evidence>`,
      );
    }
  }
  refs.set("P0", { label: `${A.b.name} profile` });
  refs.set("P1", { label: `${B.b.name} profile` });

  const shared = A.tags.filter((t) => B.tags.some((u) => u.facet === t.facet && u.slug === t.slug) && t.facet !== "industry");
  const user = `${promptBiz("B0", A.b, A.p, A.tags, null)}\n${promptBiz("B1", B.b, B.p, B.tags, distanceM)}\n\n<computed>\n${JSON.stringify({ shared_tags: shared.map((t) => `${t.facet}:${t.label}`), competitor_score: scores.competitor, partner_score: scores.complement })}\n</computed>\n\n<evidence_list>\n${evText.join("\n") || "(no web evidence)"}\n</evidence_list>\n\nCompare B1 with B0 for B0's owner.`;

  const out = await structured({
    model: MODELS.tagging,
    system: PAIR_SYSTEM,
    user,
    schema: PairSchema,
    effort: "medium",
    maxTokens: 6_000,
    budgetUsd: 0.1,
    operation: "network:pair",
    ref: `pair:${baseId}:${otherId}`,
  });

  const names = { "0": A.b.name, "1": B.b.name };
  const ground = <T extends { text: string; sources: string[] }>(pts: T[]) =>
    pts
      .map((x) => ({ ...x, text: fixNames(x.text, names), sources: [...new Set(x.sources.map((s) => s.trim()))].map((s) => refs.get(s)).filter((s): s is ComparisonSource => Boolean(s)) }))
      .filter((x) => x.sources.length > 0);
  const result: PairComparison = {
    headline: fixNames(out.headline, names),
    relationship: out.relationship,
    similarities: ground(out.similarities) as ComparisonPoint[],
    differences: ground(out.differences) as ComparisonPoint[],
    theirMoves: ground(out.their_moves) as ComparisonPoint[],
    opportunities: ground(out.opportunities).map((o) => ({ ...o, title: fixNames(o.title, names) })),
  };
  const [row] = await db
    .insert(aiResults)
    .values({ kind: "pair", businessId: baseId, otherBusinessId: otherId, result: result as unknown as Record<string, unknown>, model: MODELS.tagging })
    .returning({ createdAt: aiResults.createdAt });
  return { ...result, createdAt: row.createdAt.getTime() };
}

// ---------------------------------------------------------------------------------------------------
// The profile without Tavily (Claude Sonnet on the map listing alone, cached)

/** What Claude writes about a business from its map listing only: same prompt as enrichment, no evidence. */
export async function profileWithoutTavily(businessId: string, force = false): Promise<StoredNoTavily> {
  if (!force) {
    const hit = await latest("no_tavily", businessId, null);
    if (hit) return { profile: hit.result as unknown as ProfileLite, createdAt: hit.createdAt.getTime() };
  }
  const [b] = await db.select().from(businesses).where(eq(businesses.id, businessId));
  if (!b) throw new HttpError(404, "Business not found");
  const out = await structured({
    model: MODELS.tagging,
    system: PROFILE_SYSTEM,
    user: buildPrompt(b, [], await vocabulary()),
    schema: ProfileSchema,
    effort: "medium",
    maxTokens: 8_000,
    budgetUsd: 0.1,
    operation: "network:no_tavily",
    ref: `no_tavily:${businessId}`,
  });
  const profile = liteFromOutput(out);
  const [row] = await db
    .insert(aiResults)
    .values({ kind: "no_tavily", businessId, result: profile as unknown as Record<string, unknown>, model: MODELS.tagging })
    .returning({ createdAt: aiResults.createdAt });
  return { profile, createdAt: row.createdAt.getTime() };
}
