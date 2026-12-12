import { createHash } from "node:crypto";
import { and, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, evidence, insights, profiles } from "@/db/schema";
import { domainOf } from "@/lib/resolve/normalize";
import { tvExtract, tvMap, tvSearch, type SearchHit } from "@/lib/tavily";

/** Pages on a business's own site worth reading, in priority order. */
const PAGE_HINTS = [
  /about|story|who-we-are|our-/i,
  /menu|services|service|offerings|products|shop|classes|treatments/i,
  /pric|rates|packages|membership/i,
  /team|staff|people|careers|jobs|hiring/i,
  /locations|visit|contact/i,
];
const SKIP = /\.(pdf|jpe?g|png|gif|svg|webp|mp4|zip)(\?|$)|\/(cart|checkout|account|login|wp-admin|tag|category|feed)\b|[?&](page|sort|filter)=/i;
/** Review/aggregator sites are never extracted directly; their search snippets are enough. */
const NO_EXTRACT = ["yelp.com", "tripadvisor.com", "google.com", "facebook.com", "instagram.com"];

const MAX_SITE_PAGES = 5;
const MAX_PAGE_CHARS = 6_000;
/** Map at most 20 URLs: Tavily bills map by pages found, so 50 could cost up to 5 credits. */
const MAP_LIMIT = 20;
/** Evidence younger than this is reused instead of paying for it again. */
export const EVIDENCE_FRESH_MS = 24 * 3600 * 1000;
const WEB_KINDS = ["website", "news", "mention", "listing"] as const;

/** Hash of a business's own site content (order-independent): unchanged → no need to re-run Claude. */
export function siteHashOf(pages: Array<{ url: string; content: string }>): string {
  const text = [...pages]
    .sort((a, b) => a.url.localeCompare(b.url))
    .map((p) => `${p.url}\n${p.content}`)
    .join("\n");
  return createHash("sha256").update(text.replace(/\s+/g, " ")).digest("hex");
}

export function pickSitePages(home: string, urls: string[], max = MAX_SITE_PAGES): string[] {
  const domain = domainOf(home);
  const same = urls.filter((u) => domainOf(u) === domain && !SKIP.test(u));
  const picked = [home];
  for (const re of PAGE_HINTS) {
    const hit = same.find((u) => re.test(new URL(u).pathname) && !picked.includes(u));
    if (hit) picked.push(hit);
    if (picked.length >= max) break;
  }
  return picked;
}

export type CollectedEvidence = {
  businessId: string;
  ids: string[];
  /** True when evidence from the last 24 hours was reused (no Tavily credits spent). */
  reused: boolean;
  /** Hash of the business's own website content: unchanged hash → no need to re-run Claude. */
  siteHash: string;
  websitePages: number;
  mentions: number;
};

/** The business's web evidence if it was fetched within the last 24 hours. */
async function freshEvidence(businessId: string): Promise<CollectedEvidence | null> {
  const rows = await db
    .select()
    .from(evidence)
    .where(
      and(
        eq(evidence.businessId, businessId),
        inArray(evidence.kind, [...WEB_KINDS]),
        gte(evidence.fetchedAt, new Date(Date.now() - EVIDENCE_FRESH_MS)),
      ),
    );
  if (!rows.length) return null;
  const site = rows.filter((r) => r.kind === "website");
  return {
    businessId,
    ids: rows.map((r) => r.id),
    reused: true,
    siteHash: siteHashOf(site),
    websitePages: site.length,
    mentions: rows.length - site.length,
  };
}

/** Evidence ids that insights or profiles cite: kept even when a later fetch no longer finds the URL. */
async function citedEvidenceIds(businessId: string): Promise<Set<string>> {
  const cited = new Set<string>();
  for (const i of await db.select({ ids: insights.evidenceIds }).from(insights)) for (const id of i.ids) cited.add(id);
  const [p] = await db.select({ revenue: profiles.revenue }).from(profiles).where(eq(profiles.businessId, businessId));
  for (const id of p?.revenue?.evidenceIds ?? []) cited.add(id);
  return cited;
}

/**
 * Gathers web evidence for one business (≈5 Tavily credits) and stores it. Evidence from the last
 * 24 hours is reused unless `refetch` is set. Ids stay stable: a URL found again keeps its row.
 */
