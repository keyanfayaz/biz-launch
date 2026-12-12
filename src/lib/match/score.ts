/**
 * Explainable match scores. Every score is a weighted mean of components in [0, 1]; components that
 * can't be computed (e.g. customer segments for a business with only map data) are left out and the
 * remaining weights are renormalized. The breakdown is stored and shown in the UI.
 */
import type { ScoreBreakdown } from "@/db/schema";

export type MatchFeatures = {
  id: string;
  naics: string | null;
  category: string | null;
  /** Category hierarchy from the map data (e.g. food_and_drink > … > coffee_shop). */
  industryTags: string[];
  offerings: string[];
  segments: string[];
  channels: string[];
  priceTier: number | null;
  distanceM: number;
  deep: boolean;
};

export type Scored = { score: number; breakdown: ScoreBreakdown };

/** NAICS similarity by length of shared prefix (6 digits = same industry). */
export function naicsSimilarity(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  if (a === b) return 1;
  if (a.slice(0, 4) === b.slice(0, 4)) return 0.75;
  if (a.slice(0, 3) === b.slice(0, 3)) return 0.5;
  if (a.slice(0, 2) === b.slice(0, 2)) return 0.25;
  return 0;
}

export function jaccard(a: string[], b: string[]): number | null {
  if (!a.length || !b.length) return null;
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Weighted Jaccard over typed features: shared industry codes count more than a shared offering. */
export function weightedJaccard(a: Map<string, number>, b: Map<string, number>): number {
  let num = 0;
  let den = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) ?? 0;
    const y = b.get(k) ?? 0;
    num += Math.min(x, y);
    den += Math.max(x, y);
  }
  return den ? num / den : 0;
}

function industryFeatures(f: MatchFeatures): Map<string, number> {
  const m = new Map<string, number>();
  if (f.naics) {
    m.set(`naics6:${f.naics}`, 2);
    m.set(`naics4:${f.naics.slice(0, 4)}`, 2);
  }
  if (f.category) m.set(`cat:${f.category}`, 2);
  for (const t of f.industryTags) if (!m.has(`cat:${t}`)) m.set(`ind:${t}`, 1);
  for (const o of f.offerings) m.set(`off:${o}`, 1);
  return m;
}

/** exp decay: 1 at the base, ~0.37 at half the radius, ~0.14 at the edge. */
export function distanceDecay(distanceM: number, radiusM: number): number {
  return Math.exp(-distanceM / Math.max(radiusM / 2, 100));
}

export function priceProximity(a: number | null, b: number | null): number | null {
  if (a == null || b == null) return null;
  return 1 - Math.abs(a - b) / 3;
}

function combine(parts: Array<[string, number, number | null]>): Scored {
  const breakdown: ScoreBreakdown = {};
  let num = 0;
  let den = 0;
  for (const [name, w, v] of parts) {
    if (v == null) continue;
    breakdown[name] = Math.round(v * 1000) / 1000;
    num += w * v;
    den += w;
  }
  return { score: den ? Math.round((num / den) * 1000) / 1000 : 0, breakdown };
}

/** Same customers, same offer, nearby. */
export function competitorScore(base: MatchFeatures, c: MatchFeatures, radiusM: number): Scored {
  return combine([
    ["industry_offerings", 0.45, weightedJaccard(industryFeatures(base), industryFeatures(c))],
    ["segments", 0.2, jaccard(base.segments, c.segments)],
    ["price", 0.15, priceProximity(base.priceTier, c.priceTier)],
    ["distance", 0.2, distanceDecay(c.distanceM, radiusM)],
  ]);
}

/** Industry peers share the 4-digit NAICS group (or the same category when NAICS is missing). */
/** Same industry: shares the first `digits` of the NAICS code (or, without codes, the same category). */
export function isPeer(base: MatchFeatures, c: MatchFeatures, digits: 4 | 5 | 6 = 4): boolean {
  if (base.naics && c.naics) return base.naics.slice(0, digits) === c.naics.slice(0, digits);
  return Boolean(base.category && base.category === c.category);
}

/**
 * The narrowest NAICS level with enough local peers to compare against: coffee shops compare with
 * coffee shops (722515) when there are enough of them, not with every restaurant (7225).
 */
export function peerLevel(base: MatchFeatures, candidates: MatchFeatures[], minPeers = 8): 4 | 5 | 6 {
  for (const digits of [6, 5] as const) {
    if (candidates.filter((c) => isPeer(base, c, digits)).length >= minPeers) return digits;
  }
  return 4;
}

/** Same customers, different offer, nearby: candidates for partnerships. */
export function complementScore(base: MatchFeatures, c: MatchFeatures, radiusM: number): Scored {
  const offerOverlap = weightedJaccard(industryFeatures(base), industryFeatures(c));
  return combine([
    ["shared_customers", 0.45, jaccard(base.segments, c.segments)],
    ["different_offer", 0.25, 1 - offerOverlap],
    ["shared_channels", 0.1, jaccard(base.channels, c.channels)],
    ["distance", 0.2, distanceDecay(c.distanceM, radiusM)],
  ]);
}

/** Category roots whose businesses tend to share walk-in customers with each other. */
export const CUSTOMER_FACING_ROOTS = new Set([
  "food_and_drink",
  "shopping",
  "lifestyle_services",
  "sports_and_recreation",
  "arts_and_entertainment",
  "health_care",
  "lodging",
  "education",
]);
