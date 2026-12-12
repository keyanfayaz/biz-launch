import { connection } from "next/server";
import { handle, HttpError, num } from "@/lib/http";
import { networkFor } from "@/lib/network";

/** The relationship graph around one business (stored data only: free). */
export const GET = handle(async (req: Request) => {
  await connection();
  const s = new URL(req.url).searchParams;
  const businessId = s.get("businessId");
  if (!businessId) throw new HttpError(400, "businessId is required");
  const radiusM = Math.min(Math.max(num(s.get("radiusM"), 1_609)!, 200), 16_093);
  return Response.json(await networkFor(businessId, radiusM));
});
