import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { businesses } from "@/db/schema";
import { googleEnabled } from "@/lib/config";
import { handle } from "@/lib/http";
import { gpLive } from "@/lib/sources/google-places";

/** Live Google rating/links for one business. Fetched per view and never stored (Google's terms). */
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await connection();
  const { id } = await ctx.params;
  const [b] = await db.select({ placeId: businesses.googlePlaceId }).from(businesses).where(eq(businesses.id, id));
  if (!b?.placeId || !googleEnabled()) return Response.json({ place: null });
  const p = await gpLive(b.placeId, `view:${id}`);
  return Response.json(
    { place: p && { rating: p.rating, userRatingCount: p.userRatingCount, googleMapsUri: p.googleMapsUri, businessStatus: p.businessStatus } },
    { headers: { "Cache-Control": "no-store" } },
  );
});
