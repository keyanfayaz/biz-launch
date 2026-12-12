import { z } from "zod";
import { handle } from "@/lib/http";
import { comparePair } from "@/lib/network";

const Body = z.object({ businessId: z.string(), otherId: z.string(), force: z.boolean().optional() });

/** Claude compares a business with one other (≈$0.02–0.04 the first time; cached after that). */
export const POST = handle(async (req: Request) => {
  const b = Body.parse(await req.json());
  return Response.json(await comparePair(b.businessId, b.otherId, b.force ?? false));
});
