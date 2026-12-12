import { and, between, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, businessSources, fieldProvenance, type SourceName } from "@/db/schema";
import { haversineM, type BBox } from "@/lib/geo";
import type { PlaceCandidate } from "@/lib/sources/types";
import { naicsFor } from "@/lib/taxonomy/categories";
import { TagCache, setTierTags, tagsFor, type TagInput } from "@/lib/taxonomy/tags";
import { domainOf, nameSimilarity, normalizeName, normalizePhone, rareTokenInDomain, sharesRareToken, tokenFrequency } from "./normalize";

/** Higher wins when two sources disagree on a field. */
export const SOURCE_PRIORITY: Record<SourceName, number> = {
  user: 100,
  overture: 50,
  osm: 40,
  tavily_web: 30,
  google: 10,
};

const MATCH_RADIUS_M = 150;
/** Very close places sharing a distinctive name word are the same business ("Caffe Medici" / "Medici Roasting"). */
const TOKEN_MATCH_RADIUS_M = 60;
/** Categories where people list individually under their firm's name (agents, attorneys, advisers). */
const PRACTITIONER_CATEGORIES = new Set([
  "real_estate_service",
  "attorney_or_law_firm",
  "legal_service",
  "financial_service",
  "professional_service",
  "corporate_or_business_office",
]);
const PHONE_MATCH_RADIUS_M = 250;
const NAME_THRESHOLD = 0.88;
const CELL = 0.002; // ~200 m grid cells for the in-memory spatial index

type Indexed = {
  id: string;
  nameNorm: string;
  name: string;
  category?: string | null;
  lat: number;
  lng: number;
  domain: string | null;
  phone: string | null;
};

class Grid {
  private cells = new Map<string, Indexed[]>();
  private key = (lat: number, lng: number) => `${Math.floor(lat / CELL)}:${Math.floor(lng / CELL)}`;
  add(x: Indexed) {
    const k = this.key(x.lat, x.lng);
    const list = this.cells.get(k) ?? [];
    list.push(x);
    this.cells.set(k, list);
  }
  near(lat: number, lng: number): Indexed[] {
    const i = Math.floor(lat / CELL);
    const j = Math.floor(lng / CELL);
    const out: Indexed[] = [];
    for (let di = -2; di <= 2; di++)
      for (let dj = -2; dj <= 2; dj++) out.push(...(this.cells.get(`${i + di}:${j + dj}`) ?? []));
    return out;
  }
}

/** Finds the existing business a candidate refers to, if any. Exported for tests. */
/** Same kind of business: same category, or categories in the same 4-digit NAICS group. */
export function compatibleCategories(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = naicsFor(a);
  const nb = naicsFor(b);
  return Boolean(na && nb && na.slice(0, 4) === nb.slice(0, 4));
}

export function findMatch(
  c: { name: string; lat: number; lng: number; website?: string | null; phone?: string | null; category?: string | null },
  nearby: Indexed[],
  /** Word frequencies in the area; enables the rare-shared-word rule when given. */
  df?: Map<string, number>,
): Indexed | null {
  const domain = domainOf(c.website);
  const phone = normalizePhone(c.phone);
  let best: { x: Indexed; score: number } | null = null;
  for (const x of nearby) {
    const d = haversineM(c, x);
    if (d > PHONE_MATCH_RADIUS_M) continue;
    const sim = nameSimilarity(c.name, x.name);
    // Unless the names are near-identical, a match must also be the same kind of business
    // (an unknown category on either side doesn't block it).
    const sameKind = !c.category || !x.category || compatibleCategories(c.category, x.category);
    let score = 0;
    if (d <= MATCH_RADIUS_M && (sim >= 0.97 || (sim >= NAME_THRESHOLD && sameKind))) score = sim + 1 - d / 1000;
    else if (d <= MATCH_RADIUS_M && domain && x.domain === domain && sim >= 0.6 && sameKind) score = 0.9 + sim / 10;
    else if (phone && x.phone === phone && sim >= 0.6 && sameKind) score = 0.85 + sim / 10;
    else if (
      df &&
      d <= TOKEN_MATCH_RADIUS_M &&
      compatibleCategories(c.category, x.category) &&
      !PRACTITIONER_CATEGORIES.has(x.category ?? "") &&
      (sharesRareToken(c.name, x.name, df) ||
        rareTokenInDomain(c.name, x.domain, df) ||
        rareTokenInDomain(x.name, domain, df))
    )
      score = 0.8 + sim / 10 - d / 1000;
    if (score > 0 && (!best || score > best.score)) best = { x, score };
  }
  return best?.x ?? null;
}

