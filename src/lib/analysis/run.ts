import { and, between, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db/client";
import {
  analyses,
  analysisMatches,
  areas,
  businesses,
  evidence,
  insights,
  jobs,
  profiles,
  type AnalysisParams,
  type AnalysisType,
  type RevenueBand,
} from "@/db/schema";
import { createArea, discoverArea } from "@/lib/discovery";
import { deepEnrich, REVENUE_BAND_LABEL, REVENUE_BANDS } from "@/lib/enrich/profile";
import { bboxAround, haversineM } from "@/lib/geo";
import {
  buildInsightPrompt,
  generateInsights,
  groundInsights,
  nameRefs,
  type PromptBusiness,
  type PromptEvidence,
} from "@/lib/insights/generate";
import { enqueue } from "@/lib/jobs";
import {
  competitorScore,
  complementScore,
  CUSTOMER_FACING_ROOTS,
  isPeer,
  peerLevel,
  type MatchFeatures,
  type Scored,
} from "@/lib/match/score";
import { tvSearch } from "@/lib/tavily";
import { humanize } from "@/lib/taxonomy/categories";
import { tagsFor, type BusinessTag } from "@/lib/taxonomy/tags";
import { BudgetExceededError } from "@/lib/usage";

export async function createAnalysis(type: AnalysisType, baseBusinessId: string, params: AnalysisParams): Promise<string> {
  const [row] = await db.insert(analyses).values({ type, baseBusinessId, params }).returning({ id: analyses.id });
  await enqueue("run_analysis", { analysisId: row.id }, { dedupeKey: `analysis:${row.id}` });
  return row.id;
}

/** Analyses whose job is gone (e.g. the worker stopped mid-run) are marked as errors, not left "running". */
export async function failOrphanedAnalyses(): Promise<number> {
  const open = await db.select({ id: analyses.id }).from(analyses).where(inArray(analyses.status, ["queued", "running"]));
  let n = 0;
  for (const a of open) {
    const [job] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.dedupeKey, `analysis:${a.id}`), inArray(jobs.status, ["queued", "running"])));
    if (job) continue;
    await db
      .update(analyses)
      .set({ status: "error", error: "Interrupted when the worker stopped; run it again.", finishedAt: new Date() })
      .where(eq(analyses.id, a.id));
    n++;
  }
  return n;
}

type Biz = typeof businesses.$inferSelect;
type Prof = typeof profiles.$inferSelect;
export type Candidate = { b: Biz; p: Prof | null; tags: BusinessTag[]; distanceM: number; f: MatchFeatures };

export function features(b: Biz, p: Prof | null, tags: BusinessTag[], distanceM: number): MatchFeatures {
  const by = (facet: string) => tags.filter((t) => t.facet === facet).map((t) => t.slug);
  return {
    id: b.id,
    naics: b.naics,
    category: b.primaryCategory,
    industryTags: by("industry"),
    offerings: by("offering"),
    segments: by("segment"),
    channels: by("channel"),
    priceTier: p?.priceTier ?? null,
    distanceM,
    deep: Boolean(p),
  };
}

/** Revenue filter. Unprofiled chain locations are assumed to carry their parent's (large) revenue. */
export function passesRevenue(
  c: { isChain: boolean; band: RevenueBand | null; profiled: boolean },
  params: Pick<AnalysisParams, "maxRevenueBand" | "includeUnknownRevenue">,
): boolean {
  if (!params.maxRevenueBand) return true;
  const max = REVENUE_BANDS.indexOf(params.maxRevenueBand);
  if (c.band) return REVENUE_BANDS.indexOf(c.band) <= max;
  if (!c.profiled && c.isChain) return max >= REVENUE_BANDS.indexOf("gt50m");
  return params.includeUnknownRevenue;
}

function revenueText(p: Prof | null): string {
  if (!p) return "unknown";
  const r = p.revenue;
  if (r.kind === "reported" && r.amountUsd) return `$${(r.amountUsd / 1e6).toFixed(1)}M reported${r.year ? ` (${r.year})` : ""}`;
  if (r.kind === "estimated" && r.band) return `${REVENUE_BAND_LABEL[r.band]} est. (${r.confidence ?? "low"} confidence)`;
  return "unknown";
}

