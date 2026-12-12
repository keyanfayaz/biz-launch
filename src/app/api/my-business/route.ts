import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { businesses } from "@/db/schema";
import { googleEnabled } from "@/lib/config";
import { handle } from "@/lib/http";
import { enqueue } from "@/lib/jobs";
import { myBusinesses } from "@/lib/my-business";
import { activeJobs } from "@/lib/queries";

export const GET = handle(async () => {
  await connection();
  const [list, jobs] = await Promise.all([myBusinesses(), activeJobs(["setup_business"])]);
  return Response.json({ businesses: list, setupJobs: jobs, googleEnabled: googleEnabled() });
});

const SetupBody = z.object({
  placeId: z.string().optional(),
  businessId: z.string().optional(),
  name: z.string().min(1).max(200),
  address: z.string().max(300).nullish(),
  website: z.string().url().max(300).nullish().or(z.literal("")),
  category: z.string().max(100).nullish(),
  radiusM: z.number().min(400).max(40_000).default(3_219),
});

export const POST = handle(async (req: Request) => {
  const body = SetupBody.parse(await req.json());
  const jobId = await enqueue(
    "setup_business",
    { ...body, website: body.website || null },
    { dedupeKey: `setup:${body.placeId ?? body.businessId ?? body.name}`, maxAttempts: 2 },
  );
  return Response.json({ jobId });
});

export const DELETE = handle(async (req: Request) => {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return Response.json({ error: "id required" }, { status: 400 });
  await db.update(businesses).set({ isMine: false }).where(eq(businesses.id, id));
  return Response.json({ ok: true });
});
