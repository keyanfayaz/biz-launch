import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { businessTags, tags, type TagFacet } from "@/db/schema";
import { humanize } from "./categories";

type Tx = Pick<DB, "select" | "insert" | "delete" | "update">;

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);

/** Caches tag ids for the life of one ingest/profile run. */
export class TagCache {
  private ids = new Map<string, string>();
  constructor(private tx: Tx) {}

  async id(facet: TagFacet, slug: string, label?: string): Promise<string> {
    const key = `${facet}:${slug}`;
    const hit = this.ids.get(key);
    if (hit) return hit;
    await this.tx
      .insert(tags)
      .values({ facet, slug, label: label ?? humanize(slug) })
      .onConflictDoNothing();
    const [row] = await this.tx
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.facet, facet), eq(tags.slug, slug)));
    this.ids.set(key, row.id);
    return row.id;
  }
}

export type TagInput = { facet: TagFacet; slug: string; label?: string; confidence?: number };

/**
 * Replaces a business's tags of one tier. User-edited tags (tier "user") are never touched by
 * light/deep runs.
 */
export async function setTierTags(
  tx: Tx,
  cache: TagCache,
  businessId: string,
  tier: "light" | "deep" | "user",
  input: TagInput[],
): Promise<void> {
  const userTagIds =
    tier === "user"
      ? new Set<string>()
      : new Set(
          (
            await tx
              .select({ tagId: businessTags.tagId })
              .from(businessTags)
              .where(and(eq(businessTags.businessId, businessId), eq(businessTags.tier, "user")))
          ).map((r) => r.tagId),
        );
  await tx.delete(businessTags).where(and(eq(businessTags.businessId, businessId), eq(businessTags.tier, tier)));
  const seen = new Set<string>();
  for (const t of input) {
    const slug = slugify(t.slug);
    if (!slug) continue;
    const tagId = await cache.id(t.facet, slug, t.label);
    if (seen.has(tagId) || userTagIds.has(tagId)) continue;
    seen.add(tagId);
    const ins = tx.insert(businessTags).values({ businessId, tagId, tier, confidence: t.confidence ?? 1 });
    // light never overrides deep/user; deep overrides light; user overrides everything.
    if (tier === "light") await ins.onConflictDoNothing();
    else
      await ins.onConflictDoUpdate({
        target: [businessTags.businessId, businessTags.tagId],
        set: { tier, confidence: t.confidence ?? 1 },
        ...(tier === "deep" ? { setWhere: sql`${businessTags.tier} = 'light'` } : {}),
      });
  }
}

export type BusinessTag = { facet: TagFacet; slug: string; label: string; tier: string; confidence: number };

export async function tagsFor(dbOrTx: Tx, businessIds: string[]): Promise<Map<string, BusinessTag[]>> {
  const out = new Map<string, BusinessTag[]>();
  if (!businessIds.length) return out;
  for (let i = 0; i < businessIds.length; i += 500) {
    const chunk = businessIds.slice(i, i + 500);
    const rows = await dbOrTx
      .select({
        businessId: businessTags.businessId,
        facet: tags.facet,
        slug: tags.slug,
        label: tags.label,
        tier: businessTags.tier,
        confidence: businessTags.confidence,
      })
      .from(businessTags)
      .innerJoin(tags, eq(tags.id, businessTags.tagId))
      .where(inArray(businessTags.businessId, chunk));
    for (const r of rows) {
      const list = out.get(r.businessId) ?? [];
      list.push({ facet: r.facet, slug: r.slug, label: r.label, tier: r.tier, confidence: r.confidence });
      out.set(r.businessId, list);
    }
  }
  return out;
}
