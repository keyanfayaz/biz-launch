import { config } from "@/lib/config";
import type { LatLng } from "@/lib/geo";
import { normalizeName } from "@/lib/resolve/normalize";
import { isBusinessCategory, KNOWN_CHAINS, naicsFor, osmAttributes, osmCategory } from "@/lib/taxonomy/categories";
import { logUsage } from "@/lib/usage";
import type { PlaceCandidate } from "./types";

const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

type OsmElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

function query(center: LatLng, radiusM: number): string {
  const around = `around:${Math.round(radiusM)},${center.lat.toFixed(6)},${center.lng.toFixed(6)}`;
  const amenities =
    "cafe|restaurant|fast_food|food_court|bar|pub|biergarten|ice_cream|nightclub|cinema|theatre|dentist|doctors|clinic|pharmacy|veterinary|bank|fuel|car_wash|car_rental|childcare|kindergarten|language_school|music_school|driving_school";
  return `[out:json][timeout:60];
(
  nwr(${around})["shop"]["name"];
  nwr(${around})["amenity"~"^(${amenities})$"]["name"];
  nwr(${around})["office"]["name"];
  nwr(${around})["craft"]["name"];
  nwr(${around})["healthcare"]["name"];
  nwr(${around})["leisure"~"^(fitness_centre|sports_centre|dance)$"]["name"];
  nwr(${around})["tourism"~"^(hotel|motel|guest_house|hostel|gallery)$"]["name"];
);
out center tags;`;
}

async function overpass(q: string): Promise<OsmElement[]> {
  let lastErr: unknown;
  for (const url of ENDPOINTS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": config().HTTP_USER_AGENT },
          body: new URLSearchParams({ data: q }),
          signal: AbortSignal.timeout(90_000),
        });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`Overpass ${url}: HTTP ${res.status}`);
          await new Promise((r) => setTimeout(r, 4_000 * (attempt + 1)));
          continue;
        }
        if (!res.ok) throw new Error(`Overpass ${url}: HTTP ${res.status}`);
        const j = (await res.json()) as { elements?: OsmElement[] };
        return j.elements ?? [];
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function address(t: Record<string, string>): string | null {
  const line = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  return line || t["addr:full"] || null;
}

/** Named business places within the radius, from OpenStreetMap (ODbL). */
export async function osmPlaces(center: LatLng, radiusM: number): Promise<PlaceCandidate[]> {
  const elements = await overpass(query(center, radiusM));
  await logUsage({ provider: "osm", operation: "overpass", calls: 1 });
  const out: PlaceCandidate[] = [];
  for (const e of elements) {
    const t = e.tags ?? {};
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    if (lat == null || lng == null || !t.name) continue;
    if (t.disused === "yes" || t["disused:shop"] || t["abandoned"] === "yes") continue;
    const category = osmCategory(t);
    if (!isBusinessCategory(category)) continue;
    const brand = t.brand ?? null;
    out.push({
      source: "osm",
      sourceId: `${e.type}/${e.id}`,
      name: t.name,
      lat,
      lng,
      address: address(t),
      city: t["addr:city"] ?? null,
      region: t["addr:state"] ?? null,
      postcode: t["addr:postcode"] ?? null,
      country: t["addr:country"] ?? null,
      website: t.website ?? t["contact:website"] ?? null,
      phone: t.phone ?? t["contact:phone"] ?? null,
      category,
      categories: category ? [category] : [],
      naics: naicsFor(category),
      brand,
      isChain: Boolean(brand || t["brand:wikidata"]) || KNOWN_CHAINS.has(normalizeName(t.name)),
      status: "active",
      attributes: osmAttributes(t),
      raw: { tags: t },
    });
  }
  return out;
}
