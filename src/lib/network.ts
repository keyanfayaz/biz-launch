/**
 * The network page. Tavily checks the web for what the closest neighbors and the local market did in the past
 * month; Claude groups the nearby businesses by how they relate to yours (competitors, customers, partners,
 * suppliers, helpers), with a reason for each, and picks out what is happening and what to do. Cached per radius.
 * Plus two on-demand, cached Claude results: a comparison with one business, and a business's profile written
 * from its map listing alone (to show what Tavily's web evidence adds).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import {
  aiResults,
  businesses,
  evidence,
  profiles,
  type ComparisonPoint,
  type ComparisonSource,
  type PairComparison,
} from "@/db/schema";
import { features, loadCandidates, type Candidate } from "@/lib/analysis/run";
import { ProfileSchema, SYSTEM as PROFILE_SYSTEM, buildPrompt, normalizeRevenue, vocabulary, type ProfileOutput } from "@/lib/enrich/profile";
import { haversineM } from "@/lib/geo";
import { helpersFor } from "@/lib/helpers";
import { HttpError } from "@/lib/http";
import { tvSearch } from "@/lib/tavily";
import { humanize } from "@/lib/taxonomy/categories";
import { MODELS, structured } from "@/lib/llm/claude";
import { competitorScore, complementScore } from "@/lib/match/score";
import { tagsFor, type BusinessTag } from "@/lib/taxonomy/tags";

type Biz = typeof businesses.$inferSelect;
type Prof = typeof profiles.$inferSelect;

/** Tag facets that describe what a business is like (industry tags are the category tree: not shown). */
const FACETS = ["offering", "segment", "attribute", "channel"] as const;
const tagKey = (t: { facet: string; slug: string }) => `${t.facet}:${t.slug}`;

export type ProfileLite = {
  summary: string;
  offerings: string[];
  segments: string[];
  priceTier: number | null;
  channels: string[];
  attributes: string[];
  strengths: string[];
  complaints: string[];
  hiring: boolean;
  expanding: boolean;
  recentNews: string[];
  employees: string | null;
  ownership: string | null;
  revenue: { kind: string; band: string | null; confidence: string | null; rationale: string };
};

const emp = (min: number | null, max: number | null) =>
  min == null && max == null ? null : min === max || max == null ? `${min}` : min == null ? `up to ${max}` : `${min}–${max}`;

function liteFromRow(p: Prof): ProfileLite {
  return {
    summary: p.summary,
    offerings: p.offerings,
    segments: p.customerSegments,
    priceTier: p.priceTier,
    channels: p.channels,
    attributes: p.attributes,
    strengths: p.strengths,
    complaints: p.complaints,
    hiring: p.signals.hiring,
    expanding: p.signals.expanding,
    recentNews: p.signals.recentNews,
    employees: emp(p.employeeMin, p.employeeMax),
    ownership: p.ownership,
    revenue: { kind: p.revenue.kind, band: p.revenue.band ?? null, confidence: p.revenue.confidence ?? null, rationale: p.revenue.rationale ?? "" },
  };
}

function liteFromOutput(o: ProfileOutput): ProfileLite {
  const r = normalizeRevenue(o.revenue, new Map());
  return {
    summary: o.summary,
    offerings: o.offerings,
    segments: o.customer_segments,
    priceTier: o.price_tier === "unknown" ? null : Number(o.price_tier),
    channels: o.channels,
    attributes: o.attributes,
    strengths: o.strengths,
    complaints: o.complaints,
    hiring: o.signals.hiring,
    expanding: o.signals.expanding,
    recentNews: o.signals.recent_news,
    employees: emp(o.employees.min, o.employees.max),
    ownership: o.ownership,
    revenue: { kind: r.kind, band: r.band ?? null, confidence: r.confidence ?? null, rationale: r.rationale ?? "" },
  };
}

export type StoredPair = PairComparison & { createdAt: number };
export type StoredNoTavily = { profile: ProfileLite; createdAt: number };
export type EvidenceLink = { title: string | null; url: string; date: string | null; kind: string };

export type Relation = "competitor" | "customer" | "partner" | "supplier" | "helper";
export type WebHit = { title: string; url: string; date: string | null };
export type MapGroup = { key: string; label: string; relation: Relation; why: string; members: Array<{ id: string; reason: string }> };
export type MapItem = { text: string; businessIds: string[]; sources: ComparisonSource[] };

