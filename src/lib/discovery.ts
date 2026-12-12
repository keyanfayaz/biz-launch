import { and, between, eq, inArray, lt, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { areas, businesses, businessSources, type IngestStamp, type SourceName } from "@/db/schema";
import { bboxAround, haversineM, type LatLng } from "./geo";
import { googleEnabled } from "./config";
import { ingestCandidates, linkGooglePlaces, type GoogleLinkStats, type IngestStats } from "./resolve/entity-resolution";
import { dedupeArea } from "./resolve/merge";
import { gpTextSearch } from "./sources/google-places";
import { discoverOnWeb, identifyGoogleOnly } from "./sources/tavily-discovery";
import { nameSimilarity } from "./resolve/normalize";
import { overturePlaces } from "./sources/overture";
import { osmPlaces } from "./sources/osm";
import type { PlaceCandidate } from "./sources/types";

export async function createArea(label: string, center: LatLng, radiusM: number): Promise<string> {
  // Reuse an area with (almost) the same center and radius.
  const near = await db.select().from(areas);
  const same = near.find((a) => haversineM(a, center) < 100 && Math.abs(a.radiusM - radiusM) < 50);
  if (same) return same.id;
  const [row] = await db
    .insert(areas)
    .values({ label, lat: center.lat, lng: center.lng, radiusM })
    .returning({ id: areas.id });
  return row.id;
}

/** "1100 S Lamar Blvd, Austin, TX 78704, USA" → "Austin, TX" (for web searches). */
export function cityFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length && /^(usa|us|united states)$/i.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2) return null;
  const region = parts[parts.length - 1].replace(/\s*\d{5}(-\d{4})?$/, "").trim();
  const city = parts[parts.length - 2];
  if (!city || /\d/.test(city)) return null;
  return region ? `${city}, ${region}` : city;
}

/** The city to use in web searches for a stored business. */
export function cityOf(b: { city: string | null; region: string | null; address: string | null }): string | null {
  // Overture stores ISO regions ("US-TX"); searches read better with "TX".
  if (b.city) return b.region ? `${b.city}, ${b.region.replace(/^[A-Z]{2}-/, "")}` : b.city;
  return cityFromAddress(b.address);
}

/** Extra discovery sources (Google Places, Tavily web) register here so this module stays source-agnostic. */
export type ExtraSource = {
  name: SourceName;
  enabled: () => boolean;
  fetch: (center: LatLng, radiusM: number, ref: string) => Promise<PlaceCandidate[]>;
};
const extraSources: ExtraSource[] = [];
export function registerDiscoverySource(s: ExtraSource) {
  if (!extraSources.some((x) => x.name === s.name)) extraSources.push(s);
}

export type DiscoverResult = {
  areaId: string;
  perSource: Partial<Record<SourceName, { found: number; stats?: IngestStats; error?: string }>>;
  markedPossiblyClosed: number;
  overtureRelease?: string;
  google?: GoogleLinkStats & { error?: string };
  deduped?: { merged: number; examples: string[] };
  web?: { queries: string[]; extracted: number; located: number; added: string[]; googleOnlyIdentified?: number; error?: string };
};

