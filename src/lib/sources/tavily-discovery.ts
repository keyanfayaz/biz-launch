/**
 * Web discovery: finds businesses the map datasets miss (new openings, service businesses without a
 * storefront listing) by searching the web for the last few years, then locates each one.
 * Names, addresses and websites come from the web pages; coordinates come from OpenStreetMap's
 * geocoder when the address is known, otherwise from Google (cached at most 30 days, per its terms).
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { businesses } from "@/db/schema";
import { config, googleEnabled } from "@/lib/config";
import { haversineM, type LatLng } from "@/lib/geo";
import { MODELS, structured } from "@/lib/llm/claude";
import { nameSimilarity } from "@/lib/resolve/normalize";
import { tvSearch } from "@/lib/tavily";
import { humanize, naicsFor } from "@/lib/taxonomy/categories";
import { GOOGLE_COORDS_TTL_MS, gpTextSearch } from "./google-places";
import type { PlaceCandidate } from "./types";

const Found = z.object({
  businesses: z.array(
    z.object({
      name: z.string().describe("The business's own name, without taglines."),
      address: z.string().nullable().describe("Street address if the source gives one, else null."),
      neighborhood: z.string().nullable(),
      website: z.string().nullable().describe("The business's own website if given (not a review or listing site)."),
      closed: z.boolean().describe("True if the source says it closed or moved away."),
      is_chain: z.boolean().describe("True for national/regional chains or franchises."),
      source_url: z.string(),
    }),
  ),
});

const SYSTEM = `You extract local businesses from web search results for a local-business database.
Return only businesses of the requested kind that are physically located in the requested city/area. Use names and addresses exactly as written in the results; never invent an address or website. Skip directories, articles' authors, events and businesses in other cities. One entry per business.`;

export type WebDiscoveryResult = {
  queries: string[];
  extracted: number;
  located: number;
  candidates: PlaceCandidate[];
  googlePlaceIds: Map<string, string>;
};

async function nominatim(q: string): Promise<LatLng | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`;
  try {
    const res = await fetch(url, { headers: { "User-Agent": config().HTTP_USER_AGENT }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as Array<{ lat: string; lon: string }>;
    return j[0] ? { lat: Number(j[0].lat), lng: Number(j[0].lon) } : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function discoverOnWeb(
  center: LatLng,
  radiusM: number,
  city: string,
  category: string,
  opts: { ref?: string; maxNew?: number; known?: (name: string) => boolean } = {},
): Promise<WebDiscoveryResult> {
  const label = humanize(category).toLowerCase();
  const year = new Date().getFullYear();
  const queries = [`best ${label} in ${city}`, `new ${label} opened ${city} ${year - 1} OR ${year}`];
  const hits = (
    await Promise.all(
      queries.map((q) => tvSearch(q, { depth: "basic", maxResults: 8, ref: opts.ref, operation: "search:web-discovery" })),
    )
  ).flat();
  if (!hits.length) return { queries, extracted: 0, located: 0, candidates: [], googlePlaceIds: new Map() };

  const results = hits.map((h, i) => `<result n="${i + 1}" url="${h.url}"${h.publishedDate ? ` date="${h.publishedDate}"` : ""}>\n${h.title}\n${h.content.slice(0, 1_200)}\n</result>`).join("\n");
  const out = await structured({
    model: MODELS.tagging,
    system: SYSTEM,
    user: `Kind of business: ${label}\nCity/area: ${city}\n\n${results}`,
    schema: Found,
    effort: "low",
    maxTokens: 6_000,
    budgetUsd: 0.05,
    operation: "web-discovery:extract",
    ref: opts.ref,
  });

  const seen = new Set<string>();
  const fresh = out.businesses.filter((b) => {
    const k = b.name.toLowerCase().trim();
    if (b.closed || b.is_chain || seen.has(k) || opts.known?.(b.name)) return false;
    seen.add(k);
    return true;
  });

  const candidates: PlaceCandidate[] = [];
  const googlePlaceIds = new Map<string, string>();
  for (const b of fresh.slice(0, opts.maxNew ?? 10)) {
    let loc: LatLng | null = null;
    let coordsFrom: "osm" | "google" = "osm";
    let placeId: string | null = null;
    if (b.address) {
      loc = await nominatim(`${b.address}, ${city}`);
      await sleep(1_100); // Nominatim usage policy: at most 1 request per second
    }
    if (!loc && googleEnabled()) {
      const g = (await gpTextSearch(`${b.name}, ${city}`, { near: center, radiusM: Math.max(radiusM, 5_000), ref: opts.ref }))[0];
      // Google knows this place under a stored record already (often a different name: "Carpenter
      // Coffee Bar" is "Hot L Coffee"), so it isn't new.
      if (g && (await db.select({ id: businesses.id }).from(businesses).where(eq(businesses.googlePlaceId, g.placeId))).length)
        continue;
      if (g && nameSimilarity(g.name, b.name) >= 0.75) {
        loc = { lat: g.lat, lng: g.lng };
        coordsFrom = "google";
        placeId = g.placeId;
      }
    }
    if (!loc || haversineM(center, loc) > radiusM) continue;
    const sourceId = createHash("sha1").update(`${b.name.toLowerCase()}|${b.source_url}`).digest("hex").slice(0, 16);
    candidates.push({
      source: "tavily_web",
      sourceId,
      name: b.name,
      lat: loc.lat,
      lng: loc.lng,
      address: b.address,
      website: b.website,
      category,
      categories: [category],
      naics: naicsFor(category),
      isChain: false,
      status: "active",
      coordsFrom,
      expiresAt: coordsFrom === "google" ? new Date(Date.now() + GOOGLE_COORDS_TTL_MS) : null,
      raw: { sourceUrl: b.source_url, neighborhood: b.neighborhood },
    });
    if (placeId) googlePlaceIds.set(sourceId, placeId);
  }
  return { queries, extracted: out.businesses.length, located: candidates.length, candidates, googlePlaceIds };
}

const Identified = z.object({
  places: z.array(
    z.object({
      ref: z.string().describe("The P-number of the place."),
      found: z.boolean().describe("True only if a result is clearly about this exact business at this location."),
      name: z.string().nullable().describe("The business's name as the web results write it."),
      address: z.string().nullable(),
      website: z.string().nullable().describe("Its own website, if a result gives it (not a listing or review site)."),
      source_url: z.string().nullable(),
    }),
  ),
});

const IDENTIFY_SYSTEM = `You match map places to web search results for a local-business database.
For each place you get a name hint, a kind and nearby results. Report found=true only when a result is clearly about that same business (same name, same city). Copy the name, address and website exactly as the results give them; use null for anything they don't state.`;

/**
 * Businesses only Google knows: Google's terms let us keep the place ID (and coordinates for 30 days),
 * so the stored name, address and website come from the web (one basic Tavily search each).
 */
