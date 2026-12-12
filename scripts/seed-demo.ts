/** Adds Biz Launch, the demo's default business, if it isn't in the database yet. The worker also does this on start. */
import { ensureDemoBusiness } from "@/lib/demo-business";

console.log((await ensureDemoBusiness()) ? "Added Biz Launch" : "Biz Launch already exists");
process.exit(0);
