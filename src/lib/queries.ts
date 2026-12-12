import { and, between, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import {
  areas,
  businessSources,
  businesses,
  evidence,
  fieldProvenance,
  jobs,
  profiles,
  type RevenueBand,
} from "@/db/schema";
import { REVENUE_BANDS } from "./enrich/profile";
import { bboxAround, haversineM, type LatLng } from "./geo";
import { tagsFor, type BusinessTag } from "./taxonomy/tags";

export type BusinessFilter = {
  center: LatLng;
  radiusM: number;
  /** Include businesses whose revenue band is at or below this. */
  maxRevenueBand?: RevenueBand | null;
  includeUnknownRevenue?: boolean;
  category?: string | null;
  tier?: "light" | "deep" | null;
  /** Tag slugs that must all be present. */
  tags?: string[];
  q?: string | null;
  includeChains?: boolean;
  includeClosed?: boolean;
  limit?: number;
  offset?: number;
};

export function bandsAtOrBelow(max: RevenueBand): RevenueBand[] {
  return REVENUE_BANDS.slice(0, REVENUE_BANDS.indexOf(max) + 1);
}

export type BusinessListItem = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
  address: string | null;
  city: string | null;
  primaryCategory: string | null;
  naics: string | null;
  websiteDomain: string | null;
  isChain: boolean;
  isMine: boolean;
  status: string;
  profileTier: "light" | "deep";
  revenueBand: RevenueBand | null;
  revenueKind: string | null;
  priceTier: number | null;
  summary: string | null;
  tags: BusinessTag[];
};

/** Businesses in a radius, filtered and sorted by distance. */
export async function listBusinesses(f: BusinessFilter): Promise<{ total: number; items: BusinessListItem[] }> {
  const bb = bboxAround(f.center, f.radiusM);
  const where: SQL[] = [
    between(businesses.lat, bb.minLat, bb.maxLat),
    between(businesses.lng, bb.minLng, bb.maxLng),
  ];
  if (!f.includeClosed) where.push(ne(businesses.status, "closed"));
  if (f.includeChains === false) where.push(eq(businesses.isChain, false));
  if (f.category) where.push(eq(businesses.primaryCategory, f.category));
  if (f.tier) where.push(eq(businesses.profileTier, f.tier));
  if (f.q) where.push(sql`${businesses.nameNorm} like ${`%${f.q.toLowerCase().replace(/[%_]/g, "")}%`}`);
  if (f.maxRevenueBand) {
    const ok = bandsAtOrBelow(f.maxRevenueBand);
    const bandCond = inArray(profiles.revenueBand, ok);
    where.push(
      f.includeUnknownRevenue !== false
        ? sql`(${bandCond} or ${profiles.revenueBand} is null)`
        : bandCond,
    );
  }
  if (f.tags?.length) {
    where.push(sql`(
      select count(distinct t.slug) from business_tags bt join tags t on t.id = bt.tag_id
      where bt.business_id = ${businesses.id} and t.slug in (${sql.join(f.tags.map((t) => sql`${t}`), sql`, `)})
    ) = ${f.tags.length}`);
  }

  const rows = await db
    .select({
      id: businesses.id,
      name: businesses.name,
      lat: businesses.lat,
      lng: businesses.lng,
      address: businesses.address,
      city: businesses.city,
      primaryCategory: businesses.primaryCategory,
      naics: businesses.naics,
      websiteDomain: businesses.websiteDomain,
      isChain: businesses.isChain,
      isMine: businesses.isMine,
      status: businesses.status,
      profileTier: businesses.profileTier,
      revenueBand: profiles.revenueBand,
      revenueKind: profiles.revenueKind,
      priceTier: profiles.priceTier,
      summary: profiles.summary,
    })
    .from(businesses)
    .leftJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(and(...where));

  const inRadius = rows
    .map((r) => ({ ...r, distanceM: haversineM(f.center, r) }))
    .filter((r) => r.distanceM <= f.radiusM)
    .sort((a, b) => a.distanceM - b.distanceM);
  const page = inRadius.slice(f.offset ?? 0, (f.offset ?? 0) + (f.limit ?? 200));
  const t = await tagsFor(db, page.map((r) => r.id));
  return {
    total: inRadius.length,
    items: page.map((r) => ({ ...r, tags: t.get(r.id) ?? [] })),
  };
}

/** Category counts in a radius, for the Explore filter. */
export async function categoryCounts(center: LatLng, radiusM: number): Promise<Array<{ category: string; n: number }>> {
  const bb = bboxAround(center, radiusM);
  const rows = await db
    .select({ category: businesses.primaryCategory, lat: businesses.lat, lng: businesses.lng })
    .from(businesses)
    .where(
      and(
        between(businesses.lat, bb.minLat, bb.maxLat),
        between(businesses.lng, bb.minLng, bb.maxLng),
        ne(businesses.status, "closed"),
      ),
    );
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!r.category || haversineM(center, r) > radiusM) continue;
    counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
  }
  return [...counts.entries()].map(([category, n]) => ({ category, n })).sort((a, b) => b.n - a.n);
}

export async function businessDetail(id: string) {
  const [row] = await db
    .select({ business: businesses, profile: profiles })
    .from(businesses)
    .leftJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(eq(businesses.id, id));
  if (!row) return null;
  const [t, ev, sources, prov] = await Promise.all([
    tagsFor(db, [id]),
    db
      .select({
        id: evidence.id,
        url: evidence.url,
        title: evidence.title,
        kind: evidence.kind,
        publishedDate: evidence.publishedDate,
        content: evidence.content,
        fetchedAt: evidence.fetchedAt,
      })
      .from(evidence)
      .where(eq(evidence.businessId, id))
      .orderBy(evidence.kind),
    db
      .select({ source: businessSources.source, sourceId: businessSources.sourceId, fetchedAt: businessSources.fetchedAt })
      .from(businessSources)
      .where(eq(businessSources.businessId, id)),
    db.select({ field: fieldProvenance.field, source: fieldProvenance.source }).from(fieldProvenance).where(eq(fieldProvenance.businessId, id)),
  ]);
  return {
    ...row,
    tags: t.get(id) ?? [],
    evidence: ev.map((e) => ({ ...e, content: e.content.slice(0, 600) })),
    sources,
    provenance: Object.fromEntries(prov.map((p) => [p.field, p.source])),
  };
}

export async function listAreas() {
  return db.select().from(areas).orderBy(desc(areas.createdAt));
}

export async function activeJobs(types?: string[]) {
  const rows = await db
    .select()
    .from(jobs)
    .where(inArray(jobs.status, ["queued", "running", "blocked"]))
    .orderBy(desc(jobs.createdAt))
    .limit(100);
  return types ? rows.filter((j) => types.includes(j.type)) : rows;
}
