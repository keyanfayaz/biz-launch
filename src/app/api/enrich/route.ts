import { z } from "zod";
import { handle } from "@/lib/http";
import { enqueue } from "@/lib/jobs";

const Body = z.object({ ids: z.array(z.string()).min(1).max(50), mode: z.enum(["deep", "refresh"]).default("deep") });

/** Queue deep enrichment for several businesses (≈5 Tavily credits each). */
export const POST = handle(async (req: Request) => {
  const { ids, mode } = Body.parse(await req.json());
  const jobIds = [];
  for (const id of ids) {
    jobIds.push(
      await enqueue(
        mode === "refresh" ? "refresh_profile" : "deep_enrich",
        { businessId: id, force: mode === "deep", ref: id },
        { dedupeKey: `deep:${id}` },
      ),
    );
  }
  return Response.json({ jobIds });
});
