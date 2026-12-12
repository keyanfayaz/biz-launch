import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { businesses } from "@/db/schema";
import { cityOf } from "@/lib/discovery";
import { handle } from "@/lib/http";
import { enqueue } from "@/lib/jobs";
import { humanize } from "@/lib/taxonomy/categories";

const Body = z.object({ web: z.boolean().default(false) }).default({ web: false });

/**
 * Re-scan an area: Overture (latest release), OSM, and Google linking for my business's category.
 * With `web: true`, also searches the web (Tavily, ~2 credits per category) for businesses the map data misses.
 */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const { web } = Body.parse(await req.json().catch(() => ({})));
  const mine = await db
    .select({ cat: businesses.primaryCategory, city: businesses.city, region: businesses.region, address: businesses.address })
    .from(businesses)
    .where(eq(businesses.isMine, true));
  const cats = [...new Set(mine.map((m) => m.cat).filter((c): c is string => Boolean(c)))].slice(0, 2);
  const city = mine.map(cityOf).find(Boolean) ?? null;
  const jobId = await enqueue(
    "discover_area",
    { areaId: id, googleQueries: cats.map(humanize), web: web && city && cats.length ? { city, categories: cats } : undefined },
    { dedupeKey: `discover:${id}` },
  );
  return Response.json({ jobId });
});
