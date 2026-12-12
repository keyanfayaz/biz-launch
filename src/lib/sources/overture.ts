import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import type { BBox } from "@/lib/geo";
import { normalizeName } from "@/lib/resolve/normalize";
import { isBusinessCategory, KNOWN_CHAINS, naicsFor } from "@/lib/taxonomy/categories";
import { logUsage } from "@/lib/usage";
import type { PlaceCandidate } from "./types";

const STAC = "https://stac.overturemaps.org";
const MIN_CONFIDENCE = 0.5;

let conn: Promise<DuckDBConnection> | undefined;

function connection(): Promise<DuckDBConnection> {
  conn ??= (async () => {
    const inst = await DuckDBInstance.create(":memory:");
    const c = await inst.connect();
    await c.run("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial; SET s3_region='us-west-2';");
    return c;
  })();
  return conn;
}

/** The latest Overture release id, from the STAC catalog (e.g. "2026-11-18.0"). */
export async function latestRelease(): Promise<string> {
  const res = await fetch(`${STAC}/catalog.json`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Overture STAC catalog: HTTP ${res.status}`);
  const j = (await res.json()) as { latest?: string };
  if (!j.latest) throw new Error("Overture STAC catalog has no 'latest' release");
  return j.latest;
}

const sqlNum = (n: number) => {
  if (!Number.isFinite(n)) throw new Error(`Bad coordinate: ${n}`);
  return n.toFixed(7);
};
const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The place files whose extent overlaps the bounding box (so DuckDB reads only those). */
async function placeFiles(c: DuckDBConnection, release: string, bb: BBox): Promise<string[]> {
  const r = await c.runAndReadAll(`
    SELECT assets.aws.alternate.s3.href AS href
    FROM read_parquet(${sqlStr(`${STAC}/${release}/collections.parquet`)})
    WHERE collection = 'place'
      AND bbox.xmin <= ${sqlNum(bb.maxLng)} AND bbox.xmax >= ${sqlNum(bb.minLng)}
      AND bbox.ymin <= ${sqlNum(bb.maxLat)} AND bbox.ymax >= ${sqlNum(bb.minLat)}`);
  return r
    .getRowObjectsJson()
    .map((x) => String(x.href))
    .filter((h) => h.startsWith("s3://overturemaps-"));
}

type Row = {
  id: string;
  name: string | null;
  category: string | null;
  hierarchy: string[] | null;
  confidence: number;
  status: string | null;
  website: string | null;
  phone: string | null;
  brand: string | null;
  brand_wikidata: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  postcode: string | null;
  country: string | null;
  lng: number;
  lat: number;
  datasets: string[] | null;
};

/** Business places inside the bounding box from the given (or latest) Overture release. */
export async function overturePlaces(bb: BBox, release?: string): Promise<{ release: string; places: PlaceCandidate[] }> {
  const rel = release ?? (await latestRelease());
  const c = await connection();
  const files = await placeFiles(c, rel, bb);
  if (!files.length) return { release: rel, places: [] };

  const r = await c.runAndReadAll(`
    SELECT id, names.primary AS name, basic_category AS category, taxonomy.hierarchy AS hierarchy,
           confidence, operating_status AS status, websites[1] AS website, phones[1] AS phone,
           brand.names.primary AS brand, brand.wikidata AS brand_wikidata,
           addresses[1].freeform AS address, addresses[1].locality AS city, addresses[1].region AS region,
           addresses[1].postcode AS postcode, addresses[1].country AS country,
           ST_X(geometry) AS lng, ST_Y(geometry) AS lat,
           list_distinct(list_transform(sources, lambda s: s.dataset)) AS datasets
    FROM read_parquet([${files.map(sqlStr).join(",")}])
    WHERE bbox.xmin >= ${sqlNum(bb.minLng)} AND bbox.xmax <= ${sqlNum(bb.maxLng)}
      AND bbox.ymin >= ${sqlNum(bb.minLat)} AND bbox.ymax <= ${sqlNum(bb.maxLat)}
      AND confidence >= ${MIN_CONFIDENCE}
      AND names.primary IS NOT NULL`);
  const rows = r.getRowObjectsJson() as unknown as Row[];
  await logUsage({ provider: "overture", operation: "places", calls: 1, credits: 0 });

  const places: PlaceCandidate[] = [];
  for (const x of rows) {
    const root = x.hierarchy?.[0] ?? null;
    if (!x.name || !isBusinessCategory(x.category, root)) continue;
    const brand = x.brand ?? null;
    places.push({
      source: "overture",
      sourceId: x.id,
      name: x.name,
      lat: Number(x.lat),
      lng: Number(x.lng),
      address: x.address,
      city: x.city,
      region: x.region,
      postcode: x.postcode,
      country: x.country,
      website: x.website,
      phone: x.phone,
      category: x.category,
      categories: x.hierarchy ?? (x.category ? [x.category] : []),
      naics: naicsFor(x.category, root, x.hierarchy),
      brand,
      isChain: Boolean(brand || x.brand_wikidata) || KNOWN_CHAINS.has(normalizeName(x.name)),
      status: x.status === "permanently_closed" ? "closed" : "active",
      // Overture places are CDLA-Permissive-2.0 / Apache-2.0 / ODbL depending on contributor; all allow storage.
      raw: { release: rel, confidence: x.confidence, datasets: x.datasets, operating_status: x.status },
    });
  }
  return { release: rel, places };
}