/** Claude's map of a business's local network, built from stored profiles plus fresh Tavily searches. */
export type NetworkMap = {
  radiusM: number;
  summary: string;
  groups: MapGroup[];
  happening: MapItem[];
  moves: Array<MapItem & { title: string }>;
  /** Fresh Tavily results (past month) per neighbor that was checked. */
  web: Record<string, WebHit[]>;
  queries: string[];
  checked: number;
  credits: number;
  createdAt: number;
};

export type NetNode = {
  id: string;
  name: string;
  category: string | null;
  distanceM: number;
  isChain: boolean;
  groupKey: string;
  relation: Relation;
  reason: string;
  profile: ProfileLite | null;
  sharedTags: string[];
  fresh: WebHit[];
  evidence: EvidenceLink[];
  evidenceCount: number;
  comparison: StoredPair | null;
  noTavily: StoredNoTavily | null;
};

export type NetTag = { key: string; facet: string; label: string; sharedBy: number };

export type Network = {
  radiusM: number;
  base: {
    id: string;
    name: string;
    category: string | null;
    profile: ProfileLite | null;
    ownerProvided: boolean;
    evidence: EvidenceLink[];
    evidenceCount: number;
    noTavily: StoredNoTavily | null;
  };
  tags: NetTag[];
  /** Null until the map is built for this radius. */
  map: NetworkMap | null;
  nodes: NetNode[];
  /** How many nearby businesses a map build would consider. */
  poolSize: number;
};

const KIND_RANK: Record<string, number> = { news: 0, mention: 1, website: 2, listing: 3 };

async function evidenceByBusiness(ids: string[]): Promise<Map<string, Array<typeof evidence.$inferSelect>>> {
  const out = new Map<string, Array<typeof evidence.$inferSelect>>();
  if (!ids.length) return out;
  const rows = await db.select().from(evidence).where(inArray(evidence.businessId, ids));
  for (const r of rows) {
    if (!r.businessId) continue;
    const list = out.get(r.businessId) ?? [];
    list.push(r);
    out.set(r.businessId, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => (KIND_RANK[a.kind] ?? 4) - (KIND_RANK[b.kind] ?? 4) || (b.publishedDate ?? "").localeCompare(a.publishedDate ?? ""));
  }
  return out;
}

const link = (e: typeof evidence.$inferSelect): EvidenceLink => ({ title: e.title, url: e.url, date: e.publishedDate, kind: e.kind });

async function latest(kind: "pair" | "no_tavily", businessId: string, otherId: string | null) {
  const [row] = await db
    .select()
    .from(aiResults)
    .where(
      and(
        eq(aiResults.kind, kind),
        eq(aiResults.businessId, businessId),
        otherId ? eq(aiResults.otherBusinessId, otherId) : isNull(aiResults.otherBusinessId),
      ),
    )
    .orderBy(desc(aiResults.createdAt))
    .limit(1);
  return row ?? null;
}

async function latestMap(businessId: string, radiusM: number): Promise<NetworkMap | null> {
  const rows = await db
    .select()
    .from(aiResults)
    .where(and(eq(aiResults.kind, "network"), eq(aiResults.businessId, businessId)))
    .orderBy(desc(aiResults.createdAt))
    .limit(20);
  const row = rows.find((r) => (r.result as { radiusM?: number }).radiusM === radiusM);
  return row ? { ...(row.result as unknown as NetworkMap), createdAt: row.createdAt.getTime() } : null;
}

type Base = { b: Biz; p: Prof | null; tags: BusinessTag[] };

async function loadBase(baseId: string): Promise<Base> {
  const [b] = await db.select().from(businesses).where(eq(businesses.id, baseId));
  if (!b) throw new HttpError(404, "Business not found");
  const [p] = await db.select().from(profiles).where(eq(profiles.businessId, baseId));
  const tags = ((await tagsFor(db, [baseId])).get(baseId) ?? []).filter((t) => (FACETS as readonly string[]).includes(t.facet));
  return { b, p: p ?? null, tags };
}

type PoolItem = { c: Candidate; hint: string; rank: number };

/**
 * The nearby businesses worth showing Claude (≤ 45): those with a web profile, close lookalikes known only from
 * map data, and a couple per kind of help. The heuristic scores only shortlist; Claude decides what matters.
 */
