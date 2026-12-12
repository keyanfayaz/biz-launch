/**
 * Prints this month's API usage and the cost of the most recent analysis:
 *   npx tsx --env-file=.env scripts/usage-report.ts
 */
import { desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { analyses, apiUsage } from "@/db/schema";
import { monthUsage, usageForRef } from "@/lib/usage";

const [a] = await db.select().from(analyses).orderBy(desc(analyses.createdAt)).limit(1);
if (a) {
  console.log(`latest analysis ${a.id} (${a.type}, ${a.status})`);
  console.log("  usage:", await usageForRef(a.id));
  const rows = await db.select().from(apiUsage).where(eq(apiUsage.ref, a.id));
  for (const u of rows.filter((r) => r.provider === "claude")) {
    console.log(
      `  ${u.operation} ${u.model} in=${u.inputTokens} out=${u.outputTokens} cacheRead=${u.cacheReadTokens} cost=${u.costUsd.toFixed(3)} USD`,
    );
  }
}
console.log("this month:", await monthUsage());
process.exit(0);
