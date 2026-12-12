import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { apiUsage, type Provider } from "@/db/schema";
import { config } from "./config";

export class BudgetExceededError extends Error {
  constructor(
    public provider: Provider,
    public used: number,
    public cap: number,
    unit: string,
  ) {
    super(
      `Monthly ${provider} budget reached: ${used.toFixed(2)} of ${cap} ${unit} used. ` +
        `Raise the cap in .env or wait for next month.`,
    );
    this.name = "BudgetExceededError";
  }
}

/** USD per million tokens. Cache reads/writes are priced per the model's published rates. */
const CLAUDE_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export function claudeCostUsd(
  model: string,
  u: { input: number; output: number; cacheRead: number; cacheWrite: number },
): number {
  const p = CLAUDE_PRICES[model] ?? CLAUDE_PRICES["claude-opus-5-5"];
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}

export type UsageRecord = {
  provider: Provider;
  operation: string;
  credits?: number;
  calls?: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  ref?: string;
};

export async function logUsage(r: UsageRecord): Promise<void> {
  await db.insert(apiUsage).values({
    provider: r.provider,
    operation: r.operation,
    credits: r.credits ?? 0,
    calls: r.calls ?? 1,
    model: r.model,
    inputTokens: r.inputTokens ?? 0,
    outputTokens: r.outputTokens ?? 0,
    cacheReadTokens: r.cacheReadTokens ?? 0,
    cacheWriteTokens: r.cacheWriteTokens ?? 0,
    costUsd: r.costUsd ?? 0,
    ref: r.ref,
  });
}

function monthStart(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

export type MonthUsage = { tavilyCredits: number; claudeUsd: number; googleCalls: number };

export async function monthUsage(): Promise<MonthUsage> {
  const rows = await db
    .select({
      provider: apiUsage.provider,
      credits: sql<number>`coalesce(sum(${apiUsage.credits}), 0)`,
      calls: sql<number>`coalesce(sum(${apiUsage.calls}), 0)`,
      cost: sql<number>`coalesce(sum(${apiUsage.costUsd}), 0)`,
    })
    .from(apiUsage)
    .where(gte(apiUsage.createdAt, monthStart()))
    .groupBy(apiUsage.provider);
  const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
  return {
    tavilyCredits: Number(by.tavily?.credits ?? 0),
    claudeUsd: Number(by.claude?.cost ?? 0),
    googleCalls: Number(by.google?.calls ?? 0),
  };
}

export async function usageForRef(ref: string): Promise<MonthUsage> {
  const rows = await db
    .select({
      provider: apiUsage.provider,
      credits: sql<number>`coalesce(sum(${apiUsage.credits}), 0)`,
      calls: sql<number>`coalesce(sum(${apiUsage.calls}), 0)`,
      cost: sql<number>`coalesce(sum(${apiUsage.costUsd}), 0)`,
    })
    .from(apiUsage)
    .where(and(eq(apiUsage.ref, ref)))
    .groupBy(apiUsage.provider);
  const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
  return {
    tavilyCredits: Number(by.tavily?.credits ?? 0),
    claudeUsd: Number(by.claude?.cost ?? 0),
    googleCalls: Number(by.google?.calls ?? 0),
  };
}

/** Throws BudgetExceededError if spending `needed` more would pass the provider's monthly cap. */
export async function assertBudget(provider: "tavily" | "claude" | "google", needed: number): Promise<void> {
  const cfg = config();
  const u = await monthUsage();
  if (provider === "tavily" && u.tavilyCredits + needed > cfg.TAVILY_MONTHLY_CREDIT_CAP) {
    throw new BudgetExceededError(provider, u.tavilyCredits, cfg.TAVILY_MONTHLY_CREDIT_CAP, "credits");
  }
  if (provider === "claude" && u.claudeUsd + needed > cfg.CLAUDE_MONTHLY_USD_CAP) {
    throw new BudgetExceededError(provider, u.claudeUsd, cfg.CLAUDE_MONTHLY_USD_CAP, "USD");
  }
  if (provider === "google" && u.googleCalls + needed > cfg.GOOGLE_MONTHLY_CALL_CAP) {
    throw new BudgetExceededError(provider, u.googleCalls, cfg.GOOGLE_MONTHLY_CALL_CAP, "calls");
  }
}

export function caps() {
  const cfg = config();
  return {
    tavilyCredits: cfg.TAVILY_MONTHLY_CREDIT_CAP,
    claudeUsd: cfg.CLAUDE_MONTHLY_USD_CAP,
    googleCalls: cfg.GOOGLE_MONTHLY_CALL_CAP,
  };
}
