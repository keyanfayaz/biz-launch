import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { businessTags, profiles, tags } from "@/db/schema";
import { handle } from "@/lib/http";
import { slugify, TagCache } from "@/lib/taxonomy/tags";

const Facet = z.enum(["industry", "offering", "segment", "price", "model", "channel", "attribute"]);
const Body = z.object({
  add: z.array(z.object({ facet: Facet, label: z.string().min(1).max(60) })).default([]),
  remove: z.array(z.object({ facet: Facet, slug: z.string() })).default([]),
});

/** Owner edits to a business's tags. Edited profiles are not overwritten by later refreshes. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const body = Body.parse(await req.json());
  await db.transaction(async (tx) => {
    const cache = new TagCache(tx);
    for (const r of body.remove) {
      const [t] = await tx.select({ id: tags.id }).from(tags).where(and(eq(tags.facet, r.facet), eq(tags.slug, r.slug)));
      if (t) await tx.delete(businessTags).where(and(eq(businessTags.businessId, id), eq(businessTags.tagId, t.id)));
    }
    for (const a of body.add) {
      const slug = slugify(a.label);
      if (!slug) continue;
      const tagId = await cache.id(a.facet, slug, a.label.toLowerCase());
      await tx
        .insert(businessTags)
        .values({ businessId: id, tagId, tier: "user", confidence: 1 })
        .onConflictDoUpdate({ target: [businessTags.businessId, businessTags.tagId], set: { tier: "user" } });
    }
    await tx.update(profiles).set({ ownerEdited: true }).where(eq(profiles.businessId, id));
  });
  return Response.json({ ok: true });
});
