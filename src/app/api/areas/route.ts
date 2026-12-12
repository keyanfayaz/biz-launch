import { connection } from "next/server";
import { z } from "zod";
import { createArea } from "@/lib/discovery";
import { handle } from "@/lib/http";
import { enqueue } from "@/lib/jobs";
import { listAreas } from "@/lib/queries";

export const GET = handle(async () => {
  await connection();
  return Response.json({ areas: await listAreas() });
});

const Body = z.object({
  label: z.string().max(200).default("Area"),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z.number().min(400).max(40_234),
  googleQueries: z.array(z.string().max(80)).max(3).default([]),
});

/** Map a new area (free open-data sources, plus Google linking when queries are given). */
export const POST = handle(async (req: Request) => {
  const b = Body.parse(await req.json());
  const areaId = await createArea(b.label, { lat: b.lat, lng: b.lng }, b.radiusM);
  const jobId = await enqueue("discover_area", { areaId, googleQueries: b.googleQueries }, { dedupeKey: `discover:${areaId}` });
  return Response.json({ areaId, jobId });
});
