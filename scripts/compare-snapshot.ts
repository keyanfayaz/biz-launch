/**
 * Builds src/data/compare.json for the "How it works" page: for a few deep-profiled businesses, what Claude
 * is given and what it concludes WITHOUT Tavily (map listing only) versus WITH Tavily (listing + web evidence).
 * The "without" profile is a real Claude call with the same system prompt and an empty evidence list
 * (≈$0.01–0.02 each). The "with" profile is the one already stored.
 *
 *   npx tsx --env-file=.env scripts/compare-snapshot.ts            (my business + one more)
 *   npx tsx --env-file=.env scripts/compare-snapshot.ts --ids=a,b
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, evidence, profiles, type RevenueInfo } from "@/db/schema";
import { MODELS, structured } from "@/lib/llm/claude";
import { ProfileSchema, SYSTEM, buildPrompt, normalizeRevenue, vocabulary, type ProfileOutput } from "@/lib/enrich/profile";
import { tagsFor } from "@/lib/taxonomy/tags";

const SNIPPET = 280;

type P = {
  summary: string;
  offerings: string[];
  segments: string[];
  priceTier: number | null;
  businessModel: string | null;
  channels: string[];
  attributes: string[];
  strengths: string[];
  complaints: string[];
  hiring: boolean;
  expanding: boolean;
  recentNews: string[];
  employees: string | null;
  ownership: string | null;
  yearFounded: number | null;
  revenue: Pick<RevenueInfo, "kind" | "band" | "confidence" | "rationale">;
};

const emp = (min: number | null, max: number | null) =>
  min == null && max == null ? null : min === max || max == null ? `${min}` : min == null ? `≤${max}` : `${min}–${max}`;

function fromOutput(o: ProfileOutput): P {
  const r = normalizeRevenue(o.revenue, new Map());
  return {
    summary: o.summary,
    offerings: o.offerings,
    segments: o.customer_segments,
    priceTier: o.price_tier === "unknown" ? null : Number(o.price_tier),
    businessModel: o.business_model,
    channels: o.channels,
    attributes: o.attributes,
    strengths: o.strengths,
    complaints: o.complaints,
    hiring: o.signals.hiring,
    expanding: o.signals.expanding,
    recentNews: o.signals.recent_news,
    employees: emp(o.employees.min, o.employees.max),
    ownership: o.ownership,
    yearFounded: o.year_founded,
    revenue: { kind: r.kind, band: r.band, confidence: r.confidence, rationale: r.rationale },
  };
}

function fromRow(p: typeof profiles.$inferSelect): P {
  return {
    summary: p.summary ?? "",
    offerings: p.offerings ?? [],
    segments: p.customerSegments ?? [],
    priceTier: p.priceTier ?? null,
    businessModel: p.businessModel ?? null,
    channels: p.channels ?? [],
    attributes: p.attributes ?? [],
    strengths: p.strengths ?? [],
    complaints: p.complaints ?? [],
    hiring: Boolean(p.signals?.hiring),
    expanding: Boolean(p.signals?.expanding),
    recentNews: p.signals?.recentNews ?? [],
    employees: emp(p.employeeMin ?? null, p.employeeMax ?? null),
    ownership: p.ownership ?? null,
    yearFounded: p.yearFounded ?? null,
    revenue: {
      kind: p.revenue?.kind ?? "unknown",
      band: p.revenue?.band ?? null,
      confidence: p.revenue?.confidence ?? null,
      rationale: p.revenue?.rationale ?? "",
    },
  };
}

const { values } = parseArgs({ options: { ids: { type: "string" } } });
let ids = values.ids?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
if (!ids.length) {
  const deep = await db
    .select({ id: businesses.id, isMine: businesses.isMine, n: profiles.businessId })
    .from(businesses)
    .innerJoin(profiles, eq(profiles.businessId, businesses.id))
    .orderBy(desc(businesses.isMine));
  ids = deep.slice(0, 2).map((d) => d.id);
}
if (!ids.length) throw new Error("No deep-profiled businesses yet: run an analysis or smoke:enrich first.");

const vocab = await vocabulary();
const out = [];
for (const id of ids) {
  const [b] = await db.select().from(businesses).where(eq(businesses.id, id));
  const [p] = await db.select().from(profiles).where(eq(profiles.businessId, id));
  if (!b || !p) {
    console.warn(`skip ${id}: no business or no deep profile`);
    continue;
  }
  const ev = await db.select().from(evidence).where(inArray(evidence.businessId, [id]));
  const tags = (await tagsFor(db, [id])).get(id) ?? [];

  const fullEv = ev.map((e, i) => ({
    ref: `E${i + 1}`,
    url: e.url,
    title: e.title,
    kind: e.kind,
    publishedDate: e.publishedDate,
    content: e.content,
  }));
  const promptWithout = buildPrompt(b, [], vocab);
  const promptWith = buildPrompt(b, fullEv, vocab);
  const promptWithShort = buildPrompt(
    b,
    fullEv.map((e) => ({ ...e, content: e.content.slice(0, 160).replace(/\s+/g, " ") + (e.content.length > 160 ? " …" : "") })),
    vocab.slice(0, 12),
  );

  console.log(`without-Tavily profile for ${b.name}…`);
  const without = await structured({
    model: MODELS.tagging,
    system: SYSTEM,
    user: promptWithout,
    schema: ProfileSchema,
    effort: "medium",
    maxTokens: 8_000,
    budgetUsd: 0.1,
    operation: "compare:without",
    ref: "compare-snapshot",
  });

  out.push({
    id: b.id,
    name: b.name,
    isMine: b.isMine,
    category: b.primaryCategory,
    address: [b.address, b.city, b.region].filter(Boolean).join(", "),
    website: b.websiteUrl,
    evidence: ev.map((e) => ({
      kind: e.kind,
      url: e.url,
      title: e.title,
      date: e.publishedDate,
      snippet: e.content.replace(/\s+/g, " ").slice(0, SNIPPET) + (e.content.length > SNIPPET ? " …" : ""),
      chars: e.content.length,
    })),
    prompt: {
      withoutChars: promptWithout.length,
      withChars: promptWith.length,
      without: promptWithout.replace(/<vocabulary>\n[\s\S]*?\n<\/vocabulary>/, `<vocabulary>\n${vocab.slice(0, 12).join(", ")}, …\n</vocabulary>`),
      withShort: promptWithShort,
    },
    tags: {
      light: tags.filter((t) => t.tier === "light").length,
      deep: tags.filter((t) => t.tier === "deep").length,
    },
    without: fromOutput(without),
    with: fromRow(p),
  });
}

writeFileSync(
  new URL("../src/data/compare.json", import.meta.url),
  JSON.stringify({ generatedAt: new Date().toISOString(), model: MODELS.tagging, businesses: out }, null, 1),
);
console.log(`wrote src/data/compare.json (${out.length} businesses)`);
process.exit(0);
