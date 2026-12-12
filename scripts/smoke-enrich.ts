/**
 * Live deep-enrichment check for one business (≈5 Tavily credits, ≈$0.05 Claude):
 *   npm run smoke:enrich -- --name="Caffe Medici"      (or --id=<business id>)
 */
import { parseArgs } from "node:util";
import { eq, like } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, profiles } from "@/db/schema";
import { deepEnrich } from "@/lib/enrich/profile";
import { tagsFor } from "@/lib/taxonomy/tags";
import { usageForRef } from "@/lib/usage";

const { values } = parseArgs({ options: { id: { type: "string" }, name: { type: "string" }, force: { type: "boolean" } } });
let id = values.id;
if (!id && values.name) {
  const [b] = await db.select({ id: businesses.id }).from(businesses).where(like(businesses.name, values.name)).limit(1);
  id = b?.id;
}
if (!id) throw new Error("Pass --id or --name of a business already in the DB (run smoke:discover first)");

const t0 = Date.now();
const ref = `smoke:${id}`;
const r = await deepEnrich(id, { force: values.force, ref });
console.log("result:", JSON.stringify(r, null, 2));
const [p] = await db.select().from(profiles).where(eq(profiles.businessId, id));
console.log("profile:", JSON.stringify(p, null, 2));
const t = (await tagsFor(db, [id])).get(id) ?? [];
console.log("tags:", t.map((x) => `${x.facet}:${x.slug}(${x.tier})`).join(", "));
console.log("usage:", JSON.stringify(await usageForRef(ref)), `took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
