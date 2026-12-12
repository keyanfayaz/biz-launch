import { connection } from "next/server";
import type { RevenueBand } from "@/db/schema";
import { REVENUE_BANDS } from "@/lib/enrich/profile";
import { bool, handle, HttpError, num } from "@/lib/http";
import { listBusinesses } from "@/lib/queries";

export const GET = handle(async (req: Request) => {
  await connection();
  const s = new URL(req.url).searchParams;
  const lat = num(s.get("lat"));
  const lng = num(s.get("lng"));
  if (lat == null || lng == null) throw new HttpError(400, "lat and lng are required");
  const band = s.get("maxRevenue");
  if (band && !REVENUE_BANDS.includes(band as RevenueBand)) throw new HttpError(400, "bad maxRevenue");
  const tier = s.get("tier");
  const r = await listBusinesses({
    center: { lat, lng },
    radiusM: Math.min(num(s.get("radiusM"), 3_219)!, 40_234),
    maxRevenueBand: (band as RevenueBand) || null,
    includeUnknownRevenue: bool(s.get("includeUnknown"), true),
    category: s.get("category") || null,
    tier: tier === "deep" || tier === "light" ? tier : null,
    tags: s.get("tags")?.split(",").filter(Boolean),
    q: s.get("q"),
    includeChains: bool(s.get("includeChains"), true),
    limit: Math.min(num(s.get("limit"), 100)!, 500),
    offset: num(s.get("offset"), 0),
  });
  return Response.json(r);
});
