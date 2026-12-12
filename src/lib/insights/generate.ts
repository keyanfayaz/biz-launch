import { z } from "zod";
import type { AnalysisType, InsightAction } from "@/db/schema";
import { MODELS, structured } from "@/lib/llm/claude";

const InsightOut = z.object({
  kind: z.enum(["gap", "opportunity", "threat", "partnership", "benchmark"]),
  title: z.string().describe("Specific, under 90 characters."),
  summary: z.string().describe("2–4 sentences: what the evidence shows and why it matters for B0."),
  actions: z
    .array(
      z.object({
        step: z.string().describe("A concrete action B0 could take this quarter."),
        effort: z.enum(["S", "M", "L"]),
        expected_impact: z.string().describe("What it should change, in one short clause."),
      }),
    )
    .describe("1–3 actions."),
  impact: z.number().describe("1 (minor) to 5 (major) for B0's revenue or position."),
  confidence: z.enum(["low", "medium", "high"]),
  business_refs: z.array(z.string()).describe("Businesses involved, as B-ids (include B0 when relevant)."),
  evidence_refs: z.array(z.string()).describe("E-ids of the evidence the insight rests on. At least one."),
});

export const InsightsSchema = z.object({
  overview: z.string().describe("3–5 sentences summarizing B0's position for this analysis."),
  insights: z.array(InsightOut).describe("5–10 insights, most valuable first."),
});
export type InsightsOutput = z.infer<typeof InsightsSchema>;

const SYSTEM = `You are a local-market strategist. You write practical, evidence-backed insights for one small business owner (B0) about their local market.

Ground rules:
- Use only the profiles, statistics and evidence given. Every insight must cite at least one evidence id (E-id) that actually supports it; cite the most direct sources. If you can't support a point with the evidence, leave it out.
- Refer to businesses by name in all prose (overview, titles, summaries, actions). B-ids and E-ids go only in business_refs and evidence_refs, never in the text the owner reads.
- Be specific to B0: name the competitor, the offering, the customer segment, the price point. Avoid generic advice ("improve marketing", "use social media") unless the evidence shows a specific gap.
- Actions must be concrete enough to start this quarter (who, what, roughly how). Effort: S = days, M = weeks, L = months or significant spend.
- Revenue figures marked "est." are estimates; never present them as fact.
- Don't repeat the same point in several insights. Prefer fewer, stronger insights.`;

const TASK: Record<AnalysisType, string> = {
  competitors: `Analysis: COMPETITORS. B1… are B0's closest local competitors (scored by overlap in industry, offerings, customers, price and distance).
Find: gaps (things competitors offer or do that customers value and B0 lacks), threats (competitors gaining ground, new entrants, price pressure), differentiation (where B0 is stronger and should lean in), and pricing position. Kinds: gap, threat, opportunity, benchmark.`,
  industry: `Analysis: INDUSTRY. B1… are local peers in B0's industry; local statistics and recent industry news are included.
Benchmark B0 against the local industry (density, price mix, common versus rare offerings, channel adoption) and against the trends in the news evidence. Kinds: benchmark, opportunity, threat, gap.`,
  opportunity: `Analysis: SHARED OPPORTUNITIES. B1… are businesses that share customers with B0 but sell different things (or were chosen by the owner).
Propose concrete joint opportunities between B0 and one or more of them: co-marketing, bundles, cross-referrals, joint events, shared suppliers or purchasing, space sharing. Each insight should name the partner(s), the shared customer segment, and why both sides gain. Kinds: partnership, opportunity.`,
};

export type PromptBusiness = {
  ref: string;
  name: string;
  category: string | null;
  distanceM: number | null;
  score?: number;
  isChain: boolean;
  profile: {
    summary: string;
    offerings: string[];
    customerSegments: string[];
    priceTier: number | null;
    channels: string[];
    strengths: string[];
    complaints: string[];
    signals: { hiring: boolean; expanding: boolean; recentNews: string[] };
    employees: string | null;
    revenue: string;
  } | null;
};

export type PromptEvidence = { ref: string; businessRef: string | null; kind: string; url: string; title: string | null; date: string | null; text: string };

