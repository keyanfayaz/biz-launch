import { connection } from "next/server";
import { handle } from "@/lib/http";
import { tavilyAccount } from "@/lib/tavily";
import { caps, monthUsage } from "@/lib/usage";

export const GET = handle(async () => {
  await connection();
  const [month, account] = await Promise.all([monthUsage(), tavilyAccount().catch(() => null)]);
  return Response.json({ month, caps: caps(), tavilyAccount: account });
});
