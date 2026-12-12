import { and, desc, eq, like, lte } from "drizzle-orm";
import { db } from "@/db/client";
import { businessSources, businesses, fieldProvenance, profiles } from "@/db/schema";
import { config, googleEnabled } from "./config";
import { cityFromAddress, cityOf, createArea, discoverArea, type DiscoverResult } from "./discovery";
import type { LatLng } from "./geo";
import { enqueue } from "./jobs";
import { domainOf, normalizeName } from "./resolve/normalize";
import { matchExisting } from "./resolve/entity-resolution";
import { GOOGLE_COORDS_TTL_MS, gpDetails, gpLocation, gpTextSearch, type GPlace } from "./sources/google-places";
import { humanize, isBusinessCategory, naicsFor } from "./taxonomy/categories";

export type PlaceOption = {
  /** "google" results are live and not stored; "db" results are businesses already in the database. */
  kind: "google" | "db";
  placeId?: string;
  businessId?: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  category: string | null;
};

/** Search box on /my-business: Google Text Search when configured, otherwise businesses already stored. */
export async function findPlaces(query: string, near?: LatLng): Promise<PlaceOption[]> {
  const q = query.trim();
  if (!q) return [];
  if (googleEnabled()) {
    const res = await gpTextSearch(q, { near, radiusM: 50_000, ref: "my-business:search" });
    return res.map((p: GPlace) => ({
      kind: "google",
      placeId: p.placeId,
      name: p.name,
      address: p.address,
      lat: p.lat,
      lng: p.lng,
      category: p.primaryType,
    }));
  }
  const rows = await db
    .select()
    .from(businesses)
    .where(like(businesses.nameNorm, `%${normalizeName(q).replace(/[%_]/g, "")}%`))
    .limit(20);
  return rows.map((b) => ({
    kind: "db",
    businessId: b.id,
    name: b.name,
    address: [b.address, b.city, b.region].filter(Boolean).join(", ") || null,
    lat: b.lat,
    lng: b.lng,
    category: b.primaryCategory,
  }));
}

export type SetupInput = {
  placeId?: string;
  businessId?: string;
  /** Confirmed by the owner in the form (used only if no stored record matches). */
  name: string;
  address?: string | null;
  website?: string | null;
  category?: string | null;
  radiusM: number;
};

export type SetupResult = { businessId: string; areaId: string; matched: boolean; discovery: DiscoverResult };