type FieldKey =
  | "name"
  | "address"
  | "city"
  | "region"
  | "postcode"
  | "country"
  | "websiteUrl"
  | "phone"
  | "primaryCategory"
  | "naics"
  | "brand"
  | "coords";

function candidateFields(c: PlaceCandidate): Partial<Record<FieldKey, unknown>> {
  const f: Partial<Record<FieldKey, unknown>> = {
    name: c.name,
    address: c.address,
    city: c.city,
    region: c.region,
    postcode: c.postcode,
    country: c.country,
    websiteUrl: c.website && domainOf(c.website) ? c.website : null,
    phone: normalizePhone(c.phone),
    primaryCategory: c.category,
    naics: c.naics,
    brand: c.brand,
    coords: { lat: c.lat, lng: c.lng },
  };
  for (const k of Object.keys(f) as FieldKey[]) if (f[k] == null || f[k] === "") delete f[k];
  return f;
}

function toColumns(fields: Partial<Record<FieldKey, unknown>>, c: PlaceCandidate) {
  const set: Partial<typeof businesses.$inferInsert> = {};
  for (const [k, v] of Object.entries(fields) as Array<[FieldKey, unknown]>) {
    if (k === "coords") {
      const p = v as { lat: number; lng: number };
      set.lat = p.lat;
      set.lng = p.lng;
      const from = c.coordsFrom ?? c.source;
      set.coordsSource = from;
      set.coordsExpiresAt = from === "google" ? (c.expiresAt ?? null) : null;
    } else if (k === "name") {
      set.name = v as string;
      set.nameNorm = normalizeName(v as string);
    } else if (k === "websiteUrl") {
      set.websiteUrl = v as string;
      set.websiteDomain = domainOf(v as string);
    } else {
      (set as Record<string, unknown>)[k] = v;
    }
  }
  return set;
}

