/**
 * Live discovery check (free sources only): npm run smoke:discover -- --lat 30.25 --lng -97.75 --radius 1500
 */
import { parseArgs } from "node:util";
import { count, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { businesses, businessSources } from "@/db/schema";
import { createArea, discoverArea } from "@/lib/discovery";

const { values } = parseArgs({
  options: { lat: { type: "string" }, lng: { type: "string" }, radius: { type: "string", default: "1500" } },
});
if (!values.lat || !values.lng) throw new Error("--lat and --lng are required");

await runMigrations();
const t0 = Date.now();
const areaId = await createArea("smoke", { lat: Number(values.lat), lng: Number(values.lng) }, Number(values.radius));
const r = await discoverArea(areaId, { sources: ["overture", "osm"] });
console.log(JSON.stringify(r, null, 2));
const [{ n }] = await db.select({ n: count() }).from(businesses);
const multi = await db.select({ businessId: businessSources.businessId, n: count() }).from(businessSources).groupBy(businessSources.businessId);
console.log(`businesses in DB: ${n}; with 2+ sources: ${multi.filter((m) => m.n >= 2).length}; took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const sample = await db.select({ name: businesses.name, cat: businesses.primaryCategory, web: businesses.websiteDomain, chain: businesses.isChain }).from(businesses).where(eq(businesses.primaryCategory, "coffee_shop")).limit(12);
console.table(sample);
process.exit(0);
