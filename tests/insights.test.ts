import { describe, expect, it } from "vitest";
import { buildInsightPrompt, groundInsights, nameRefs, type InsightsOutput } from "@/lib/insights/generate";

const insight = (o: Partial<InsightsOutput["insights"][number]>): InsightsOutput["insights"][number] => ({
  kind: "gap",
  title: "t",
  summary: "s",
  actions: [{ step: "do x", effort: "S", expected_impact: "more y" }],
  impact: 3,
  confidence: "medium",
  business_refs: ["B0", "B1"],
  evidence_refs: ["E1"],
  ...o,
});

describe("grounding check", () => {
  const ev = new Map([["E1", "ev-1"], ["E2", "ev-2"]]);
  const biz = new Map([["B0", "base"], ["B1", "comp"]]);

  it("keeps insights that cite real evidence and maps refs to ids", () => {
    const g = groundInsights({ overview: "", insights: [insight({ evidence_refs: ["E1", "E2", "E1"] })] }, ev, biz);
    expect(g.kept).toHaveLength(1);
    expect(g.kept[0].evidenceIds).toEqual(["ev-1", "ev-2"]);
    expect(g.kept[0].businessIds).toEqual(["base", "comp"]);
    expect(g.kept[0].actions[0].expectedImpact).toBe("more y");
  });

  it("drops insights with no valid evidence", () => {
    const g = groundInsights({ overview: "", insights: [insight({ evidence_refs: ["E7"] }), insight({ evidence_refs: [] })] }, ev, biz);
    expect(g.kept).toHaveLength(0);
    expect(g.dropped).toHaveLength(2);
  });

  it("drops unknown business refs and clamps impact", () => {
    const g = groundInsights({ overview: "", insights: [insight({ business_refs: ["B9", "B1"], impact: 9 })] }, ev, biz);
    expect(g.kept[0].businessIds).toEqual(["comp"]);
    expect(g.kept[0].impact).toBe(5);
  });

  it("shows names where a B-id slipped into the prose", () => {
    const names = new Map([
      ["B0", "Hayley Cakes"],
      ["B1", "The Parlour"],
    ]);
    expect(nameRefs("The Parlour (B1) has no evidence. B0's edge is design; B12 stays.", names)).toBe(
      "The Parlour has no evidence. Hayley Cakes's edge is design; B12 stays.",
    );
    const g = groundInsights({ overview: "", insights: [insight({ title: "B1 undercuts B0", summary: "B1 is close." })] }, ev, biz, names);
    expect(g.kept[0].title).toBe("The Parlour undercuts Hayley Cakes");
    expect(g.kept[0].summary).toBe("The Parlour is close.");
  });

  it("builds a prompt with ids Claude can cite", () => {
    const p = buildInsightPrompt(
      "competitors",
      [{ ref: "B0", name: "Base", category: "coffee_shop", distanceM: null, isChain: false, profile: null }],
      [{ ref: "E1", businessRef: "B0", kind: "website", url: "https://x.test", title: "About", date: null, text: "hello" }],
    );
    expect(p).toContain('<business id="B0" name="Base"');
    expect(p).toContain('<evidence id="E1" about="B0"');
  });
});
