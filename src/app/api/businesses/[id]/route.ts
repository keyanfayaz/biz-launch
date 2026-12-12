import { connection } from "next/server";
import { googleEnabled } from "@/lib/config";
import { handle } from "@/lib/http";
import { activeJobs, businessDetail } from "@/lib/queries";

export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await connection();
  const { id } = await ctx.params;
  const d = await businessDetail(id);
  if (!d) return Response.json({ error: "Not found" }, { status: 404 });
  const jobs = (await activeJobs(["deep_enrich", "refresh_profile"])).filter((j) => j.payload.businessId === id);
  return Response.json({ ...d, jobs, googleEnabled: googleEnabled() });
});
