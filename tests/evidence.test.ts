import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Tavily is mocked: these tests never spend credits.
const tavily = vi.hoisted(() => ({
  pages: [] as Array<{ url: string; title: string; content: string }>,
  hits: [] as Array<{ url: string; title: string; content: string; score: number }>,
  calls: 0,
}));
vi.mock("@/lib/tavily", () => ({
  tvMap: vi.fn(async () => {
    tavily.calls++;
    return tavily.pages.map((p) => p.url);
  }),
  tvExtract: vi.fn(async () => {
    tavily.calls++;
    return { pages: tavily.pages, failed: [] };
  }),
  tvSearch: vi.fn(async () => {
    tavily.calls++;
    return tavily.hits;
  }),
}));

import { db } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { businesses, evidence, insights, analyses, profiles } from "@/db/schema";
import { collectEvidence, siteHashOf } from "@/lib/enrich/collect";
import { deepEnrich } from "@/lib/enrich/profile";

let bizId = "";
beforeAll(async () => {
  await runMigrations();
  const [b] = await db
    .insert(businesses)
    .values({ name: "Test Cafe", nameNorm: "test cafe", lat: 30, lng: -97, coordsSource: "osm", websiteUrl: "https://testcafe.example", websiteDomain: "testcafe.example", lastSeenAt: new Date() })
    .returning();
  bizId = b.id;
});

beforeEach(() => {
  tavily.calls = 0;
  tavily.pages = [
    { url: "https://testcafe.example", title: "Home", content: "We roast coffee." },
    { url: "https://testcafe.example/about", title: "About", content: "Since 2010." },
  ];
  tavily.hits = [
    { url: "https://news.example/a", title: "A", content: "Test Cafe opens", score: 1 },
    { url: "https://news.example/b", title: "B", content: "Test Cafe expands", score: 1 },
  ];
});

const urlToId = async () =>
  new Map((await db.select().from(evidence).where(eq(evidence.businessId, bizId))).map((e) => [e.url, e.id]));

describe("evidence", () => {
  it("keeps ids stable across refetches and only removes uncited URLs that are gone", async () => {
    const first = await collectEvidence(bizId, { refetch: true });
    expect(first.reused).toBe(false);
    const before = await urlToId();
    expect(before.size).toBe(4);

    // An insight cites news/b; the next fetch finds neither news/a nor news/b.
    const [a] = await db.insert(analyses).values({ type: "competitors", baseBusinessId: bizId, params: { radiusM: 1000, includeUnknownRevenue: true, topN: 1 } }).returning();
    await db.insert(insights).values({
      analysisId: a.id,
      kind: "gap",
      title: "t",
      summary: "s",
      actions: [],
      impact: 3,
      confidence: "medium",
      businessIds: [bizId],
      evidenceIds: [before.get("https://news.example/b")!],
    });
    tavily.hits = [{ url: "https://news.example/c", title: "C", content: "new", score: 1 }];
    tavily.pages[1].content = "Since 2010. Now with tacos.";

    const second = await collectEvidence(bizId, { refetch: true });
    const after = await urlToId();
    expect(after.get("https://testcafe.example")).toBe(before.get("https://testcafe.example"));
    expect(after.get("https://testcafe.example/about")).toBe(before.get("https://testcafe.example/about"));
    expect(after.has("https://news.example/a")).toBe(false); // gone and uncited
    expect(after.get("https://news.example/b")).toBe(before.get("https://news.example/b")); // gone but cited
    expect(after.has("https://news.example/c")).toBe(true);
    expect(second.siteHash).not.toBe(first.siteHash);
  });

  it("reuses evidence from the last 24 hours without calling Tavily", async () => {
    const r = await collectEvidence(bizId);
    expect(r.reused).toBe(true);
    expect(tavily.calls).toBe(0);
    expect(r.websitePages).toBe(2);
  });

  it("hashes site content independently of page order", () => {
    const p = [
      { url: "b", content: "two" },
      { url: "a", content: "one" },
    ];
    expect(siteHashOf(p)).toBe(siteHashOf([...p].reverse()));
  });

  it("checks for an owner-edited profile before paying for anything", async () => {
    await db.insert(profiles).values({ businessId: bizId, summary: "mine", ownerEdited: true, model: "test", contentHash: "x", enrichedAt: new Date(), revenue: { kind: "unknown", evidenceIds: [] } });
    await db.delete(evidence).where(eq(evidence.businessId, bizId));
    const r = await deepEnrich(bizId);
    expect(r).toMatchObject({ ranClaude: false, reason: "profile edited by owner" });
    expect(tavily.calls).toBe(0);
  });
});