/** Free OSM geocoding for an owner-confirmed address, so stored coordinates don't depend on Google. */
async function geocode(address: string): Promise<LatLng | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(address)}`;
  try {
    const res = await fetch(url, { headers: { "User-Agent": config().HTTP_USER_AGENT }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as Array<{ lat: string; lon: string }>;
    return j[0] ? { lat: Number(j[0].lat), lng: Number(j[0].lon) } : null;
  } catch {
    return null;
  }
}

/**
 * Sets up "my business": locates it, discovers the area around it, matches it to the stored record
 * (or creates one from what the owner confirmed), marks it as mine and queues its deep profile.
 */
export async function setupBusiness(input: SetupInput): Promise<SetupResult> {
  let loc: LatLng;
  let gType: string | null = null;
  let city = cityFromAddress(input.address);
  if (input.businessId) {
    const [b] = await db.select().from(businesses).where(eq(businesses.id, input.businessId));
    if (!b) throw new Error("Business not found");
    loc = { lat: b.lat, lng: b.lng };
    city = cityOf(b) ?? city;
    // Its stored category drives the Google linking and web discovery for the area.
    gType = b.primaryCategory;
  } else if (input.placeId) {
    const d = await gpDetails(input.placeId, "my-business:setup");
    if (!d) throw new Error("Google returned no location for that place");
    loc = { lat: d.lat, lng: d.lng };
    gType = d.primaryType;
    city = cityFromAddress(d.address) ?? city;
  } else {
    const g = input.address ? await geocode(input.address) : null;
    if (!g) throw new Error("Pick a search result, or enter an address that can be located");
    loc = g;
  }

  const areaId = await createArea(input.name, loc, input.radiusM);
  const category = input.category ?? gType;
  const discovery = await discoverArea(areaId, {
    googleQueries: category ? [humanize(category)] : undefined,
    web: city && category ? { city, categories: [category] } : undefined,
  });

  let businessId = input.businessId ?? null;
  if (!businessId && input.placeId) {
    const [b] = await db.select({ id: businesses.id }).from(businesses).where(eq(businesses.googlePlaceId, input.placeId));
    businessId = b?.id ?? null;
  }
  if (!businessId) {
    const m = await matchExisting({ name: input.name, lat: loc.lat, lng: loc.lng, website: input.website, category });
    businessId = m?.id ?? null;
  }
  const matched = Boolean(businessId);

  if (!businessId) {
    // Not in any open dataset: create it from what the owner confirmed. Coordinates come from OSM's
    // geocoder when it can place the address; otherwise from Google, cached for at most 30 days.
    const osm = input.address ? await geocode(input.address) : null;
    const useOsm = osm && Math.abs(osm.lat - loc.lat) < 0.01 && Math.abs(osm.lng - loc.lng) < 0.01;
    const cat = category && isBusinessCategory(category) ? category : null;
    const [row] = await db
      .insert(businesses)
      .values({
        name: input.name,
        nameNorm: normalizeName(input.name),
        lat: useOsm ? osm.lat : loc.lat,
        lng: useOsm ? osm.lng : loc.lng,
        coordsSource: useOsm ? "osm" : input.placeId ? "google" : "user",
        coordsExpiresAt: !useOsm && input.placeId ? new Date(Date.now() + GOOGLE_COORDS_TTL_MS) : null,
        address: input.address ?? null,
        websiteUrl: input.website ?? null,
        websiteDomain: domainOf(input.website),
        primaryCategory: cat,
        categories: cat ? [cat] : [],
        naics: naicsFor(cat),
        lastSeenAt: new Date(),
      })
      .returning({ id: businesses.id });
    businessId = row.id;
    await db.insert(businessSources).values({ businessId, source: "user", sourceId: businessId, raw: null, fetchedAt: new Date() });
    for (const field of ["name", "address", "websiteUrl", "primaryCategory"]) {
      await db.insert(fieldProvenance).values({ businessId, field, source: "user" }).onConflictDoNothing();
    }
  }

  // What the owner confirmed outranks every dataset (Overture still lists Medici under its old name),
  // so later area refreshes can't overwrite it.
  const confirmed = {
    name: input.name.trim(),
    nameNorm: normalizeName(input.name),
    ...(input.website ? { websiteUrl: input.website, websiteDomain: domainOf(input.website) } : {}),
  };
  await db
    .update(businesses)
    .set({ isMine: true, ...(input.placeId ? { googlePlaceId: input.placeId } : {}), ...(matched && !input.businessId ? confirmed : {}) })
    .where(eq(businesses.id, businessId));
  if (matched && !input.businessId) {
    for (const field of input.website ? ["name", "websiteUrl"] : ["name"]) {
      await db
        .insert(fieldProvenance)
        .values({ businessId, field, source: "user" })
        .onConflictDoUpdate({ target: [fieldProvenance.businessId, fieldProvenance.field], set: { source: "user" } });
    }
  }
  if (input.placeId) {
    await db
      .insert(businessSources)
      .values({ businessId, source: "google", sourceId: input.placeId, raw: null, fetchedAt: new Date() })
      .onConflictDoUpdate({ target: [businessSources.source, businessSources.sourceId], set: { businessId } });
  }
  await enqueue("deep_enrich", { businessId, force: true, ref: businessId }, { dedupeKey: `deep:${businessId}` });
  return { businessId, areaId, matched, discovery };
}

export async function myBusinesses() {
  return db
    .select({ business: businesses, profile: profiles })
    .from(businesses)
    .leftJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(eq(businesses.isMine, true))
    .orderBy(desc(businesses.updatedAt));
}

/**
 * Google's terms allow caching coordinates for 30 days. Refreshes Google-sourced coordinates before
 * they expire (by place ID); if that's impossible, re-geocodes the stored address with OSM.
 */
export async function refreshGoogleCoords(): Promise<{ refreshed: number; replaced: number; failed: number }> {
  const soon = new Date(Date.now() + 3 * 24 * 3600 * 1000);
  const due = await db
    .select()
    .from(businesses)
    .where(and(eq(businesses.coordsSource, "google"), lte(businesses.coordsExpiresAt, soon)));
  const out = { refreshed: 0, replaced: 0, failed: 0 };
  for (const b of due) {
    try {
      const loc = googleEnabled() && b.googlePlaceId ? await gpLocation(b.googlePlaceId) : null;
      if (loc) {
        await db
          .update(businesses)
          .set({ lat: loc.lat, lng: loc.lng, coordsExpiresAt: new Date(Date.now() + GOOGLE_COORDS_TTL_MS) })
          .where(eq(businesses.id, b.id));
        out.refreshed++;
        continue;
      }
    } catch {}
    const addr = [b.address, b.city, b.region, b.postcode].filter(Boolean).join(", ");
    const g = addr ? await geocode(addr) : null;
    if (g) {
      await db
        .update(businesses)
        .set({ lat: g.lat, lng: g.lng, coordsSource: "osm", coordsExpiresAt: null })
        .where(eq(businesses.id, b.id));
      out.replaced++;
    } else if (b.coordsExpiresAt && b.coordsExpiresAt < new Date()) {
      out.failed++;
      console.warn(`[maintenance] Google coordinates for "${b.name}" expired and could not be refreshed or replaced`);
    }
  }
  return out;
}
