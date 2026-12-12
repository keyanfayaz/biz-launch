/**
 * Adds Biz Launch, the demo's default business, if it isn't in the database yet. The worker also does this on start.
 * With --reset, puts its description, categories and tags back to the owners' version in src/lib/demo-business.ts.
 */
import { ensureDemoBusiness, resetDemoProfile } from "@/lib/demo-business";

if (process.argv.includes("--reset")) {
  if (await ensureDemoBusiness()) console.log("Added Biz Launch");
  else {
    await resetDemoProfile();
    console.log("Reset Biz Launch's profile");
  }
} else {
  console.log((await ensureDemoBusiness()) ? "Added Biz Launch" : "Biz Launch already exists");
}
process.exit(0);
