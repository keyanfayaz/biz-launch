/**
 * Live insight check on businesses that already have deep profiles, so it spends no Tavily credits
 * (one Opus call, ≈$0.10–0.30):
 *   npm run smoke:insights                       (your business + the 2 nearest profiled businesses)
 *   npm run smoke:insights -- --type=competitors --id=<base id> --with=<id> --with=<id>
 */
import { parseArgs } from "node:util";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { analyses, analysisMatches, businesses, insights, profiles, type AnalysisType } from "@/db/schema";
import { runAnalysis } from "@/lib/analysis/run";
import { haversineM } from "@/lib/geo";
import { usageForRef } from "@/lib/usage";

const { values } = parseArgs({
  options: {
    type: { type: "string", default: "opportunity" },
    id: { type: "string" },
    with: { type: "string", multiple: true },
  },
});
const type = values.type as AnalysisType;
if (!["competitors", "industry", "opportunity"].includes(type)) throw new Error("--type must be competitors, industry or opportunity");

const [base] = values.id
  ? await db.select().from(businesses).where(eq(businesses.id, values.id))
  : await db.select().from(businesses).where(eq(businesses.isMine, true)).limit(1);
if (!base) throw new Error("No base business: set one up in the app first, or pass --id");

let withIds = values.with ?? [];
if (!withIds.length) {
  const profiled = await db
    .select({ id: businesses.id, lat: businesses.lat, lng: businesses.lng })
    .from(businesses)
    .innerJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(ne(businesses.id, base.id));
  withIds = profiled
    .sort((a, b) => haversineM(base, a) - haversineM(base, b))
    .slice(0, 2)
    .map((b) => b.id);
}
if (!withIds.length) throw new Error("Need at least one other profiled business (deep-enrich one first)");
const maxDistance = Math.max(...(await db.select().from(businesses).where(inArray(businesses.id, withIds))).map((b) => haversineM(base, b)));

const [row] = await db
  .insert(analyses)
  .values({
    type,
    baseBusinessId: base.id,
    params: {
      radiusM: Math.max(800, Math.ceil(maxDistance) + 100),
      maxRevenueBand: null,
      includeUnknownRevenue: true,
      topN: withIds.length,
      selectedBusinessIds: type === "opportunity" ? withIds : undefined,
    },
  })
  .returning({ id: analyses.id });

const t0 = Date.now();
console.log(`running ${type} for ${base.name} (analysis ${row.id})…`);
const r = await runAnalysis(row.id);
console.log("result:", JSON.stringify(r));
const [a] = await db.select().from(analyses).where(eq(analyses.id, row.id));
console.log("\noverview:", (a.stats as { overview?: string } | null)?.overview ?? "(none)");
const ms = await db
  .select({ name: businesses.name, score: analysisMatches.score })
  .from(analysisMatches)
  .innerJoin(businesses, eq(businesses.id, analysisMatches.businessId))
  .where(eq(analysisMatches.analysisId, row.id));
console.log("\nmatches:", ms.map((m) => `${m.name} (${Math.round(m.score * 100)})`).join(", "));
for (const i of await db.select().from(insights).where(and(eq(insights.analysisId, row.id)))) {
  console.log(`\n[${i.kind} · impact ${i.impact} · ${i.confidence}] ${i.title}\n  ${i.evidenceIds.length} sources, ${i.actions.length} actions`);
}
console.log("\nusage:", JSON.stringify(await usageForRef(row.id)), `took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
