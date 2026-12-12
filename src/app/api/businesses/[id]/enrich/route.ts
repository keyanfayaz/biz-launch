import { handle } from "@/lib/http";
import { enqueue } from "@/lib/jobs";

/** Deep-enrich (force) or refresh (re-run Claude only if the website changed). */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { mode?: "deep" | "refresh" };
  const refresh = body.mode === "refresh";
  const jobId = await enqueue(
    refresh ? "refresh_profile" : "deep_enrich",
    { businessId: id, force: !refresh, ref: id },
    { dedupeKey: `deep:${id}` },
  );
  return Response.json({ jobId });
});