function lightTags(c: PlaceCandidate): TagInput[] {
  const out: TagInput[] = [];
  for (const cat of c.categories ?? []) out.push({ facet: "industry", slug: cat });
  if (c.category) out.push({ facet: "industry", slug: c.category });
  for (const a of c.attributes ?? []) out.push({ facet: a.facet, slug: a.slug });
  if (c.isChain) out.push({ facet: "attribute", slug: "chain" });
  return out;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Loads the businesses in (and just around) a bounding box into an in-memory spatial index. */
async function loadIndex(tx: Tx | typeof db, bbox: BBox, extraNames: string[] = []) {
  const pad = 0.003;
  const existing = await tx
    .select({
      id: businesses.id,
      name: businesses.name,
      nameNorm: businesses.nameNorm,
      category: businesses.primaryCategory,
      lat: businesses.lat,
      lng: businesses.lng,
      domain: businesses.websiteDomain,
      phone: businesses.phone,
    })
    .from(businesses)
    .where(
      and(
        between(businesses.lat, bbox.minLat - pad, bbox.maxLat + pad),
        between(businesses.lng, bbox.minLng - pad, bbox.maxLng + pad),
      ),
    );
  const grid = new Grid();
  const byId = new Map<string, Indexed>();
  for (const e of existing) {
    grid.add(e);
    byId.set(e.id, e);
  }
  const df = tokenFrequency([...existing.map((e) => e.name), ...extraNames]);
  return { grid, byId, existing, df };
}

/** Finds the stored business a place (by name and location) refers to, if any. */
export async function matchExisting(p: {
  name: string;
  lat: number;
  lng: number;
  website?: string | null;
  phone?: string | null;
  category?: string | null;
}) {
  const r = 0.003;
  const { grid, df } = await loadIndex(db, { minLat: p.lat - r, maxLat: p.lat + r, minLng: p.lng - r, maxLng: p.lng + r }, [p.name]);
  return findMatch(p, grid.near(p.lat, p.lng), df);
}

export type GoogleLinkStats = { found: number; linked: number; googleOnly: string[] };

/**
 * Links Google places to stored businesses by place ID. Google's names and locations are used only in
 * memory for matching; the only thing written is the place ID (which Google's terms allow storing).
 * Places with no match are returned as IDs only.
 */
export async function linkGooglePlaces(
  places: Array<{ placeId: string; name: string; lat: number; lng: number; category?: string | null }>,
  bbox: BBox,
): Promise<GoogleLinkStats> {
  const stats: GoogleLinkStats = { found: places.length, linked: 0, googleOnly: [] };
  if (!places.length) return stats;
  const now = new Date();
  await db.transaction(async (tx) => {
    const { grid, df } = await loadIndex(tx, bbox, places.map((p) => p.name));
    for (const p of places) {
      const m = findMatch(p, grid.near(p.lat, p.lng), df);
      if (!m) {
        stats.googleOnly.push(p.placeId);
        continue;
      }
      await tx.update(businesses).set({ googlePlaceId: null }).where(eq(businesses.googlePlaceId, p.placeId));
      await tx.update(businesses).set({ googlePlaceId: p.placeId, lastSeenAt: now }).where(eq(businesses.id, m.id));
      await tx
        .insert(businessSources)
        .values({ businessId: m.id, source: "google", sourceId: p.placeId, raw: null, fetchedAt: now })
        .onConflictDoUpdate({
          target: [businessSources.source, businessSources.sourceId],
          set: { businessId: m.id, fetchedAt: now },
        });
      stats.linked++;
    }
  });
  return stats;
}

export type IngestStats = { candidates: number; inserted: number; merged: number; updated: number };

/**
 * Merges place candidates into the canonical businesses table: dedupes against existing records,
 * applies field precedence by source, records provenance and source rows, and sets light-tier tags.
 */
export async function ingestCandidates(cands: PlaceCandidate[], bbox: BBox): Promise<IngestStats> {
  const stats: IngestStats = { candidates: cands.length, inserted: 0, merged: 0, updated: 0 };
  if (!cands.length) return stats;
  const now = new Date();

  await db.transaction(async (tx) => {
    const { grid, byId, existing, df } = await loadIndex(tx, bbox, cands.map((c) => c.name));

    // Provenance for all businesses in the area, so field precedence can be applied in memory.
    const prov = new Map<string, Map<string, SourceName>>();
    const ids = existing.map((e) => e.id);
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await tx
        .select()
        .from(fieldProvenance)
        .where(inArray(fieldProvenance.businessId, ids.slice(i, i + 500)));
      for (const r of rows) {
        const m = prov.get(r.businessId) ?? new Map<string, SourceName>();
        m.set(r.field, r.source);
        prov.set(r.businessId, m);
      }
    }

    // Source rows we already know (source, sourceId) → business id.
    const known = new Map<string, string>();
    const bySource = new Map<SourceName, string[]>();
    for (const c of cands) bySource.set(c.source, [...(bySource.get(c.source) ?? []), c.sourceId]);
    for (const [source, sids] of bySource) {
      for (let i = 0; i < sids.length; i += 500) {
        const rows = await tx
          .select({ sourceId: businessSources.sourceId, businessId: businessSources.businessId })
          .from(businessSources)
          .where(and(eq(businessSources.source, source), inArray(businessSources.sourceId, sids.slice(i, i + 500))));
        for (const r of rows) known.set(`${source}:${r.sourceId}`, r.businessId);
      }
    }

    const tagCache = new TagCache(tx);
    const touched = new Map<string, TagInput[]>();

    for (const c of cands) {
      const fields = candidateFields(c);
      let businessId = known.get(`${c.source}:${c.sourceId}`) ?? null;
      if (!businessId) businessId = findMatch(c, grid.near(c.lat, c.lng), df)?.id ?? null;

      if (!businessId) {
        const [row] = await tx
          .insert(businesses)
          .values({
            ...(toColumns(fields, c) as typeof businesses.$inferInsert),
            categories: c.categories ?? [],
            isChain: Boolean(c.isChain),
            status: c.status ?? "active",
            lastSeenAt: now,
          })
          .returning({ id: businesses.id });
        businessId = row.id;
        const idx: Indexed = {
          id: businessId,
          name: c.name,
          category: c.category ?? null,
          nameNorm: normalizeName(c.name),
          lat: c.lat,
          lng: c.lng,
          domain: domainOf(c.website),
          phone: normalizePhone(c.phone),
        };
        grid.add(idx);
        byId.set(businessId, idx);
        const m = new Map<string, SourceName>();
        for (const k of Object.keys(fields)) {
          m.set(k, c.source);
          await tx.insert(fieldProvenance).values({ businessId, field: k, source: c.source });
        }
        prov.set(businessId, m);
        stats.inserted++;
      } else {
        const m = prov.get(businessId) ?? new Map<string, SourceName>();
        const win: Partial<Record<FieldKey, unknown>> = {};
        for (const [k, v] of Object.entries(fields) as Array<[FieldKey, unknown]>) {
          const cur = m.get(k);
          if (!cur || SOURCE_PRIORITY[c.source] >= SOURCE_PRIORITY[cur]) win[k] = v;
        }
        const set = toColumns(win, c);
        await tx
          .update(businesses)
          .set({
            ...set,
            ...(c.isChain ? { isChain: true } : {}),
            ...(c.status === "closed" ? { status: "closed" as const } : {}),
            lastSeenAt: now,
          })
          .where(eq(businesses.id, businessId));
        for (const k of Object.keys(win)) {
          m.set(k, c.source);
          await tx
            .insert(fieldProvenance)
            .values({ businessId, field: k, source: c.source })
            .onConflictDoUpdate({
              target: [fieldProvenance.businessId, fieldProvenance.field],
              set: { source: c.source, updatedAt: now },
            });
        }
        prov.set(businessId, m);
        const idx = byId.get(businessId);
        if (idx && set.websiteDomain) idx.domain = set.websiteDomain;
        if (idx && set.phone) idx.phone = set.phone;
        if (known.has(`${c.source}:${c.sourceId}`)) stats.updated++;
        else stats.merged++;
      }

      await tx
        .insert(businessSources)
        .values({
          businessId,
          source: c.source,
          sourceId: c.sourceId,
          raw: c.raw ?? null,
          fetchedAt: now,
          expiresAt: c.expiresAt ?? null,
        })
        .onConflictDoUpdate({
          target: [businessSources.source, businessSources.sourceId],
          set: { businessId, raw: c.raw ?? null, fetchedAt: now, expiresAt: c.expiresAt ?? null },
        });
      known.set(`${c.source}:${c.sourceId}`, businessId);

      // Light-tier tags accumulate across sources; written once per business after the loop.
      const acc = touched.get(businessId) ?? [];
      acc.push(...lightTags(c));
      touched.set(businessId, acc);
    }

    const prior = await tagsFor(tx, [...touched.keys()]);
    for (const [businessId, fresh] of touched) {
      const old = (prior.get(businessId) ?? [])
        .filter((t) => t.tier === "light")
        .map((t) => ({ facet: t.facet, slug: t.slug, label: t.label }));
      await setTierTags(tx, tagCache, businessId, "light", [...old, ...fresh]);
    }
  });
  return stats;
}