export async function loadCandidates(base: Biz, radiusM: number): Promise<Candidate[]> {
  const bb = bboxAround(base, radiusM);
  const rows = await db
    .select({ b: businesses, p: profiles })
    .from(businesses)
    .leftJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(
      and(
        between(businesses.lat, bb.minLat, bb.maxLat),
        between(businesses.lng, bb.minLng, bb.maxLng),
        ne(businesses.status, "closed"),
        ne(businesses.id, base.id),
      ),
    );
  const near = rows.map((r) => ({ ...r, distanceM: haversineM(base, r.b) })).filter((r) => r.distanceM <= radiusM);
  const t = await tagsFor(db, near.map((r) => r.b.id));
  return near.map((r) => {
    const tags = t.get(r.b.id) ?? [];
    return { b: r.b, p: r.p, tags, distanceM: r.distanceM, f: features(r.b, r.p, tags, r.distanceM) };
  });
}

async function reload(c: Candidate): Promise<Candidate> {
  const [p] = await db.select().from(profiles).where(eq(profiles.businessId, c.b.id));
  const [b] = await db.select().from(businesses).where(eq(businesses.id, c.b.id));
  const tags = (await tagsFor(db, [c.b.id])).get(c.b.id) ?? [];
  return { b, p: p ?? null, tags, distanceM: c.distanceM, f: features(b, p ?? null, tags, c.distanceM) };
}

/** Picks the best evidence snippets for one business: its own site first, then dated news, then mentions. */
async function evidenceFor(businessId: string, max: number) {
  const rows = await db.select().from(evidence).where(eq(evidence.businessId, businessId));
  const rank = (k: string) => ({ website: 0, news: 1, mention: 2, listing: 3 })[k] ?? 4;
  return rows
    .sort((a, b) => rank(a.kind) - rank(b.kind) || (b.publishedDate ?? "").localeCompare(a.publishedDate ?? ""))
    .slice(0, max);
}

