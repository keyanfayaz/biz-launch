import { connection } from "next/server";
import { handle, HttpError, num } from "@/lib/http";
import { categoryCounts } from "@/lib/queries";

export const GET = handle(async (req: Request) => {
  await connection();
  const s = new URL(req.url).searchParams;
  const lat = num(s.get("lat"));
  const lng = num(s.get("lng"));
  if (lat == null || lng == null) throw new HttpError(400, "lat and lng are required");
  return Response.json({ categories: await categoryCounts({ lat, lng }, num(s.get("radiusM"), 3_219)!) });
});