/** Pulls every source for an area, merges the results, and flags businesses no source lists any more. */
export async function discoverArea(
  areaId: string,
  opts: {
    sources?: SourceName[];
    /** Google text queries, e.g. ["coffee shop"]: 1 call per page. */
    googleQueries?: string[];
    /** Tavily web discovery (2 credits + one Sonnet call per category) for businesses the map data misses. */
    web?: { city: string; categories: string[] };
  } = {},
): Promise<DiscoverResult> {
  const [area] = await db.select().from(areas).where(eq(areas.id, areaId));
  if (!area) throw new Error(`Area ${areaId} not found`);
  const center = { lat: area.lat, lng: area.lng };
  const bbox = bboxAround(center, area.radiusM);
  const started = new Date();
  const want = (s: SourceName) => !opts.sources || opts.sources.includes(s);
  const inCircle = (p: PlaceCandidate) => haversineM(center, p) <= area.radiusM;

  const result: DiscoverResult = { areaId, perSource: {}, markedPossiblyClosed: 0 };
  const stamp: IngestStamp = { ...area.lastIngest };

  const run = async (name: SourceName, fetcher: () => Promise<PlaceCandidate[]>) => {
    try {
      const found = (await fetcher()).filter(inCircle);
      const stats = await ingestCandidates(found, bbox);
      result.perSource[name] = { found: found.length, stats };
      stamp[name] = Date.now();
    } catch (err) {
      result.perSource[name] = { found: 0, error: err instanceof Error ? err.message : String(err) };
    }
  };

  if (want("overture"))
    await run("overture", async () => {
      const r = await overturePlaces(bbox);
      result.overtureRelease = r.release;
      return r.places;
    });
  if (want("osm")) await run("osm", () => osmPlaces(center, area.radiusM));
  for (const s of extraSources) {
    if (want(s.name) && s.enabled()) await run(s.name, () => s.fetch(center, area.radiusM, areaId));
  }

  // Google: link place IDs to what the open data found (and count what it missed). Nothing else is stored.
  const googleSeen = new Map<string, { placeId: string; name: string; lat: number; lng: number; category: string | null }>();
  if (want("google") && googleEnabled() && opts.googleQueries?.length) {
    try {
      const seen = googleSeen;
      for (const q of opts.googleQueries.slice(0, 3)) {
        const pages = area.radiusM > 2_000 ? 2 : 1;
        for (const p of await gpTextSearch(q, { near: center, radiusM: area.radiusM, pages, ref: areaId })) {
          if (p.businessStatus === "CLOSED_PERMANENTLY" || haversineM(center, p) > area.radiusM) continue;
          seen.set(p.placeId, { ...p, category: p.primaryType });
        }
      }
      result.google = await linkGooglePlaces([...seen.values()], bbox);
      stamp.google = Date.now();
    } catch (err) {
      result.google = { found: 0, linked: 0, googleOnly: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Tavily web discovery: recent "best/new <category> in <city>" pages, located by address (OSM) or Google.
  if (want("tavily_web") && opts.web?.city && opts.web.categories.length) {
    try {
      const nearby = await db
        .select({ name: businesses.name })
        .from(businesses)
        .where(and(between(businesses.lat, bbox.minLat, bbox.maxLat), between(businesses.lng, bbox.minLng, bbox.maxLng)));
      const known = (n: string) => nearby.some((b) => nameSimilarity(n, b.name) >= 0.88);
      const web: NonNullable<DiscoverResult["web"]> = { queries: [], extracted: 0, located: 0, added: [] };
      for (const category of opts.web.categories.slice(0, 2)) {
        const r = await discoverOnWeb(center, area.radiusM, opts.web.city, category, { ref: areaId, known, maxNew: 8 });
        web.queries.push(...r.queries);
        web.extracted += r.extracted;
        web.located += r.located;
        if (!r.candidates.length) continue;
        const stats = await ingestCandidates(r.candidates, bbox);
        const prev = result.perSource.tavily_web;
        result.perSource.tavily_web = {
          found: (prev?.found ?? 0) + r.candidates.length,
          stats: prev?.stats
            ? {
                candidates: prev.stats.candidates + stats.candidates,
                inserted: prev.stats.inserted + stats.inserted,
                merged: prev.stats.merged + stats.merged,
                updated: prev.stats.updated + stats.updated,
              }
            : stats,
        };
        web.added.push(...r.candidates.map((c) => c.name));
        const located = r.candidates.flatMap((c) => {
          const placeId = r.googlePlaceIds.get(c.sourceId);
          return placeId ? [{ placeId, name: c.name, lat: c.lat, lng: c.lng, category: c.category }] : [];
        });
        if (located.length) await linkGooglePlaces(located, bbox);
      }
      // Places only Google knows (they're in its results but no open dataset has them).
      const googleOnly = (result.google?.googleOnly ?? []).flatMap((id) => {
        const p = googleSeen.get(id);
        return p && !known(p.name) ? [p] : [];
      });
      if (googleOnly.length) {
        const g = await identifyGoogleOnly(googleOnly, opts.web.city, { ref: areaId, max: 5 });
        web.googleOnlyIdentified = g.candidates.length;
        if (g.candidates.length) {
          await ingestCandidates(g.candidates, bbox);
          web.added.push(...g.candidates.map((c) => c.name));
          await linkGooglePlaces(
            g.candidates.map((c) => ({ placeId: g.googlePlaceIds.get(c.sourceId)!, name: c.name, lat: c.lat, lng: c.lng, category: c.category })),
            bbox,
          );
        }
      }
      result.web = web;
      stamp.tavily_web = Date.now();
    } catch (err) {
      result.web = { queries: [], extracted: 0, located: 0, added: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Fold together records that different sources (or earlier runs) stored separately.
  result.deduped = await dedupeArea(bboxAround(center, area.radiusM + 300));

  await db.update(areas).set({ lastIngest: stamp }).where(eq(areas.id, areaId));

  // Only when both open sources were re-read can absence mean anything.
  const openOk = !result.perSource.overture?.error && !result.perSource.osm?.error && want("overture") && want("osm");
  if (openOk) result.markedPossiblyClosed = await flagMissing(center, area.radiusM, started);
  return result;
}

async function flagMissing(center: LatLng, radiusM: number, since: Date): Promise<number> {
  const bb = bboxAround(center, radiusM);
  const stale = await db
    .select({ id: businesses.id, lat: businesses.lat, lng: businesses.lng })
    .from(businesses)
    .where(
      and(
        between(businesses.lat, bb.minLat, bb.maxLat),
        between(businesses.lng, bb.minLng, bb.maxLng),
        eq(businesses.status, "active"),
        eq(businesses.isMine, false),
        lt(businesses.lastSeenAt, since),
      ),
    );
  const ids = stale.filter((b) => haversineM(center, b) <= radiusM).map((b) => b.id);
  if (!ids.length) return 0;
  // Only flag businesses that came from the open datasets (not ones you added or the web found).
  const fromOpen = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ businessId: businessSources.businessId })
      .from(businessSources)
      .where(
        and(
          inArray(businessSources.businessId, ids.slice(i, i + 500)),
          inArray(businessSources.source, ["overture", "osm"]),
        ),
      );
    for (const r of rows) fromOpen.add(r.businessId);
  }
  const userAdded = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ businessId: businessSources.businessId })
      .from(businessSources)
      .where(
        and(
          inArray(businessSources.businessId, ids.slice(i, i + 500)),
          ne(businessSources.source, "overture"),
          ne(businessSources.source, "osm"),
        ),
      );
    for (const r of rows) userAdded.add(r.businessId);
  }
  const flag = [...fromOpen].filter((id) => !userAdded.has(id));
  for (let i = 0; i < flag.length; i += 500) {
    await db
      .update(businesses)
      .set({ status: "possibly_closed" })
      .where(inArray(businesses.id, flag.slice(i, i + 500)));
  }
  return flag.length;
}
