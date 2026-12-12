import { and, between, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  analyses,
  analysisMatches,
  businessSources,
  businessTags,
  businesses,
  evidence,
  fieldProvenance,
  insights,
  profiles,
} from "@/db/schema";
import { haversineM, type BBox } from "@/lib/geo";
import { findMatch } from "./entity-resolution";
import { distinctiveTokens, domainOf, normalizeName, normalizePhone, tokenFrequency } from "./normalize";

type Row = typeof businesses.$inferSelect;

/** Pairs of stored businesses in a box that the matching rules say are the same place. */
export async function findDuplicatePairs(bbox: BBox): Promise<Array<[Row, Row]>> {
  const rows = await db
    .select()
    .from(businesses)
    .where(and(between(businesses.lat, bbox.minLat, bbox.maxLat), between(businesses.lng, bbox.minLng, bbox.maxLng)));
  const df = tokenFrequency(rows.map((r) => r.name));
  const sorted = [...rows].sort((a, b) => a.lat - b.lat);
  const pairs: Array<[Row, Row]> = [];
  const used = new Set<string>();
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (used.has(a.id)) continue;
    const near = [];
    for (let j = i + 1; j < sorted.length && sorted[j].lat - a.lat < 0.003; j++) {
      const b = sorted[j];
      if (!used.has(b.id) && haversineM(a, b) <= 250) near.push(b);
    }
    if (!near.length) continue;
    const m = findMatch(
      { name: a.name, lat: a.lat, lng: a.lng, website: a.websiteUrl, phone: a.phone, category: a.primaryCategory },
      near.map((b) => ({
        id: b.id,
        name: b.name,
        nameNorm: b.nameNorm,
        category: b.primaryCategory,
        lat: b.lat,
        lng: b.lng,
        domain: b.websiteDomain,
        phone: b.phone,
      })),
      df,
    );
    if (!m) continue;
    const b = near.find((x) => x.id === m.id)!;
    pairs.push([a, b]);
    used.add(a.id).add(b.id);
  }
  return pairs;
}

async function rank(r: Row): Promise<number> {
  const [p] = await db.select({ id: profiles.businessId }).from(profiles).where(eq(profiles.businessId, r.id));
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(businessSources).where(eq(businessSources.businessId, r.id));
  return (r.isMine ? 1000 : 0) + (p ? 100 : 0) + Number(n);
}

/** Folds `loser` into `winner`: sources, tags, evidence, profile, analyses and Google link move over. */
export async function mergeBusinesses(winner: Row, loser: Row): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(businessSources).set({ businessId: winner.id }).where(eq(businessSources.businessId, loser.id));

    // Tags: keep the winner's, add the loser's that it lacks.
    const lt = await tx.select().from(businessTags).where(eq(businessTags.businessId, loser.id));
    for (const t of lt) await tx.insert(businessTags).values({ ...t, businessId: winner.id }).onConflictDoNothing();

    // Profile: move the loser's if the winner has none.
    const [wp] = await tx.select({ id: profiles.businessId }).from(profiles).where(eq(profiles.businessId, winner.id));
    const [lp] = await tx.select({ id: profiles.businessId }).from(profiles).where(eq(profiles.businessId, loser.id));
    if (!wp && lp) {
      await tx.update(profiles).set({ businessId: winner.id }).where(eq(profiles.businessId, loser.id));
      await tx.update(businesses).set({ profileTier: "deep" }).where(eq(businesses.id, winner.id));
    }
    await tx.update(evidence).set({ businessId: winner.id }).where(eq(evidence.businessId, loser.id));

    // Analyses that referenced the loser.
    await tx.update(analyses).set({ baseBusinessId: winner.id }).where(eq(analyses.baseBusinessId, loser.id));
    const lm = await tx.select().from(analysisMatches).where(eq(analysisMatches.businessId, loser.id));
    for (const m of lm) {
      await tx.insert(analysisMatches).values({ ...m, businessId: winner.id }).onConflictDoNothing();
    }
    const ins = await tx.select({ id: insights.id, businessIds: insights.businessIds }).from(insights);
    for (const i of ins) {
      if (!i.businessIds.includes(loser.id)) continue;
      const ids = [...new Set(i.businessIds.map((x) => (x === loser.id ? winner.id : x)))];
      await tx.update(insights).set({ businessIds: ids }).where(eq(insights.id, i.id));
    }

    // Fill the winner's empty fields from the loser.
    const fill: Partial<Row> = {};
    for (const k of ["address", "city", "region", "postcode", "country", "phone", "primaryCategory", "naics", "brand"] as const) {
      if (!winner[k] && loser[k]) (fill as Record<string, unknown>)[k] = loser[k];
    }
    if (!winner.websiteUrl && loser.websiteUrl) {
      fill.websiteUrl = loser.websiteUrl;
      fill.websiteDomain = domainOf(loser.websiteUrl);
    }
    if (!winner.phone && loser.phone) fill.phone = normalizePhone(loser.phone);
    // A name with nothing identifying in it ("South First", "78704") gives way to one that has
    // ("JuiceLand"), unless the owner confirmed it.
    const [nameProv] = await tx
      .select({ source: fieldProvenance.source })
      .from(fieldProvenance)
      .where(and(eq(fieldProvenance.businessId, winner.id), eq(fieldProvenance.field, "name")));
    if (nameProv?.source !== "user" && !distinctiveTokens(winner.name).length && distinctiveTokens(loser.name).length) {
      fill.name = loser.name;
      fill.nameNorm = normalizeName(loser.name);
    }
    const placeId = winner.googlePlaceId ?? loser.googlePlaceId;
    await tx.delete(fieldProvenance).where(eq(fieldProvenance.businessId, loser.id));
    await tx.delete(businesses).where(eq(businesses.id, loser.id));
    await tx
      .update(businesses)
      .set({
        ...fill,
        isMine: winner.isMine || loser.isMine,
        isChain: winner.isChain || loser.isChain,
        googlePlaceId: placeId,
        categories: winner.categories.length ? winner.categories : loser.categories,
      })
      .where(eq(businesses.id, winner.id));
  });
}

/** Finds and merges duplicate records in a box. Returns how many were merged. */
export async function dedupeArea(bbox: BBox): Promise<{ merged: number; examples: string[] }> {
  const pairs = await findDuplicatePairs(bbox);
  const examples: string[] = [];
  for (const [a, b] of pairs) {
    const [ra, rb] = await Promise.all([rank(a), rank(b)]);
    const [w, l] = ra >= rb ? [a, b] : [b, a];
    await mergeBusinesses(w, l);
    if (examples.length < 10) examples.push(`${l.name} → ${w.name}`);
  }
  return { merged: pairs.length, examples };
}