async function candidatePool(base: Base, radiusM: number): Promise<PoolItem[]> {
  const baseF = features(base.b, base.p, base.tags, 0);
  const all = await loadCandidates(base.b, radiusM);
  const scored = all.map((c) => ({ c, comp: competitorScore(baseF, c.f, radiusM).score, compl: complementScore(baseF, c.f, radiusM).score }));
  const pool = new Map<string, PoolItem>();
  for (const s of scored
    .filter((s) => s.c.p && (s.c.p.offerings.length > 0 || s.c.tags.length > 0))
    .sort((x, y) => Math.max(y.comp, y.compl) - Math.max(x.comp, x.compl))
    .slice(0, 30)) {
    pool.set(s.c.b.id, { c: s.c, hint: s.comp >= s.compl ? "similar offer" : "different offer", rank: Math.max(s.comp, s.compl) });
  }
  for (const s of scored
    .filter((s) => !s.c.p && s.comp >= 0.45)
    .sort((x, y) => y.comp - x.comp)
    .slice(0, 6)) {
    pool.set(s.c.b.id, { c: s.c, hint: "same kind of business, map data only", rank: s.comp });
  }
  const byId = new Map(all.map((c) => [c.b.id, c]));
  const { groups } = await helpersFor(base.b.id, radiusM, 2);
  for (const g of groups) {
    for (const h of g.items) {
      const c = byId.get(h.id);
      if (c && !pool.has(h.id)) pool.set(h.id, { c, hint: `${g.label}: ${h.why}`, rank: 0.3 });
    }
  }
  return [...pool.values()].slice(0, 45);
}