export async function collectEvidence(
  businessId: string,
  opts: { ref?: string; refetch?: boolean } = {},
): Promise<CollectedEvidence> {
  const ref = opts.ref;
  if (!opts.refetch) {
    const fresh = await freshEvidence(businessId);
    if (fresh) return fresh;
  }
  const [b] = await db.select().from(businesses).where(eq(businesses.id, businessId));
  if (!b) throw new Error(`Business ${businessId} not found`);
  const now = new Date();
  const rows: Array<typeof evidence.$inferInsert> = [];

  // 1. The business's own site.
  if (b.websiteUrl) {
    let urls: string[] = [];
    try {
      urls = await tvMap(b.websiteUrl, { limit: MAP_LIMIT, maxDepth: 1, ref });
    } catch {
      urls = [];
    }
    const pages = pickSitePages(b.websiteUrl, urls);
    const { pages: got } = await tvExtract(pages, { ref, operation: "extract:site" });
    for (const p of got) {
      const content = p.content.slice(0, MAX_PAGE_CHARS);
      rows.push({ businessId, url: p.url, title: p.title, content, kind: "website", fetchedAt: now });
    }
  }

  // 2. What the rest of the web says (last N years): mentions, news, reviews, reported figures.
  const where = [b.city, b.region].filter(Boolean).join(" ");
  const ownDomain = b.websiteDomain ? [b.websiteDomain] : [];
  const searches: Array<Promise<SearchHit[]>> = [
    tvSearch(`"${b.name}" ${where}`.trim(), {
      depth: "advanced",
      maxResults: 8,
      chunksPerSource: 3,
      excludeDomains: ownDomain,
      ref,
      operation: "search:mentions",
    }),
    tvSearch(`"${b.name}" ${where} revenue OR employees OR "annual sales" OR expansion`.trim(), {
      depth: "basic",
      maxResults: 5,
      excludeDomains: ownDomain,
      ref,
      operation: "search:revenue",
    }),
  ];
  const seen = new Set(rows.map((r) => r.url));
  for (const hits of await Promise.all(searches)) {
    for (const h of hits) {
      if (seen.has(h.url)) continue;
      seen.add(h.url);
      const d = domainOf(h.url) ?? "";
      rows.push({
        businessId,
        url: h.url,
        title: h.title,
        content: h.content.slice(0, 2_000),
        kind: NO_EXTRACT.some((x) => d.endsWith(x)) ? "listing" : h.publishedDate ? "news" : "mention",
        publishedDate: h.publishedDate ?? null,
        fetchedAt: now,
      });
    }
  }

  // Upsert by URL so ids stay stable (insights and revenue cite them). URLs not found this time are
  // removed, unless something cites them.
  const cited = await citedEvidenceIds(businessId);
  const ids = await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: evidence.id, url: evidence.url })
      .from(evidence)
      .where(and(eq(evidence.businessId, businessId), inArray(evidence.kind, [...WEB_KINDS])));
    const byUrl = new Map<string, string[]>();
    for (const e of existing) byUrl.set(e.url, [...(byUrl.get(e.url) ?? []), e.id]);
    const out: string[] = [];
    for (const r of rows) {
      const have = byUrl.get(r.url);
      if (have?.length) {
        const { businessId: _b, ...fields } = r;
        void _b;
        await tx.update(evidence).set(fields).where(inArray(evidence.id, have));
        out.push(have[0]);
      } else {
        const [ins] = await tx.insert(evidence).values(r).returning({ id: evidence.id });
        out.push(ins.id);
      }
    }
    const found = new Set(rows.map((r) => r.url));
    const gone = existing.filter((e) => !found.has(e.url) && !cited.has(e.id)).map((e) => e.id);
    for (let i = 0; i < gone.length; i += 500) await tx.delete(evidence).where(inArray(evidence.id, gone.slice(i, i + 500)));
    return out;
  });

  return {
    businessId,
    ids,
    reused: false,
    siteHash: siteHashOf(rows.filter((r) => r.kind === "website")),
    websitePages: rows.filter((r) => r.kind === "website").length,
    mentions: rows.filter((r) => r.kind !== "website").length,
  };
}
