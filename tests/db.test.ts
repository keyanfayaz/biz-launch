import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { businesses, jobs } from "@/db/schema";
import { claimNext, completeJob, enqueue, failJob } from "@/lib/jobs";
import { refreshGoogleCoords } from "@/lib/my-business";
import { assertBudget, BudgetExceededError, claudeCostUsd, logUsage, monthUsage } from "@/lib/usage";

beforeAll(async () => {
  await runMigrations();
});

describe("job queue", () => {
  it("claims each job once, oldest first, and dedupes", async () => {
    const a = await enqueue("deep_enrich", { businessId: "a" }, { dedupeKey: "deep:a" });
    const again = await enqueue("deep_enrich", { businessId: "a" }, { dedupeKey: "deep:a" });
    expect(again).toBe(a);
    const b = await enqueue("deep_enrich", { businessId: "b" });
    const [x, y, z] = await Promise.all([claimNext(), claimNext(), claimNext()]);
    const claimed = [x, y, z].filter(Boolean).map((j) => j!.id);
    expect(new Set(claimed)).toEqual(new Set([a, b]));
    expect(await claimNext()).toBeNull();
    await completeJob(a, { ok: true });
    const [row] = await db.select().from(jobs).where(eq(jobs.id, a));
    expect(row.status).toBe("done");
  });

  it("retries with backoff, then errors; budget failures block", async () => {
    const id = await enqueue("deep_enrich", { businessId: "c" }, { maxAttempts: 2 });
    const j1 = (await claimNext())!;
    expect(j1.id).toBe(id);
    await failJob(j1, new Error("boom"));
    let [row] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(row.status).toBe("queued");
    expect(row.runAfter.getTime()).toBeGreaterThan(Date.now());
    expect(await claimNext()).toBeNull(); // not due yet
    await db.update(jobs).set({ runAfter: new Date(0) }).where(eq(jobs.id, id));
    const j2 = (await claimNext())!;
    await failJob(j2, new Error("boom again"));
    [row] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(row.status).toBe("error");

    const blocked = await enqueue("deep_enrich", { businessId: "d" });
    await failJob((await claimNext())!, new Error("over budget"), { blocked: true });
    [row] = await db.select().from(jobs).where(eq(jobs.id, blocked));
    expect(row.status).toBe("blocked");
  });
});

describe("budget guard", () => {
  it("prices Claude calls by model", () => {
    expect(claudeCostUsd("claude-sonnet-5-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(2);
    expect(claudeCostUsd("claude-opus-5-5", { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(20);
  });

  it("refuses work that would pass a monthly cap", async () => {
    await assertBudget("tavily", 5); // cap is 10 in tests
    await logUsage({ provider: "tavily", operation: "search:advanced", credits: 8 });
    expect((await monthUsage()).tavilyCredits).toBe(8);
    await expect(assertBudget("tavily", 5)).rejects.toBeInstanceOf(BudgetExceededError);
    await assertBudget("tavily", 2);
    await logUsage({ provider: "google", operation: "text_search_pro", calls: 5 });
    await expect(assertBudget("google", 1)).rejects.toBeInstanceOf(BudgetExceededError);
  });
});

describe("Google coordinate expiry", () => {
  it("never keeps expired Google coordinates it can't refresh silently", async () => {
    const [b] = await db
      .insert(businesses)
      .values({
        name: "Test Place",
        nameNorm: "test place",
        lat: 30.1,
        lng: -97.1,
        coordsSource: "google",
        coordsExpiresAt: new Date(Date.now() - 1000),
        lastSeenAt: new Date(),
      })
      .returning();
    // No Google key in tests and no address to geocode: it is reported, not silently kept.
    const r = await refreshGoogleCoords();
    expect(r.failed).toBe(1);
    expect(r.refreshed).toBe(0);
    await db.delete(businesses).where(eq(businesses.id, b.id));
  });
});

describe("worker restarts", () => {
  it("re-runs free scans but never re-runs a paid job that was cut off", async () => {
    const { requeueStale, defaultAttempts } = await import("@/lib/jobs");
    expect(defaultAttempts("deep_enrich", {})).toBe(1);
    expect(defaultAttempts("run_analysis", {})).toBe(1);
    expect(defaultAttempts("discover_area", {})).toBe(2);
    expect(defaultAttempts("discover_area", { web: { city: "Austin, TX", categories: ["coffee_shop"] } })).toBe(1);

    await db.update(jobs).set({ status: "done" }); // clear earlier tests' jobs
    const paid = await enqueue("deep_enrich", { businessId: "p" });
    const free = await enqueue("discover_area", { areaId: "x" });
    await claimNext();
    await claimNext();
    const r = await requeueStale(0);
    expect(r).toEqual({ requeued: 1, interrupted: 1 });
    const [p] = await db.select().from(jobs).where(eq(jobs.id, paid));
    const [f] = await db.select().from(jobs).where(eq(jobs.id, free));
    expect(p.status).toBe("error");
    expect(f.status).toBe("queued");
  });
});