/** A result is about this business only if it names it (Tavily also returns same-name businesses elsewhere). */
function namesBusiness(name: string, hit: { title: string; content: string; url: string }, domain: string | null) {
  if (domain && hit.url.includes(domain)) return true;
  const core = name
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(/\b(the|llc|inc|co|ltd|corp|company)\b/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
  if (!core) return false;
  const text = `${hit.title} ${hit.content}`.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ");
  return text.includes(core);
}

const GENERIC_CATEGORIES = new Set(["professional_service", "other", "business", "service", "store", "shop"]);

const MapSchema = z.object({
  summary: z.string().describe("Two sentences for B0's owner: how they sit in their local network, and the single most useful thing in it."),
  groups: z
    .array(
      z.object({
        label: z.string().describe("Plain words from B0's point of view, under 40 characters, e.g. \"Cafés you could sell to\"."),
        relation: z.enum(["competitor", "customer", "partner", "supplier", "helper"]),
        why: z.string().describe("One sentence: why this group matters to B0."),
        members: z
          .array(
            z.object({
              id: z.string().describe("The business's N-id."),
              reason: z.string().describe("Under 120 characters, specific to this business and B0: the shared customer, the overlapping offer, what B0 could sell them or get from them."),
            }),
          )
          .describe("2–8 businesses."),
      }),
    )
    .describe("3–6 groups."),
  happening: z
    .array(
      z.object({
        text: z.string().describe("One or two sentences: what happened and why it matters to B0."),
        businesses: z.array(z.string()).describe("N-ids involved; may be empty for local news or events."),
        sources: z.array(z.string()).describe("W-ids."),
      }),
    )
    .describe("Up to 5 recent things from the W results that matter to B0. Empty if none do."),
  moves: z
    .array(
      z.object({
        title: z.string().describe("Under 70 characters."),
        text: z.string().describe("Two sentences: what to do and with whom."),
        businesses: z.array(z.string()).describe("N-ids involved."),
        sources: z.array(z.string()).describe("W-ids, or P0 / N-ids for facts from profiles."),
      }),
    )
    .describe("2–3 concrete things B0 could do this month."),
});

const MAP_SYSTEM = `You map a local business's network for its owner (B0): which nearby businesses matter to them and why, and what is happening around them right now.

You get B0's profile, the nearby businesses (N-ids) with what is known about each, and fresh web results from Tavily (W-ids) from the past month: recent mentions of some neighbors, plus local events and news.

Groups. Put the neighbors that genuinely matter to B0 into 3–6 groups by how they relate to B0:
- competitor: sells a similar offer to the same customers.
- customer: could buy what B0 sells.
- partner: different offer to the same customers (co-marketing, referrals, bundles, events).
- supplier: sells something B0 uses.
- helper: a service that would help B0 grow (marketing, printing, events, finance, staffing).
Name each group plainly from B0's side, like "Cafés you could sell to" or "Agencies chasing the same brands". Leave out businesses with no real connection: a few well-explained members beat a full map. Each business appears at most once. Every member gets a reason specific to that pair, from the data given. Don't call a business a competitor just because it is nearby.

Happening. Up to 5 recent things from the W results that matter to B0: a neighbor's launch, hiring, opening or event; a local event where B0's customers will be; local market news. Each cites its W-ids. Skip results about a different business with a similar name, directory listings, and anything undated or stale that only describes the business.

Moves. 2–3 concrete things B0 could do this month, naming the businesses involved and citing sources.

Write business names in all text, never N-ids, W-ids or B0. Revenue marked "est." is an estimate.`;

function neighborLine(ref: string, it: PoolItem): string {
  const { b, p, tags, distanceM } = it.c;
  const attrs = `id="${ref}" name="${b.name.replace(/"/g, "'")}" category="${b.primaryCategory ?? "unknown"}" distance="${(distanceM / 1609.344).toFixed(1)} mi"${b.isChain ? ' chain="true"' : ""}`;
  if (!p) {
    const t = tags.slice(0, 6).map((x) => x.label).join(", ");
    return `<n ${attrs} profile="map data only">${t ? `tags: ${t}; ` : ""}shortlisted as: ${it.hint}</n>`;
  }
  const parts = [
    p.summary.slice(0, 240),
    p.offerings.length ? `offers: ${p.offerings.slice(0, 6).join(", ")}` : "",
    p.customerSegments.length ? `customers: ${p.customerSegments.slice(0, 4).join(", ")}` : "",
    p.channels.length ? `channels: ${p.channels.slice(0, 4).join(", ")}` : "",
    p.priceTier ? `price: ${"$".repeat(p.priceTier)}` : "",
    p.signals.hiring ? "hiring" : "",
    p.signals.expanding ? "expanding" : "",
    p.signals.recentNews.length ? `news: ${p.signals.recentNews.slice(0, 2).join(" / ")}` : "",
    `shortlisted as: ${it.hint}`,
  ].filter(Boolean);
  return `<n ${attrs}>${parts.join("; ")}</n>`;
}

/**
 * Builds the AI map of a business's network: Tavily checks the web for what the closest neighbors and the
 * local market did in the past month, then Claude groups the neighbors by how they relate to the business,
 * with a reason for each, and picks out what's happening and what to do. Cached per radius.
 */
export async function buildNetworkMap(baseId: string, radiusM: number, force = false): Promise<NetworkMap> {
  if (!force) {
    const hit = await latestMap(baseId, radiusM);
    if (hit) return hit;
  }
  const base = await loadBase(baseId);
  const pool = await candidatePool(base, radiusM);
  if (!pool.length) throw new HttpError(400, "No businesses with profiles nearby: widen the radius or discover the area first.");

  // Tavily: the past month for the 8 most relevant independent neighbors, plus local events and news.
  const city = base.b.city ?? "Austin";
  const now = new Date();
  const month = now.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const year = now.getUTCFullYear();
  const segment = base.tags.find((t) => t.facet === "segment")?.label;
  const cat = base.b.primaryCategory && !GENERIC_CATEGORIES.has(base.b.primaryCategory) ? humanize(base.b.primaryCategory).toLowerCase() : "small business";
  const toCheck = pool
    .filter((x) => x.c.p && !x.c.b.isChain)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 8);
  const localQueries = [`${city} ${segment ?? cat} events ${month} ${year}`, `${city} ${cat} news`];
  const ref = `network:${baseId}`;
  const [neighborHits, localHits] = await Promise.all([
    Promise.all(
      toCheck.map((x) =>
        tvSearch(`"${x.c.b.name}" ${city}`, { timeRange: "month", maxResults: 3, operation: "network:activity", ref }).catch(() => []),
      ),
    ),
    Promise.all(
      localQueries.map((q, i) =>
        tvSearch(q, { timeRange: "month", maxResults: 5, topic: i === 1 ? "news" : "general", operation: "network:local", ref }).catch(() => []),
      ),
    ),
  ]);

  const refs = new Map<string, ComparisonSource>();
  const web: Record<string, WebHit[]> = {};
  const wText: string[] = [];
  const addHit = (about: string, h: { title: string; url: string; content: string; publishedDate?: string }) => {
    const id = `W${refs.size + 1}`;
    refs.set(id, { label: h.title || new URL(h.url).hostname, url: h.url });
    wText.push(
      `<w id="${id}" about="${about}"${h.publishedDate ? ` date="${h.publishedDate.slice(0, 10)}"` : ""} url="${h.url}">${h.title}\n${h.content.slice(0, 500)}</w>`,
    );
  };
  const nRef = new Map<string, string>(); // N-id -> business id
  const idToN = new Map<string, string>();
  pool.forEach((x, i) => {
    nRef.set(`N${i + 1}`, x.c.b.id);
    idToN.set(x.c.b.id, `N${i + 1}`);
  });
  toCheck.forEach((x, i) => {
    const hits = neighborHits[i].filter((h) => namesBusiness(x.c.b.name, h, x.c.b.websiteDomain));
    web[x.c.b.id] = hits.map((h) => ({ title: h.title, url: h.url, date: h.publishedDate?.slice(0, 10) ?? null }));
    for (const h of hits) addHit(idToN.get(x.c.b.id)!, h);
  });
  localQueries.forEach((q, i) => {
    for (const h of localHits[i]) addHit(`local: ${q}`, h);
  });

  const bp = base.p;
  const baseText = bp
    ? JSON.stringify({
        summary: bp.summary,
        offerings: bp.offerings,
        customer_segments: bp.customerSegments,
        channels: bp.channels,
        price_tier: bp.priceTier,
        strengths: bp.strengths,
      })
    : JSON.stringify({ tags: base.tags.map((t) => `${t.facet}:${t.label}`) });
  const user = `<business id="B0" name="${base.b.name}" category="${base.b.primaryCategory ?? "unknown"}" city="${city}">\n${baseText}\n</business>\n\n<neighbors>\n${pool
    .map((x, i) => neighborLine(`N${i + 1}`, x))
    .join("\n")}\n</neighbors>\n\n<web_results checked="${now.toISOString().slice(0, 10)}">\n${wText.join("\n") || "(none)"}\n</web_results>\n\nMap B0's network.`;

  const out = await structured({
    model: MODELS.insights,
    system: MAP_SYSTEM,
    user,
    schema: MapSchema,
    effort: "medium",
    stream: true,
    maxTokens: 16_000,
    budgetUsd: 0.6,
    operation: "network:map",
    ref,
  });

  // Ground everything: only known N-ids and W-ids survive, names replace ids in text.
  const nameOf = (n: string) => pool[Number(n.slice(1)) - 1]?.c.b.name;
  const clean = (t: string) =>
    t
      .replace(/\s*\((?:[NW]\d+|P0|B0)(?:\s*,\s*(?:[NW]\d+|P0|B0))*\)/g, "")
      .replace(/\bN(\d+)\b/g, (m) => nameOf(m) ?? m)
      .replace(/\bB0\b/g, base.b.name);
  const srcOf = (s: string): ComparisonSource | null => {
    const k = s.trim();
    if (refs.has(k)) return refs.get(k)!;
    if (k === "P0") return { label: `${base.b.name} profile` };
    if (nRef.has(k)) return { label: `${nameOf(k)} profile` };
    return null;
  };
  const used = new Set<string>();
  const groups: MapGroup[] = [];
  for (const g of out.groups) {
    const members = g.members
      .filter((m) => nRef.has(m.id.trim()) && !used.has(m.id.trim()))
      .slice(0, 8)
      .map((m) => {
        used.add(m.id.trim());
        return { id: nRef.get(m.id.trim())!, reason: clean(m.reason) };
      });
    if (members.length) groups.push({ key: `g${groups.length + 1}`, label: clean(g.label), relation: g.relation, why: clean(g.why), members });
  }
  const ids = (xs: string[]) => [...new Set(xs.map((x) => nRef.get(x.trim())).filter((x): x is string => Boolean(x)))];
  const happening = out.happening
    .map((h) => ({ text: clean(h.text), businessIds: ids(h.businesses), sources: h.sources.filter((s) => refs.has(s.trim())).map((s) => refs.get(s.trim())!) }))
    .filter((h) => h.sources.length > 0);
  const moves = out.moves
    .map((m) => ({
      title: clean(m.title),
      text: clean(m.text),
      businessIds: ids(m.businesses),
      sources: [...new Set(m.sources)].map(srcOf).filter((s): s is ComparisonSource => Boolean(s)),
    }))
    .filter((m) => m.sources.length > 0 || m.businessIds.length > 0);

  const map: Omit<NetworkMap, "createdAt"> = {
    radiusM,
    summary: clean(out.summary),
    groups,
    happening,
    moves,
    web,
    queries: localQueries,
    checked: toCheck.length,
    credits: toCheck.length + localQueries.length,
  };
  const [row] = await db
    .insert(aiResults)
    .values({ kind: "network", businessId: baseId, result: map as unknown as Record<string, unknown>, model: MODELS.insights })
    .returning({ createdAt: aiResults.createdAt });
  return { ...map, createdAt: row.createdAt.getTime() };
}

