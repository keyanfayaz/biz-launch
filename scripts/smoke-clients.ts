/**
 * Smallest live check of both APIs: one basic Tavily search (1 credit) and one short Claude call.
 * Run: npx tsx --env-file=.env scripts/smoke-clients.ts
 */
import { z } from "zod";
import { runMigrations } from "@/db/migrate";
import { MODELS, structured } from "@/lib/llm/claude";
import { tavilyAccount, tvSearch } from "@/lib/tavily";
import { monthUsage } from "@/lib/usage";

await runMigrations();

const hits = await tvSearch("independent coffee roaster Austin Texas", { maxResults: 3, ref: "smoke" });
console.log("Tavily hits:", hits.map((h) => `${h.publishedDate ?? "?"} ${h.url}`));

const out = await structured({
  model: MODELS.tagging,
  system: "You classify businesses. Answer only from the text given.",
  user: `Business snippets:\n${hits.map((h) => `- ${h.title}: ${h.content.slice(0, 300)}`).join("\n")}`,
  schema: z.object({ businessNames: z.array(z.string()), industry: z.string() }),
  effort: "low",
  maxTokens: 2000,
  budgetUsd: 0.05,
  operation: "smoke",
  ref: "smoke",
});
console.log("Claude:", out);
console.log("Month usage:", await monthUsage());
console.log("Tavily account:", await tavilyAccount());
process.exit(0);