export async function identifyGoogleOnly(
  places: Array<{ placeId: string; name: string; lat: number; lng: number; category: string | null }>,
  city: string,
  opts: { ref?: string; max?: number } = {},
): Promise<{ searched: number; candidates: PlaceCandidate[]; googlePlaceIds: Map<string, string> }> {
  const todo = places.slice(0, opts.max ?? 5);
  const googlePlaceIds = new Map<string, string>();
  if (!todo.length) return { searched: 0, candidates: [], googlePlaceIds };
  const results = await Promise.all(
    todo.map((p) => tvSearch(`"${p.name}" ${city}`, { depth: "basic", maxResults: 4, ref: opts.ref, operation: "search:google-only" })),
  );
  const user = todo
    .map((p, i) => {
      const hits = results[i]
        .map((h) => `<result url="${h.url}">\n${h.title}\n${h.content.slice(0, 600)}\n</result>`)
        .join("\n");
      return `<place id="P${i + 1}" name_hint="${p.name}" kind="${p.category ? humanize(p.category) : "business"}" city="${city}">\n${hits || "(no results)"}\n</place>`;
    })
    .join("\n\n");
  const out = await structured({
    model: MODELS.tagging,
    system: IDENTIFY_SYSTEM,
    user,
    schema: Identified,
    effort: "low",
    maxTokens: 4_000,
    budgetUsd: 0.03,
    operation: "google-only:identify",
    ref: opts.ref,
  });
  const candidates: PlaceCandidate[] = [];
  for (const r of out.places) {
    const p = todo[Number(r.ref.replace(/\D/g, "")) - 1];
    if (!p || !r.found || !r.name || nameSimilarity(r.name, p.name) < 0.75) continue;
    const category = p.category ?? null;
    const sourceId = `g:${p.placeId}`;
    candidates.push({
      source: "tavily_web",
      sourceId,
      name: r.name,
      lat: p.lat,
      lng: p.lng,
      address: r.address,
      website: r.website,
      category,
      categories: category ? [category] : [],
      naics: naicsFor(category),
      isChain: false,
      status: "active",
      coordsFrom: "google",
      expiresAt: new Date(Date.now() + GOOGLE_COORDS_TTL_MS),
      raw: { sourceUrl: r.source_url },
    });
    googlePlaceIds.set(sourceId, p.placeId);
  }
  return { searched: todo.length, candidates, googlePlaceIds };
}