/** The page's data: your profile, the cached AI map for this radius (if built) and details for each business on it. */
export async function networkFor(baseId: string, radiusM: number): Promise<Network> {
  const base = await loadBase(baseId);
  const { b, p } = base;
  const baseKeys = new Set(base.tags.map(tagKey));
  const map = await latestMap(baseId, radiusM);

  let nodes: NetNode[] = [];
  let poolSize = 0;
  if (map) {
    const member = new Map<string, { g: MapGroup; reason: string }>();
    for (const g of map.groups) for (const m of g.members) member.set(m.id, { g, reason: m.reason });
    const cands = (await loadCandidates(b, radiusM)).filter((c) => member.has(c.b.id));
    const ids = cands.map((c) => c.b.id);
    const ev = await evidenceByBusiness(ids);
    const pairBy = new Map<string, StoredPair>();
    for (const r of await db
      .select()
      .from(aiResults)
      .where(and(eq(aiResults.kind, "pair"), eq(aiResults.businessId, baseId)))
      .orderBy(desc(aiResults.createdAt))) {
      if (r.otherBusinessId && !pairBy.has(r.otherBusinessId)) pairBy.set(r.otherBusinessId, { ...(r.result as unknown as PairComparison), createdAt: r.createdAt.getTime() });
    }
    const noTBy = await noTavilyFor(ids);
    nodes = cands.map((c) => {
      const m = member.get(c.b.id)!;
      const list = ev.get(c.b.id) ?? [];
      return {
        id: c.b.id,
        name: c.b.name,
        category: c.b.primaryCategory,
        distanceM: Math.round(c.distanceM),
        isChain: c.b.isChain,
        groupKey: m.g.key,
        relation: m.g.relation,
        reason: m.reason,
        profile: c.p ? liteFromRow(c.p) : null,
        sharedTags: [...new Set(c.tags.map(tagKey))].filter((k) => baseKeys.has(k)),
        fresh: map.web[c.b.id] ?? [],
        evidence: list.slice(0, 4).map(link),
        evidenceCount: list.length,
        comparison: pairBy.get(c.b.id) ?? null,
        noTavily: noTBy.get(c.b.id) ?? null,
      };
    });
  } else {
    poolSize = (await candidatePool(base, radiusM)).length;
  }

  const sharedCount = new Map<string, number>();
  for (const n of nodes) for (const k of n.sharedTags) sharedCount.set(k, (sharedCount.get(k) ?? 0) + 1);
  const seen = new Set<string>();
  const tags: NetTag[] = base.tags
    .filter((t) => !seen.has(tagKey(t)) && seen.add(tagKey(t)))
    .map((t) => ({ key: tagKey(t), facet: t.facet, label: t.label, sharedBy: sharedCount.get(tagKey(t)) ?? 0 }))
    .sort((x, y) => y.sharedBy - x.sharedBy)
    .slice(0, 24);

  const baseEv = (await evidenceByBusiness([baseId])).get(baseId) ?? [];
  return {
    radiusM,
    base: {
      id: b.id,
      name: b.name,
      category: b.primaryCategory,
      profile: p ? liteFromRow(p) : null,
      ownerProvided: Boolean(p?.ownerEdited) || b.coordsSource === "user",
      evidence: baseEv.slice(0, 4).map(link),
      evidenceCount: baseEv.length,
      noTavily: (await noTavilyFor([baseId])).get(baseId) ?? null,
    },
    tags,
    map,
    nodes,
    poolSize,
  };
}