export function buildInsightPrompt(
  type: AnalysisType,
  businesses: PromptBusiness[],
  evidence: PromptEvidence[],
  stats?: Record<string, unknown>,
): string {
  const biz = businesses
    .map((b) => {
      const head = `<business id="${b.ref}" name="${b.name}"${b.category ? ` category="${b.category}"` : ""}${b.distanceM != null ? ` distance_m="${Math.round(b.distanceM)}"` : ""}${b.score != null ? ` match_score="${b.score}"` : ""}${b.isChain ? ` chain="true"` : ""}>`;
      return `${head}\n${b.profile ? JSON.stringify(b.profile) : "(map data only, no web profile)"}\n</business>`;
    })
    .join("\n");
  const ev = evidence
    .map(
      (e) =>
        `<evidence id="${e.ref}"${e.businessRef ? ` about="${e.businessRef}"` : ""} kind="${e.kind}"${e.date ? ` date="${e.date}"` : ""} url="${e.url}">\n${e.title ? `${e.title}\n` : ""}${e.text}\n</evidence>`,
    )
    .join("\n");
  return `${TASK[type]}\n\n<businesses>\n${biz}\n</businesses>\n${stats ? `\n<local_statistics>\n${JSON.stringify(stats, null, 1)}\n</local_statistics>\n` : ""}\n<evidence_list>\n${ev}\n</evidence_list>\n\nWrite the analysis for B0.`;
}

export async function generateInsights(
  type: AnalysisType,
  prompt: string,
  ref: string,
): Promise<InsightsOutput> {
  return structured({
    model: MODELS.insights,
    system: SYSTEM,
    user: prompt,
    schema: InsightsSchema,
    effort: "high",
    stream: true,
    maxTokens: 32_000,
    budgetUsd: 1.5,
    operation: `insights:${type}`,
    ref,
  });
}

export type GroundedInsight = {
  kind: "gap" | "opportunity" | "threat" | "partnership" | "benchmark";
  title: string;
  summary: string;
  actions: InsightAction[];
  impact: number;
  confidence: "low" | "medium" | "high";
  businessIds: string[];
  evidenceIds: string[];
};

/** Claude is told to write names, but a B-id sometimes slips into the prose: show the name instead. */
export function nameRefs(text: string, names: Map<string, string>): string {
  return text
    .replace(/\s*\((B\d+)\)/g, (m, ref: string) => (names.has(ref) ? "" : m)) // "The Parlour (B1)"
    .replace(/\bB\d+\b/g, (ref) => names.get(ref) ?? ref);
}

/**
 * The grounding check: an insight survives only if it cites at least one evidence id that exists in
 * what Claude was shown. Unknown business refs are dropped; impact is clamped to 1–5.
 */
export function groundInsights(
  out: InsightsOutput,
  evidenceRefs: Map<string, string>,
  businessRefs: Map<string, string>,
  /** B-id → business name, to replace any B-id left in the prose. */
  names: Map<string, string> = new Map(),
): { kept: GroundedInsight[]; dropped: Array<{ title: string; reason: string }> } {
  const n = (t: string) => nameRefs(t, names);
  const kept: GroundedInsight[] = [];
  const dropped: Array<{ title: string; reason: string }> = [];
  for (const i of out.insights) {
    const evidenceIds = [...new Set(i.evidence_refs.map((r) => evidenceRefs.get(r.trim())).filter((x): x is string => Boolean(x)))];
    if (!evidenceIds.length) {
      dropped.push({ title: i.title, reason: `no valid evidence (cited: ${i.evidence_refs.join(", ") || "none"})` });
      continue;
    }
    const businessIds = [...new Set(i.business_refs.map((r) => businessRefs.get(r.trim())).filter((x): x is string => Boolean(x)))];
    kept.push({
      kind: i.kind,
      title: n(i.title).slice(0, 160),
      summary: n(i.summary),
      actions: i.actions.slice(0, 4).map((a) => ({ step: n(a.step), effort: a.effort, expectedImpact: n(a.expected_impact) })),
      impact: Math.max(1, Math.min(5, Math.round(i.impact))),
      confidence: i.confidence,
      businessIds,
      evidenceIds,
    });
  }
  return { kept, dropped };
}