/** Pool of business ids whose web profile is being built for this analysis, run 3 at a time. */
async function enrichAll(
  ids: string[],
  analysisId: string,
  onProgress: (done: number) => Promise<void>,
): Promise<{ enriched: number; budgetStopped: string | null; failed: number }> {
  let next = 0;
  let enriched = 0;
  let failed = 0;
  let budgetStopped: string | null = null;
  const worker = async () => {
    while (next < ids.length && !budgetStopped) {
      const id = ids[next++];
      try {
        await deepEnrich(id, { ref: analysisId });
        enriched++;
      } catch (err) {
        if (err instanceof BudgetExceededError) budgetStopped = err.message;
        else {
          failed++;
          console.warn(`[analysis] enrich ${id} failed:`, err instanceof Error ? err.message : err);
        }
      }
      await onProgress(enriched + failed);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { enriched, budgetStopped, failed };
}

/** Labels for the broader NAICS groups an industry analysis can fall back to. */
const NAICS_GROUP_LABEL: Record<string, string> = {
  "7225": "Restaurants and other eating places",
  "72251": "Restaurants and other eating places",
  "7224": "Bars",
  "4451": "Grocery stores",
  "4461": "Health and personal care stores",
  "8121": "Personal care services",
  "7139": "Fitness and recreation",
  "5411": "Legal services",
  "5312": "Real estate offices",
  "8111": "Auto repair",
};

function industryStats(base: Candidate, peers: Candidate[], radiusM: number, digits: 4 | 5 | 6) {
  const profiled = peers.filter((p) => p.p);
  const share = (n: number) => (profiled.length ? Math.round((n / profiled.length) * 100) : 0);
  const count = (pick: (c: Candidate) => string[]) => {
    const m = new Map<string, number>();
    for (const c of profiled) for (const x of new Set(pick(c))) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const offerings = count((c) => c.tags.filter((t) => t.facet === "offering").map((t) => t.label));
  const channels = count((c) => c.p?.channels ?? []);
  const priceMix: Record<string, number> = {};
  for (const c of profiled) {
    const k = c.p?.priceTier ? "$".repeat(c.p.priceTier) : "unknown";
    priceMix[k] = (priceMix[k] ?? 0) + 1;
  }
  const baseOfferings = new Set(base.tags.filter((t) => t.facet === "offering").map((t) => t.label));
  const areaSqMi = Math.PI * (radiusM / 1609.344) ** 2;
  return {
    industry:
      digits === 6 || !base.b.naics
        ? humanize(base.b.primaryCategory ?? base.b.naics ?? "this industry")
        : `${NAICS_GROUP_LABEL[base.b.naics.slice(0, digits)] ?? "Businesses"} (NAICS ${base.b.naics.slice(0, digits)}, all kinds)`,
    peer_definition: base.b.naics ? `same ${digits}-digit NAICS code (${base.b.naics.slice(0, digits)})` : "same category",
    peers_within_radius: peers.length,
    radius_miles: Math.round((radiusM / 1609.344) * 10) / 10,
    peers_per_square_mile: Math.round((peers.length / areaSqMi) * 10) / 10,
    chain_locations: peers.filter((p) => p.b.isChain).length,
    peers_with_web_profile: profiled.length,
    price_tier_mix_among_profiled: priceMix,
    common_offerings_pct_of_profiled: [...offerings.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k}: ${share(n)}%`),
    base_offerings_rare_among_peers: [...baseOfferings].filter((o) => (offerings.get(o) ?? 0) <= 1),
    channel_adoption_pct_of_profiled: Object.fromEntries([...channels.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, share(n)])),
    base_channels: base.p?.channels ?? [],
  };
}

export async function runAnalysis(analysisId: string): Promise<Record<string, unknown>> {
  const [a] = await db.select().from(analyses).where(eq(analyses.id, analysisId));
  if (!a) throw new Error(`Analysis ${analysisId} not found`);
  const params = a.params;
  const progress = async (step: string, pct: number, message?: string) => {
    await db.update(analyses).set({ status: "running", progress: { step, pct, message } }).where(eq(analyses.id, analysisId));
  };

  try {
    // Idempotent re-runs.
    await db.delete(analysisMatches).where(eq(analysisMatches.analysisId, analysisId));
    await db.delete(insights).where(eq(insights.analysisId, analysisId));
    await db.delete(evidence).where(eq(evidence.analysisId, analysisId));

    const [baseRow] = await db.select().from(businesses).where(eq(businesses.id, a.baseBusinessId));
    if (!baseRow) throw new Error("Base business not found");

    // 1. Make sure the area is mapped at this radius (free open data).
    const allAreas = await db.select().from(areas);
    const covered = allAreas.some((x) => haversineM(x, baseRow) + params.radiusM <= x.radiusM + 50);
    if (!covered) {
      await progress("mapping", 5, "Mapping the area from open data");
      const areaId = await createArea(baseRow.name, baseRow, params.radiusM);
      await discoverArea(areaId, {
        googleQueries: baseRow.primaryCategory ? [humanize(baseRow.primaryCategory)] : undefined,
      });
    }

    // 2. The base business needs a web profile.
    let [baseProfile] = await db.select().from(profiles).where(eq(profiles.businessId, baseRow.id));
    if (!baseProfile) {
      await progress("profiling", 10, `Building ${baseRow.name}'s web profile`);
      await deepEnrich(baseRow.id, { ref: analysisId });
      [baseProfile] = await db.select().from(profiles).where(eq(profiles.businessId, baseRow.id));
    }
    const baseTags = (await tagsFor(db, [baseRow.id])).get(baseRow.id) ?? [];
    const base: Candidate = { b: baseRow, p: baseProfile ?? null, tags: baseTags, distanceM: 0, f: features(baseRow, baseProfile ?? null, baseTags, 0) };

    // 3. Candidates and first-pass scores (map data + any existing profiles).
    await progress("scoring", 15, "Scoring nearby businesses");
    const all = await loadCandidates(baseRow, params.radiusM);
    const rev = (c: Candidate) => passesRevenue({ isChain: c.b.isChain, band: c.p?.revenueBand ?? null, profiled: Boolean(c.p) }, params);
    const scoreFn = (c: Candidate): Scored =>
      a.type === "opportunity" ? complementScore(base.f, c.f, params.radiusM) : competitorScore(base.f, c.f, params.radiusM);

    let pool: Candidate[];
    let peerDigits: 4 | 5 | 6 = 4;
    if (a.type === "opportunity" && params.selectedBusinessIds?.length) {
      const sel = new Set(params.selectedBusinessIds);
      pool = all.filter((c) => sel.has(c.b.id));
      const missing = params.selectedBusinessIds.filter((id) => !pool.some((c) => c.b.id === id));
      if (missing.length) {
        const rows = await db.select().from(businesses).where(inArray(businesses.id, missing));
        for (const b of rows) {
          const d = haversineM(baseRow, b);
          pool.push({ b, p: null, tags: [], distanceM: d, f: features(b, null, [], d) });
        }
        pool = await Promise.all(pool.map(reload));
      }
    } else if (a.type === "industry") {
      peerDigits = peerLevel(base.f, all.map((c) => c.f));
      pool = all.filter((c) => isPeer(base.f, c.f, peerDigits) && rev(c));
    } else if (a.type === "opportunity") {
      pool = all.filter(
        (c) =>
          !isPeer(base.f, c.f) &&
          !c.b.isChain &&
          CUSTOMER_FACING_ROOTS.has(c.b.categories[0] ?? "") &&
          rev(c),
      );
    } else {
      pool = all.filter(rev);
    }
    const peersForStats = a.type === "industry" ? pool : [];
    const picked = Boolean(params.selectedBusinessIds?.length);
    const ranked = picked
      ? pool
      : pool
          .map((c) => ({ c, s: scoreFn(c).score + (c.b.websiteUrl ? 0.03 : 0) }))
          .sort((x, y) => y.s - x.s)
          .map((x) => x.c);
    const selectedFirst = picked ? ranked : ranked.slice(0, params.topN);

    // 4. Web profiles for the shortlist (≈5 Tavily credits each, skipped when already profiled).
    const toEnrich = selectedFirst.filter((c) => !c.p).map((c) => c.b.id);
    let enrichStats = { enriched: 0, budgetStopped: null as string | null, failed: 0 };
    if (toEnrich.length) {
      await progress("enriching", 20, `Building web profiles for ${toEnrich.length} ${toEnrich.length === 1 ? "business" : "businesses"}`);
      enrichStats = await enrichAll(toEnrich, analysisId, (done) =>
        progress("enriching", 20 + Math.round((done / toEnrich.length) * 50), `Web profiles: ${done} of ${toEnrich.length}`),
      );
    }

    // 5. Re-score with full profiles, re-apply the revenue filter now that revenue is known.
    await progress("matching", 72, "Re-scoring with full profiles");
    const keep = (c: Candidate) => picked || rev(c);
    let refreshed = (await Promise.all(selectedFirst.map(reload))).filter(keep);
    // A profile can show revenue above the cap. Replace those once with the next-best candidates.
    const short = picked || enrichStats.budgetStopped ? 0 : params.topN - refreshed.length;
    if (short > 0) {
      const next = ranked.slice(params.topN, params.topN + short);
      const more = next.filter((c) => !c.p).map((c) => c.b.id);
      if (more.length) {
        await progress("enriching", 70, `${short} ${short === 1 ? "was" : "were"} over the revenue cap: profiling the next ${more.length}`);
        const extra = await enrichAll(more, analysisId, async () => {});
        enrichStats = {
          enriched: enrichStats.enriched + extra.enriched,
          failed: enrichStats.failed + extra.failed,
          budgetStopped: extra.budgetStopped,
        };
      }
      refreshed = refreshed.concat((await Promise.all(next.map(reload))).filter(keep));
    }
    const finalMatches = refreshed
      .map((c) => ({ c, s: scoreFn(c) }))
      .sort((x, y) => y.s.score - x.s.score);
    const matchType = a.type === "competitors" ? "competitor" : a.type === "industry" ? "peer" : params.selectedBusinessIds?.length ? "selected" : "complement";
    for (const { c, s } of finalMatches) {
      await db.insert(analysisMatches).values({
        analysisId,
        businessId: c.b.id,
        score: s.score,
        breakdown: s.breakdown,
        matchType,
        distanceM: c.distanceM,
      });
    }

    // 6. Industry context: local stats + recent news (3 Tavily searches).
    let stats: Record<string, unknown> | undefined;
    const industryEvidence: Array<typeof evidence.$inferSelect> = [];
    if (a.type === "industry") {
      await progress("industry", 76, "Reading recent industry news");
      stats = industryStats(base, peersForStats, params.radiusM, peerDigits);
      const label = String(stats.industry).toLowerCase();
      const city = [baseRow.city, baseRow.region].filter(Boolean).join(" ");
      const year = new Date().getFullYear();
      const searches = [
        tvSearch(`${label} industry trends ${year}`, { topic: "news", timeRange: "year", maxResults: 5, ref: analysisId, operation: "search:industry" }),
        tvSearch(`${label} ${city} market`.trim(), { maxResults: 5, ref: analysisId, operation: "search:industry" }),
        tvSearch(`${label} small business challenges ${year}`, { topic: "news", timeRange: "year", maxResults: 5, ref: analysisId, operation: "search:industry" }),
      ];
      const hits = (await Promise.allSettled(searches)).flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      const seen = new Set<string>();
      const rows = hits
        .filter((h) => !seen.has(h.url) && seen.add(h.url))
        .map((h) => ({
          analysisId,
          url: h.url,
          title: h.title,
          content: h.content.slice(0, 1_500),
          kind: "industry" as const,
          publishedDate: h.publishedDate ?? null,
          fetchedAt: new Date(),
        }));
      if (rows.length) industryEvidence.push(...(await db.insert(evidence).values(rows).returning()));
    }

    // 7. Insights (Claude Opus), then the grounding check.
    await progress("insights", 80, "Claude is writing the insights");
    const bizRefs = new Map<string, string>();
    const bizNames = new Map<string, string>();
    const evRefs = new Map<string, string>();
    const promptBiz: PromptBusiness[] = [];
    const promptEv: PromptEvidence[] = [];
    const addBiz = async (c: Candidate, ref: string, score: number | undefined, nEvidence: number) => {
      bizRefs.set(ref, c.b.id);
      bizNames.set(ref, c.b.name);
      promptBiz.push({
        ref,
        name: c.b.name,
        category: c.b.primaryCategory,
        distanceM: ref === "B0" ? null : c.distanceM,
        score,
        isChain: c.b.isChain,
        profile: c.p && {
          summary: c.p.summary,
          offerings: c.p.offerings,
          customerSegments: c.p.customerSegments,
          priceTier: c.p.priceTier,
          channels: c.p.channels,
          strengths: c.p.strengths,
          complaints: c.p.complaints,
          signals: c.p.signals,
          employees: c.p.employeeMin != null ? `${c.p.employeeMin}${c.p.employeeMax && c.p.employeeMax !== c.p.employeeMin ? `–${c.p.employeeMax}` : ""}` : null,
          revenue: revenueText(c.p),
        },
      });
      for (const e of await evidenceFor(c.b.id, nEvidence)) {
        const r = `E${evRefs.size + 1}`;
        evRefs.set(r, e.id);
        promptEv.push({ ref: r, businessRef: ref, kind: e.kind, url: e.url, title: e.title, date: e.publishedDate, text: e.content.slice(0, 500) });
      }
    };
    await addBiz(await reload(base), "B0", undefined, 8);
    let i = 1;
    for (const { c, s } of finalMatches) await addBiz(c, `B${i++}`, s.score, 4);
    for (const e of industryEvidence) {
      const r = `E${evRefs.size + 1}`;
      evRefs.set(r, e.id);
      promptEv.push({ ref: r, businessRef: null, kind: e.kind, url: e.url, title: e.title, date: e.publishedDate, text: e.content.slice(0, 700) });
    }

    let overview = "";
    let dropped: Array<{ title: string; reason: string }> = [];
    let kept = 0;
    if (finalMatches.length || a.type === "industry") {
      const out = await generateInsights(a.type, buildInsightPrompt(a.type, promptBiz, promptEv, stats), analysisId);
      const g = groundInsights(out, evRefs, bizRefs, bizNames);
      overview = nameRefs(out.overview, bizNames);
      dropped = g.dropped;
      kept = g.kept.length;
      if (g.kept.length) await db.insert(insights).values(g.kept.map((x) => ({ ...x, analysisId })));
      if (dropped.length) console.warn(`[analysis ${analysisId}] dropped ${dropped.length} ungrounded insights`, dropped);
    }

    const result = {
      candidatesInRadius: all.length,
      pool: pool.length,
      matches: finalMatches.length,
      enriched: enrichStats.enriched,
      enrichFailed: enrichStats.failed,
      budgetStopped: enrichStats.budgetStopped,
      insights: kept,
      droppedInsights: dropped,
      overview,
      industryStats: stats ?? null,
    };
    await db
      .update(analyses)
      .set({ status: "done", progress: { step: "done", pct: 100 }, stats: result, finishedAt: new Date(), error: null })
      .where(eq(analyses.id, analysisId));
    return result;
  } catch (err) {
    await db
      .update(analyses)
      .set({ status: "error", error: err instanceof Error ? err.message : String(err), finishedAt: new Date() })
      .where(eq(analyses.id, analysisId));
    throw err;
  }
}
