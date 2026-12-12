import { z } from "zod";
import { handle } from "@/lib/http";
import { profileWithoutTavily } from "@/lib/network";

const Body = z.object({ businessId: z.string(), force: z.boolean().optional() });

/** The profile Claude writes from the map listing alone (≈$0.01 the first time; cached after that). */
export const POST = handle(async (req: Request) => {
  const b = Body.parse(await req.json());
  return Response.json(await profileWithoutTavily(b.businessId, b.force ?? false));
});
