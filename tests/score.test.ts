import { describe, expect, it } from "vitest";
import { competitorScore, complementScore, distanceDecay, isPeer, jaccard, naicsSimilarity, peerLevel, weightedJaccard, type MatchFeatures } from "@/lib/match/score";

const f = (o: Partial<MatchFeatures>): MatchFeatures => ({
  id: "x",
  naics: null,
  category: null,
  industryTags: [],
  offerings: [],
  segments: [],
  channels: [],
  priceTier: null,
  distanceM: 0,
  deep: false,
  ...o,
});

describe("scoring", () => {
  it("computes set similarities", () => {
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    expect(jaccard([], ["a"])).toBeNull();
    expect(weightedJaccard(new Map([["a", 2], ["b", 1]]), new Map([["a", 2]]))).toBeCloseTo(2 / 3);
    expect(naicsSimilarity("722515", "722515")).toBe(1);
    expect(naicsSimilarity("722515", "722511")).toBe(0.75);
    expect(naicsSimilarity("722515", "445110")).toBe(0);
    expect(naicsSimilarity(null, "1")).toBeNull();
  });

  it("decays with distance", () => {
    expect(distanceDecay(0, 1_600)).toBe(1);
    expect(distanceDecay(800, 1_600)).toBeCloseTo(Math.exp(-1));
  });

  it("ranks a same-category coffee shop nearby above a far-away restaurant", () => {
    const base = f({ naics: "722515", category: "coffee_shop", offerings: ["espresso drinks", "pastries"], segments: ["remote workers"], priceTier: 2 });
    const cafe = f({ naics: "722515", category: "coffee_shop", offerings: ["espresso drinks"], segments: ["remote workers", "students"], priceTier: 2, distanceM: 300 });
    const rest = f({ naics: "722511", category: "restaurant", offerings: ["tacos"], distanceM: 1_400 });
    expect(competitorScore(base, cafe, 1_600).score).toBeGreaterThan(competitorScore(base, rest, 1_600).score);
  });

  it("leaves out unknown components instead of scoring them as zero", () => {
    const base = f({ naics: "722515", category: "coffee_shop", segments: ["students"], priceTier: 2 });
    const light = f({ naics: "722515", category: "coffee_shop", distanceM: 0 });
    const s = competitorScore(base, light, 1_600);
    expect(Object.keys(s.breakdown).sort()).toEqual(["distance", "industry_offerings"]);
    expect(s.score).toBeGreaterThan(0.9);
  });

  it("prefers shared customers with a different offer for opportunities", () => {
    const base = f({ naics: "722515", category: "coffee_shop", segments: ["remote workers", "students"] });
    const cowork = f({ naics: "531120", category: "professional_service", segments: ["remote workers", "students"], distanceM: 200 });
    const rival = f({ naics: "722515", category: "coffee_shop", segments: ["remote workers", "students"], distanceM: 200 });
    expect(complementScore(base, cowork, 1_600).score).toBeGreaterThan(complementScore(base, rival, 1_600).score);
  });

  it("defines industry peers by 4-digit NAICS", () => {
    expect(isPeer(f({ naics: "722515" }), f({ naics: "722513" }))).toBe(true);
    expect(isPeer(f({ naics: "722515" }), f({ naics: "722410" }))).toBe(false);
    expect(isPeer(f({ category: "gym" }), f({ category: "gym" }))).toBe(true);
  });
});

describe("industry peers", () => {
  const coffee = (id: string) => f({ id, naics: "722515", category: "coffee_shop" });
  const restaurant = (id: string) => f({ id, naics: "722511", category: "restaurant" });

  it("compares coffee shops with coffee shops when there are enough of them", () => {
    const area = [...Array.from({ length: 9 }, (_, i) => coffee(`c${i}`)), ...Array.from({ length: 40 }, (_, i) => restaurant(`r${i}`))];
    expect(peerLevel(coffee("base"), area)).toBe(6);
    expect(isPeer(coffee("base"), restaurant("r"), 6)).toBe(false);
  });

  it("widens to the industry group when the exact kind is rare", () => {
    const area = [coffee("c1"), coffee("c2"), ...Array.from({ length: 40 }, (_, i) => restaurant(`r${i}`))];
    // 722515 and 722511 share 72251 (restaurants and other eating places).
    expect(peerLevel(coffee("base"), area)).toBe(5);
    expect(peerLevel(coffee("base"), [coffee("c1")])).toBe(4);
  });
});
