import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { jobs } from "@/db/schema";
import { handle } from "@/lib/http";

export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await connection();
  const { id } = await ctx.params;
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ job });
});
