/**
 * Recomputes NAICS codes for map-data-only (light) businesses after the category table changes.
 * Deep profiles keep the code Claude chose from the evidence. Dry run unless --apply is passed.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses } from "@/db/schema";
import { naicsFor } from "@/lib/taxonomy/categories";

const apply = process.argv.includes("--apply");
const rows = await db.select().from(businesses).where(eq(businesses.profileTier, "light"));
const changes = new Map<string, number>();
let n = 0;
for (const b of rows) {
  const next = naicsFor(b.primaryCategory, b.categories[0], b.categories);
  if (!next || next === b.naics) continue;
  const key = `${b.naics} -> ${next} (${b.categories.at(-1)})`;
  changes.set(key, (changes.get(key) ?? 0) + 1);
  n++;
  if (apply) await db.update(businesses).set({ naics: next }).where(eq(businesses.id, b.id));
}
for (const [k, v] of [...changes].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
console.log(`${apply ? "updated" : "would update"} ${n} of ${rows.length} light businesses`);
