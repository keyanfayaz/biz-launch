import { connection } from "next/server";
import { handle } from "@/lib/http";
import { activeJobs } from "@/lib/queries";

export const GET = handle(async (req: Request) => {
  await connection();
  const types = new URL(req.url).searchParams.get("types");
  return Response.json({ jobs: await activeJobs(types ? types.split(",") : undefined) });
});
