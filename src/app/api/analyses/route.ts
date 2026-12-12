import { desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { analyses, businesses } from "@/db/schema";
import { createAnalysis } from "@/lib/analysis/run";
import { handle } from "@/lib/http";

export const GET = handle(async () => {
  await connection();
  const rows = await db
    .select({
      id: analyses.id,
      type: analyses.type,
      status: analyses.status,
      progress: analyses.progress,
      params: analyses.params,
      createdAt: analyses.createdAt,
      baseBusinessId: analyses.baseBusinessId,
      baseName: businesses.name,
    })
    .from(analyses)
    .innerJoin(businesses, eq(businesses.id, analyses.baseBusinessId))
    .orderBy(desc(analyses.createdAt))
    .limit(30);
  return Response.json({ analyses: rows });
});

const Band = z.enum(["lt1m", "1to5m", "5to10m", "10to50m", "gt50m"]);
const Body = z.object({
  type: z.enum(["competitors", "industry", "opportunity"]),
  baseBusinessId: z.string(),
  params: z.object({
    radiusM: z.number().min(400).max(40_234),
    maxRevenueBand: Band.nullish(),
    includeUnknownRevenue: z.boolean().default(true),
    topN: z.number().int().min(1).max(20).default(8),
    selectedBusinessIds: z.array(z.string()).max(10).optional(),
  }),
});

export const POST = handle(async (req: Request) => {
  const b = Body.parse(await req.json());
  const id = await createAnalysis(b.type, b.baseBusinessId, { ...b.params, maxRevenueBand: b.params.maxRevenueBand ?? null });
  return Response.json({ id });
});
