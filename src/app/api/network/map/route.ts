import { z } from "zod";
import { handle } from "@/lib/http";
import { buildNetworkMap } from "@/lib/network";

const Body = z.object({ businessId: z.string(), radiusM: z.number().int().min(200).max(16_093), force: z.boolean().optional() });

/** Tavily checks the web, then Claude maps the network (≈10 Tavily credits and ≈$0.10 the first time; cached after that). */
export const POST = handle(async (req: Request) => {
  const b = Body.parse(await req.json());
  return Response.json(await buildNetworkMap(b.businessId, b.radiusM, b.force ?? false));
});
