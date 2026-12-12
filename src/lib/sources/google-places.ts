/**
 * Google Places API (New). Terms (Dec 2026): only place IDs may be stored indefinitely; latitude/longitude
 * may be cached for up to 30 days; every other field is fetched live and never written to the database.
 * Google content may only be displayed on a Google map, or without a map with Google attribution.
 */
import { config, googleEnabled } from "@/lib/config";
import type { LatLng } from "@/lib/geo";
import { assertBudget, logUsage } from "@/lib/usage";

const BASE = "https://places.googleapis.com/v1";
export const GOOGLE_COORDS_TTL_MS = 30 * 24 * 3600 * 1000;

/** What a search returns. Live only: never persist anything here except `placeId` (and lat/lng ≤30 days). */
export type GPlace = {
  placeId: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  primaryType: string | null;
  types: string[];
  businessStatus: string | null;
};

export type GPlaceLive = GPlace & {
  rating: number | null;
  userRatingCount: number | null;
  googleMapsUri: string | null;
  websiteUri: string | null;
  priceLevel: string | null;
};

type RawPlace = {
  id: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude: number; longitude: number };
  primaryType?: string;
  types?: string[];
  businessStatus?: string;
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
  websiteUri?: string;
  priceLevel?: string;
};

// Pro SKU fields (no Enterprise fields), so searches stay inside the 5k/month free allowance.
const SEARCH_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.primaryType",
  "places.types",
  "places.businessStatus",
  "nextPageToken",
].join(",");

function key(): string {
  const k = config().GOOGLE_PLACES_API_KEY;
  if (!k) throw new Error("GOOGLE_PLACES_API_KEY is not set");
  return k;
}

async function call<T>(
  method: "GET" | "POST",
  path: string,
  mask: string,
  sku: string,
  body?: unknown,
  ref?: string,
): Promise<T> {
  await assertBudget("google", 1);
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key(),
      "X-Goog-FieldMask": mask,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  await logUsage({ provider: "google", operation: sku, calls: 1, ref });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: { message?: string; status?: string } };
      msg = `${j.error?.status ?? res.status}: ${j.error?.message ?? ""}`;
    } catch {}
    throw new Error(`Google Places ${path}: ${msg}`);
  }
  return (await res.json()) as T;
}

function toPlace(p: RawPlace): GPlace | null {
  if (!p.id || !p.location) return null;
  return {
    placeId: p.id,
    name: p.displayName?.text ?? "",
    address: p.formattedAddress ?? null,
    lat: p.location.latitude,
    lng: p.location.longitude,
    primaryType: p.primaryType ?? null,
    types: p.types ?? [],
    businessStatus: p.businessStatus ?? null,
  };
}

/** Text Search (Pro SKU, ≤20 results a page). */
export async function gpTextSearch(
  textQuery: string,
  o: { near?: LatLng; radiusM?: number; pages?: number; ref?: string } = {},
): Promise<GPlace[]> {
  const out: GPlace[] = [];
  let pageToken: string | undefined;
  const pages = Math.min(o.pages ?? 1, 3);
  for (let i = 0; i < pages; i++) {
    const body: Record<string, unknown> = { textQuery, pageSize: 20 };
    if (o.near)
      body.locationBias = {
        circle: {
          center: { latitude: o.near.lat, longitude: o.near.lng },
          radius: Math.min(o.radiusM ?? 5_000, 50_000),
        },
      };
    if (pageToken) body.pageToken = pageToken;
    const j = await call<{ places?: RawPlace[]; nextPageToken?: string }>(
      "POST",
      "/places:searchText",
      SEARCH_MASK,
      "text_search_pro",
      body,
      o.ref,
    );
    for (const p of j.places ?? []) {
      const x = toPlace(p);
      if (x) out.push(x);
    }
    pageToken = j.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/** Place Details with Pro fields (name, address, location, types, status). */
export async function gpDetails(placeId: string, ref?: string): Promise<GPlace | null> {
  const mask = "id,displayName,formattedAddress,location,primaryType,types,businessStatus";
  const p = await call<RawPlace>("GET", `/places/${encodeURIComponent(placeId)}`, mask, "details_pro", undefined, ref);
  return toPlace(p);
}

/** Place Details for a business page: ratings and links are Enterprise SKU, so fetched live per view. */
export async function gpLive(placeId: string, ref?: string): Promise<GPlaceLive | null> {
  const mask =
    "id,displayName,formattedAddress,location,primaryType,types,businessStatus,rating,userRatingCount,googleMapsUri,websiteUri,priceLevel";
  const p = await call<RawPlace>("GET", `/places/${encodeURIComponent(placeId)}`, mask, "details_enterprise", undefined, ref);
  const base = toPlace(p);
  if (!base) return null;
  return {
    ...base,
    rating: p.rating ?? null,
    userRatingCount: p.userRatingCount ?? null,
    googleMapsUri: p.googleMapsUri ?? null,
    websiteUri: p.websiteUri ?? null,
    priceLevel: p.priceLevel ?? null,
  };
}

/** Location only (Essentials SKU): used to refresh cached coordinates before they expire. */
export async function gpLocation(placeId: string): Promise<LatLng | null> {
  const p = await call<RawPlace>("GET", `/places/${encodeURIComponent(placeId)}`, "id,location", "details_essentials");
  return p.location ? { lat: p.location.latitude, lng: p.location.longitude } : null;
}

export { googleEnabled };
