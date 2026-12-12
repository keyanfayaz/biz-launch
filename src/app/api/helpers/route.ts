import { connection } from "next/server";
import { helpersFor } from "@/lib/helpers";
import { handle, HttpError, num } from "@/lib/http";

/** Nearby businesses that can help the given business, grouped by need (free: uses stored data only). */
export const GET = handle(async (req: Request) => {
  await connection();
  const s = new URL(req.url).searchParams;
  const businessId = s.get("businessId");
  if (!businessId) throw new HttpError(400, "businessId is required");
  const radiusM = Math.min(num(s.get("radiusM"), 1_609)!, 40_234);
  return Response.json(await helpersFor(businessId, radiusM));
});
