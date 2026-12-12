import { desc, eq, inArray } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { analyses, analysisMatches, businesses, evidence, insights, profiles } from "@/db/schema";
import { handle } from "@/lib/http";
import { tagsFor } from "@/lib/taxonomy/tags";

export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await connection();
  const { id } = await ctx.params;
  const [a] = await db.select().from(analyses).where(eq(analyses.id, id));
  if (!a) return Response.json({ error: "Not found" }, { status: 404 });
  const [base] = await db.select({ id: businesses.id, name: businesses.name, lat: businesses.lat, lng: businesses.lng }).from(businesses).where(eq(businesses.id, a.baseBusinessId));
  const matches = await db
    .select({
      businessId: analysisMatches.businessId,
      score: analysisMatches.score,
      breakdown: analysisMatches.breakdown,
      matchType: analysisMatches.matchType,
      distanceM: analysisMatches.distanceM,
      name: businesses.name,
      lat: businesses.lat,
      lng: businesses.lng,
      category: businesses.primaryCategory,
      isChain: businesses.isChain,
      websiteDomain: businesses.websiteDomain,
      summary: profiles.summary,
      revenueBand: profiles.revenueBand,
      revenueKind: profiles.revenueKind,
      priceTier: profiles.priceTier,
    })
    .from(analysisMatches)
    .innerJoin(businesses, eq(businesses.id, analysisMatches.businessId))
    .leftJoin(profiles, eq(profiles.businessId, analysisMatches.businessId))
    .where(eq(analysisMatches.analysisId, id))
    .orderBy(desc(analysisMatches.score));
  const tagMap = await tagsFor(db, matches.map((m) => m.businessId));
  const ins = await db.select().from(insights).where(eq(insights.analysisId, id)).orderBy(desc(insights.impact));
  const evIds = [...new Set(ins.flatMap((i) => i.evidenceIds))];
  const ev = evIds.length
    ? await db
        .select({ id: evidence.id, url: evidence.url, title: evidence.title, kind: evidence.kind, publishedDate: evidence.publishedDate, businessId: evidence.businessId })
        .from(evidence)
        .where(inArray(evidence.id, evIds))
    : [];
  return Response.json({
    analysis: a,
    base,
    matches: matches.map((m) => ({ ...m, tags: (tagMap.get(m.businessId) ?? []).filter((t) => t.facet === "offering" || t.facet === "segment").slice(0, 8) })),
    insights: ins,
    evidence: Object.fromEntries(ev.map((e) => [e.id, e])),
  });
});
