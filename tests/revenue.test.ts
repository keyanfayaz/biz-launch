import { describe, expect, it } from "vitest";
import { passesRevenue } from "@/lib/analysis/run";
import { bandForAmount, normalizeRevenue, ProfileSchema } from "@/lib/enrich/profile";

const refs = new Map([["E1", "ev-1"], ["E2", "ev-2"]]);

describe("revenue", () => {
  it("bands amounts", () => {
    expect(bandForAmount(400_000)).toBe("lt1m");
    expect(bandForAmount(1_000_000)).toBe("1to5m");
    expect(bandForAmount(9_999_999)).toBe("5to10m");
    expect(bandForAmount(10_000_000)).toBe("10to50m");
    expect(bandForAmount(2e9)).toBe("gt50m");
  });

  it("accepts a reported figure only with evidence, and derives the band from the amount", () => {
    const r = normalizeRevenue(
      { kind: "reported", amount_usd: 3_200_000, year: 2024, band: "gt50m", confidence: "high", rationale: "Inc. 5000", evidence_refs: ["E1"] },
      refs,
    );
    expect(r).toMatchObject({ kind: "reported", amountUsd: 3_200_000, band: "1to5m", evidenceIds: ["ev-1"] });
  });

  it("downgrades an uncited 'reported' figure to an estimate", () => {
    const r = normalizeRevenue(
      { kind: "reported", amount_usd: 3_200_000, year: 2024, band: "1to5m", confidence: "high", rationale: "", evidence_refs: ["E9"] },
      refs,
    );
    expect(r.kind).toBe("estimated");
    expect(r.band).toBe("1to5m");
  });

  it("keeps estimates and unknowns", () => {
    expect(normalizeRevenue({ kind: "estimated", amount_usd: null, year: null, band: "lt1m", confidence: null, rationale: "small", evidence_refs: ["E2"] }, refs)).toMatchObject({
      kind: "estimated",
      band: "lt1m",
      confidence: "low",
      evidenceIds: ["ev-2"],
    });
    expect(normalizeRevenue({ kind: "unknown", amount_usd: null, year: null, band: null, confidence: null, rationale: "no basis", evidence_refs: [] }, refs).kind).toBe("unknown");
  });

  it("filters by revenue, treating unprofiled chains as large", () => {
    const p = { maxRevenueBand: "5to10m" as const, includeUnknownRevenue: true };
    expect(passesRevenue({ isChain: false, band: "1to5m", profiled: true }, p)).toBe(true);
    expect(passesRevenue({ isChain: false, band: "10to50m", profiled: true }, p)).toBe(false);
    expect(passesRevenue({ isChain: false, band: null, profiled: true }, p)).toBe(true);
    expect(passesRevenue({ isChain: false, band: null, profiled: true }, { ...p, includeUnknownRevenue: false })).toBe(false);
    expect(passesRevenue({ isChain: true, band: null, profiled: false }, p)).toBe(false);
    expect(passesRevenue({ isChain: true, band: null, profiled: false }, { maxRevenueBand: null, includeUnknownRevenue: false })).toBe(true);
  });

  it("validates Claude's profile output shape", () => {
    expect(ProfileSchema.safeParse({}).success).toBe(false);
  });
});
