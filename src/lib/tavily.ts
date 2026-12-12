import { tavily } from "@tavily/core";
import { config } from "./config";
import { assertBudget, logUsage } from "./usage";

type TavilyClient = ReturnType<typeof tavily>;
let client: TavilyClient | undefined;
function tv(): TavilyClient {
  client ??= tavily({ apiKey: config().TAVILY_API_KEY, clientName: "local-biz-intel" });
  return client;
}

/** YYYY-MM-DD, `years` before `now`. Discovery and mention searches only look this far back. */
export function lookbackStartDate(years = config().TAVILY_LOOKBACK_YEARS, now = new Date()): string {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - Math.floor(years));
  d.setUTCDate(d.getUTCDate() - Math.round((years % 1) * 365));
  return d.toISOString().slice(0, 10);
}

export type SearchOpts = {
  depth?: "basic" | "advanced" | "fast" | "ultra-fast";
  maxResults?: number;
  topic?: "general" | "news";
  /** Restrict to the lookback window (default true). */
  recent?: boolean;
  timeRange?: "day" | "week" | "month" | "year";
  includeDomains?: string[];
  excludeDomains?: string[];
  country?: string;
  chunksPerSource?: number;
  ref?: string;
  operation?: string;
};

export type SearchHit = { url: string; title: string; content: string; score: number; publishedDate?: string };

const searchCost = (depth: SearchOpts["depth"]) => (depth === "advanced" ? 2 : 1);

export async function tvSearch(query: string, o: SearchOpts = {}): Promise<SearchHit[]> {
  const depth = o.depth ?? "basic";
  await assertBudget("tavily", searchCost(depth));
  const res = await tv().search(query.slice(0, 400), {
    searchDepth: depth,
    maxResults: o.maxResults ?? 8,
    topic: o.topic ?? "general",
    ...(o.timeRange ? { timeRange: o.timeRange } : o.recent === false ? {} : { startDate: lookbackStartDate() }),
    ...(o.includeDomains?.length ? { includeDomains: o.includeDomains } : {}),
    ...(o.excludeDomains?.length ? { excludeDomains: o.excludeDomains } : {}),
    ...(o.country ? { country: o.country } : {}),
    ...(o.chunksPerSource && (depth === "advanced" || depth === "fast") ? { chunksPerSource: o.chunksPerSource } : {}),
    includeUsage: true,
  });
  await logUsage({
    provider: "tavily",
    operation: o.operation ?? `search:${depth}`,
    credits: res.usage?.credits ?? searchCost(depth),
    ref: o.ref,
  });
  return res.results.map((r) => ({
    url: r.url,
    title: r.title,
    content: r.content,
    score: r.score,
    publishedDate: r.publishedDate || undefined,
  }));
}

export type ExtractedPage = { url: string; title: string | null; content: string };

/** Extracts pages (≤ 20). Pages that fail in basic mode are retried once in advanced mode. */
export async function tvExtract(
  urls: string[],
  o: { query?: string; chunksPerSource?: number; ref?: string; operation?: string } = {},
): Promise<{ pages: ExtractedPage[]; failed: string[] }> {
  const list = [...new Set(urls)].slice(0, 20);
  if (!list.length) return { pages: [], failed: [] };
  const opts = {
    format: "markdown" as const,
    includeUsage: true,
    timeout: 45,
    ...(o.query ? { query: o.query, chunksPerSource: o.chunksPerSource ?? 3 } : {}),
  };

  await assertBudget("tavily", Math.ceil(list.length / 5));
  const basic = await tv().extract(list, { ...opts, extractDepth: "basic" });
  await logUsage({
    provider: "tavily",
    operation: o.operation ?? "extract:basic",
    credits: basic.usage?.credits ?? Math.ceil(list.length / 5),
    ref: o.ref,
  });
  const pages: ExtractedPage[] = basic.results.map((r) => ({ url: r.url, title: r.title, content: r.rawContent }));
  let failed = basic.failedResults.map((f) => f.url);

  if (failed.length) {
    await assertBudget("tavily", Math.ceil(failed.length / 5) * 2);
    const adv = await tv().extract(failed, { ...opts, extractDepth: "advanced" });
    await logUsage({
      provider: "tavily",
      operation: "extract:advanced",
      credits: adv.usage?.credits ?? Math.ceil(failed.length / 5) * 2,
      ref: o.ref,
    });
    pages.push(...adv.results.map((r) => ({ url: r.url, title: r.title, content: r.rawContent })));
    failed = adv.failedResults.map((f) => f.url);
  }
  return { pages: pages.filter((p) => p.content?.trim()), failed };
}

/** Lists a site's URLs (no content). */
export async function tvMap(
  url: string,
  o: { limit?: number; maxDepth?: number; instructions?: string; ref?: string } = {},
): Promise<string[]> {
  const est = o.instructions ? 2 : 1;
  await assertBudget("tavily", est);
  const res = await tv().map(url, {
    limit: o.limit ?? 40,
    maxDepth: o.maxDepth ?? 1,
    ...(o.instructions ? { instructions: o.instructions } : {}),
    includeUsage: true,
    timeout: 60,
  });
  await logUsage({ provider: "tavily", operation: "map", credits: res.usage?.credits ?? est, ref: o.ref });
  return res.results;
}

export type TavilyAccount = { plan: string; used: number; limit: number | null; paygoUsed: number };

/** The account's plan usage from Tavily's /usage endpoint, or null if unavailable. */
export async function tavilyAccount(): Promise<TavilyAccount | null> {
  try {
    const res = await fetch("https://api.tavily.com/usage", {
      headers: { Authorization: `Bearer ${config().TAVILY_API_KEY}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      account?: { current_plan?: string; plan_usage?: number; plan_limit?: number | null; paygo_usage?: number };
    };
    if (!j.account) return null;
    return {
      plan: j.account.current_plan ?? "unknown",
      used: j.account.plan_usage ?? 0,
      limit: j.account.plan_limit ?? null,
      paygoUsed: j.account.paygo_usage ?? 0,
    };
  } catch {
    return null;
  }
}