async function noTavilyFor(ids: string[]): Promise<Map<string, StoredNoTavily>> {
  const out = new Map<string, StoredNoTavily>();
  if (!ids.length) return out;
  for (const r of await db
    .select()
    .from(aiResults)
    .where(and(eq(aiResults.kind, "no_tavily"), inArray(aiResults.businessId, ids)))
    .orderBy(desc(aiResults.createdAt))) {
    if (!out.has(r.businessId)) out.set(r.businessId, { profile: r.result as unknown as ProfileLite, createdAt: r.createdAt.getTime() });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Pairwise comparison (Claude Sonnet, cached)

const Point = z.object({
  text: z.string().describe("One or two sentences, using business names."),
  sources: z.array(z.string()).describe('E-ids of the web evidence, or "P0"/"P1" when the point comes from B0\'s or B1\'s profile.'),
});

const PairSchema = z.object({
  headline: z.string().describe("One sentence for B0's owner: how B1 relates to them and the most useful takeaway."),
  relationship: z.enum(["competitor", "partner", "supplier", "customer", "peer", "unrelated"]),
  similarities: z.array(Point).describe("2–5 things B0 and B1 genuinely have in common: customers, offerings, positioning, price, location."),
  differences: z.array(Point).describe("2–5 meaningful differences."),
  their_moves: z.array(Point).describe("Up to 4 things B1 has been doing lately (launches, news, hiring, expansion, events). Empty if the evidence shows nothing recent."),
  opportunities: z
    .array(Point.extend({ title: z.string().describe("Under 70 characters.") }))
    .describe("2–4 concrete things B0 could do about B1 this quarter: differentiate, compete, partner, refer, sell to them, buy from them."),
});

const PAIR_SYSTEM = `You compare two local businesses for the owner of the first one (B0), to show how the second (B1) relates to them and what to do about it.

Rules:
- Use only the profiles, scores and evidence given. Every point must cite its sources: E-ids for web evidence, P0 or P1 for a fact taken from B0's or B1's profile. If you can't source a point, leave it out.
- Write business names in the text, never B-ids, E-ids or P-ids.
- Be specific and practical: name the offering, the customer group, the price point. No generic advice.
- Revenue marked "est." is an estimate; never present it as fact.`;

function promptBiz(ref: string, b: Biz, p: Prof | null, tags: BusinessTag[], distanceM: number | null) {
  const profile = p
    ? JSON.stringify({
        summary: p.summary,
        offerings: p.offerings,
        customer_segments: p.customerSegments,
        price_tier: p.priceTier,
        channels: p.channels,
        attributes: p.attributes,
        strengths: p.strengths,
        complaints: p.complaints,
        signals: p.signals,
        employees: emp(p.employeeMin, p.employeeMax),
        ownership: p.ownership,
        revenue: p.revenue.band ? `${p.revenue.band} ${p.revenue.kind === "reported" ? "reported" : "est."}` : "unknown",
      })
    : JSON.stringify({ tags: tags.map((t) => `${t.facet}:${t.label}`) });
  return `<business id="${ref}" name="${b.name}" category="${b.primaryCategory ?? "unknown"}"${distanceM != null ? ` distance_m="${Math.round(distanceM)}"` : ""}${b.isChain ? ` chain="true"` : ""}>\n${profile}\n</business>`;
}

function fixNames(text: string, names: Record<string, string>): string {
  return text
    .replace(/\s*\((?:B|P)[01]\)/g, "")
    .replace(/\b(?:B|P)([01])\b/g, (_, n: string) => names[n] ?? _)
    .replace(/\s*\(E\d+(?:,\s*E\d+)*\)/g, "");
}

/** Compares a business with one other, citing evidence. Cached: a stored result is returned unless `force`. */
export async function comparePair(baseId: string, otherId: string, force = false): Promise<StoredPair> {
  if (!force) {
    const hit = await latest("pair", baseId, otherId);
    if (hit) return { ...(hit.result as unknown as PairComparison), createdAt: hit.createdAt.getTime() };
  }
  const load = async (id: string) => {
    const [b] = await db.select().from(businesses).where(eq(businesses.id, id));
    if (!b) throw new HttpError(404, "Business not found");
    const [p] = await db.select().from(profiles).where(eq(profiles.businessId, id));
    const tags = (await tagsFor(db, [id])).get(id) ?? [];
    return { b, p: p ?? null, tags };
  };
  const [A, B] = await Promise.all([load(baseId), load(otherId)]);
  const distanceM = haversineM(A.b, B.b);
  const fa = features(A.b, A.p, A.tags, 0);
  const fb = features(B.b, B.p, B.tags, distanceM);
  const radius = Math.max(1_609, distanceM * 1.2);
  const scores = { competitor: competitorScore(fa, fb, radius), complement: complementScore(fa, fb, radius) };

  const ev = await evidenceByBusiness([baseId, otherId]);
  const refs = new Map<string, ComparisonSource>();
  const evText: string[] = [];
  for (const [who, id] of [["B0", baseId], ["B1", otherId]] as const) {
    for (const e of (ev.get(id) ?? []).slice(0, 8)) {
      const ref = `E${refs.size + 1}`;
      refs.set(ref, { label: e.title || new URL(e.url).hostname, url: e.url, evidenceId: e.id });
      evText.push(
        `<evidence id="${ref}" about="${who}" kind="${e.kind}"${e.publishedDate ? ` date="${e.publishedDate}"` : ""} url="${e.url}">\n${e.title ? `${e.title}\n` : ""}${e.content.slice(0, 1_200)}\n</evidence>`,
      );
    }
  }
  refs.set("P0", { label: `${A.b.name} profile` });
  refs.set("P1", { label: `${B.b.name} profile` });

  const shared = A.tags.filter((t) => B.tags.some((u) => u.facet === t.facet && u.slug === t.slug) && t.facet !== "industry");
  const user = `${promptBiz("B0", A.b, A.p, A.tags, null)}\n${promptBiz("B1", B.b, B.p, B.tags, distanceM)}\n\n<computed>\n${JSON.stringify({ shared_tags: shared.map((t) => `${t.facet}:${t.label}`), competitor_score: scores.competitor, partner_score: scores.complement })}\n</computed>\n\n<evidence_list>\n${evText.join("\n") || "(no web evidence)"}\n</evidence_list>\n\nCompare B1 with B0 for B0's owner.`;

  const out = await structured({
    model: MODELS.tagging,
    system: PAIR_SYSTEM,
    user,
    schema: PairSchema,
    effort: "medium",
    maxTokens: 6_000,
    budgetUsd: 0.1,
    operation: "network:pair",
    ref: `pair:${baseId}:${otherId}`,
  });

  const names = { "0": A.b.name, "1": B.b.name };
  const ground = <T extends { text: string; sources: string[] }>(pts: T[]) =>
    pts
      .map((x) => ({ ...x, text: fixNames(x.text, names), sources: [...new Set(x.sources.map((s) => s.trim()))].map((s) => refs.get(s)).filter((s): s is ComparisonSource => Boolean(s)) }))
      .filter((x) => x.sources.length > 0);
  const result: PairComparison = {
    headline: fixNames(out.headline, names),
    relationship: out.relationship,
    similarities: ground(out.similarities) as ComparisonPoint[],
    differences: ground(out.differences) as ComparisonPoint[],
    theirMoves: ground(out.their_moves) as ComparisonPoint[],
    opportunities: ground(out.opportunities).map((o) => ({ ...o, title: fixNames(o.title, names) })),
  };
  const [row] = await db
    .insert(aiResults)
    .values({ kind: "pair", businessId: baseId, otherBusinessId: otherId, result: result as unknown as Record<string, unknown>, model: MODELS.tagging })
    .returning({ createdAt: aiResults.createdAt });
  return { ...result, createdAt: row.createdAt.getTime() };
}

// ---------------------------------------------------------------------------------------------------
// The profile without Tavily (Claude Sonnet on the map listing alone, cached)

/** What Claude writes about a business from its map listing only: same prompt as enrichment, no evidence. */
export async function profileWithoutTavily(businessId: string, force = false): Promise<StoredNoTavily> {
  if (!force) {
    const hit = await latest("no_tavily", businessId, null);
    if (hit) return { profile: hit.result as unknown as ProfileLite, createdAt: hit.createdAt.getTime() };
  }
  const [b] = await db.select().from(businesses).where(eq(businesses.id, businessId));
  if (!b) throw new HttpError(404, "Business not found");
  const out = await structured({
    model: MODELS.tagging,
    system: PROFILE_SYSTEM,
    user: buildPrompt(b, [], await vocabulary()),
    schema: ProfileSchema,
    effort: "medium",
    maxTokens: 8_000,
    budgetUsd: 0.1,
    operation: "network:no_tavily",
    ref: `no_tavily:${businessId}`,
  });
  const profile = liteFromOutput(out);
  const [row] = await db
    .insert(aiResults)
    .values({ kind: "no_tavily", businessId, result: profile as unknown as Record<string, unknown>, model: MODELS.tagging })
    .returning({ createdAt: aiResults.createdAt });
  return { profile, createdAt: row.createdAt.getTime() };
}
