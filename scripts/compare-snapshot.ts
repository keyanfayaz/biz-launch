/**
 * Builds src/data/compare.json for the "How it works" page. For a few businesses that already have web
 * evidence, it asks Claude for a profile twice in the same run, with the app's own instructions and prompt:
 * once with the map listing only (WITHOUT Tavily) and once with the listing plus the stored Tavily evidence
 * (WITH Tavily). Both calls also return which evidence ids Claude actually used, so the page can tell
 * retrieved sources apart from sources that shaped the profile. Nothing is written to the database.
 * Cost: ≈$0.03–0.06 per business.
 *
 *   npx tsx --env-file=.env scripts/compare-snapshot.ts            (my business + one more)
 *   npx tsx --env-file=.env scripts/compare-snapshot.ts --ids=a,b
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { businesses, evidence, profiles } from "@/db/schema";
import { MODELS, structured } from "@/lib/llm/claude";
import { ProfileSchema, SYSTEM, buildPrompt, normalizeRevenue, vocabulary, type ProfileOutput } from "@/lib/enrich/profile";
import { slugify, tagsFor } from "@/lib/taxonomy/tags";

const SNIPPET = 280;

/** The app's profile schema plus one field: which evidence ids the profile rests on. */
const CompareSchema = ProfileSchema.extend({
  used_evidence_refs: z
    .array(z.string())
    .describe("Every evidence id (E1, E2, …) that you used for any part of this profile. Empty if you used none."),
});

const emp = (min: number | null, max: number | null) =>
  min == null && max == null ? null : min === max || max == null ? `${min}` : min == null ? `≤${max}` : `${min}–${max}`;

function view(o: ProfileOutput) {
  const r = normalizeRevenue(o.revenue, new Map(o.revenue.evidence_refs.map((x) => [x.trim(), x.trim()])));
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

/** Tags the app would store for this profile (same facets as saveProfile), deduplicated. */
function deepTagCount(o: ProfileOutput): number {
  const keys = new Set<string>([
    ...o.offerings.map((s) => `offering:${slugify(s)}`),
    ...o.customer_segments.map((s) => `segment:${slugify(s)}`),
    ...o.attributes.map((s) => `attribute:${slugify(s)}`),
    ...o.channels.map((s) => `channel:${s}`),
    `model:${o.business_model}`,
    ...(o.price_tier === "unknown" ? [] : [`price:tier_${o.price_tier}`]),
  ]);
  return keys.size;
}

const { values } = parseArgs({ options: { ids: { type: "string" } } });
let ids = values.ids?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
if (!ids.length) {
  const deep = await db
    .select({ id: businesses.id })
    .from(businesses)
    .innerJoin(profiles, eq(profiles.businessId, businesses.id))
    .orderBy(desc(businesses.isMine));
  ids = deep.slice(0, 2).map((d) => d.id);
}
if (!ids.length) throw new Error("No profiled businesses yet: run an analysis or smoke:enrich first.");

const vocab = await vocabulary();
const out = [];
for (const id of ids) {
  const [b] = await db.select().from(businesses).where(eq(businesses.id, id));
  if (!b) {
    console.warn(`skip ${id}: not found`);
    continue;
  }
  const ev = await db.select().from(evidence).where(eq(evidence.businessId, id));
  const lightTags = ((await tagsFor(db, [id])).get(id) ?? []).filter((t) => t.tier === "light").length;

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
  const shortVocab = (p: string) =>
    p.replace(/<vocabulary>\n[\s\S]*?\n<\/vocabulary>/, `<vocabulary>\n${vocab.slice(0, 12).join(", ")}, …\n</vocabulary>`);
  const promptWithShort = shortVocab(
    buildPrompt(
      b,
      fullEv.map((e) => ({ ...e, content: e.content.slice(0, 160).replace(/\s+/g, " ") + (e.content.length > 160 ? " …" : "") })),
      vocab,
    ),
  );

  const ask = (user: string, operation: string) =>
    structured({
      model: MODELS.tagging,
      system: SYSTEM,
      user,
      schema: CompareSchema,
      effort: "medium",
      maxTokens: 8_000,
      budgetUsd: 0.15,
      operation,
      ref: "compare-snapshot",
    });

  console.log(`${b.name}: profiling without and with Tavily evidence…`);
  const [without, withT] = await Promise.all([ask(promptWithout, "compare:without"), ask(promptWith, "compare:with")]);

  const used = new Set(withT.used_evidence_refs.map((r) => r.trim()));
  for (const r of withT.revenue.evidence_refs) used.add(r.trim());

  out.push({
    id: b.id,
    name: b.name,
    isMine: b.isMine,
    category: b.primaryCategory,
    address: [b.address, b.city, b.region].filter(Boolean).join(", "),
    website: b.websiteUrl,
    identityMismatch: withT.identity_mismatch,
    evidence: fullEv.map((e) => ({
      ref: e.ref,
      kind: e.kind,
      url: e.url,
      title: e.title,
      date: e.publishedDate,
      snippet: e.content.replace(/\s+/g, " ").slice(0, SNIPPET) + (e.content.length > SNIPPET ? " …" : ""),
      used: used.has(e.ref),
    })),
    prompt: {
      withoutChars: promptWithout.length,
      withChars: promptWith.length,
      without: shortVocab(promptWithout),
      withShort: promptWithShort,
    },
    tags: { without: lightTags + deepTagCount(without), with: lightTags + deepTagCount(withT) },
    without: view(without),
    with: view(withT),
  });
}

writeFileSync(
  new URL("../src/data/compare.json", import.meta.url),
  JSON.stringify({ generatedAt: new Date().toISOString(), model: MODELS.tagging, system: SYSTEM, businesses: out }, null, 1),
);
console.log(`wrote src/data/compare.json (${out.length} businesses)`);
process.exit(0);
