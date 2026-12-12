import { runAnalysis } from "@/lib/analysis/run";
import { ensureDemoBusiness } from "@/lib/demo-business";
import { discoverArea } from "@/lib/discovery";
import { deepEnrich } from "@/lib/enrich/profile";
import type { ClaimedJob } from "@/lib/jobs";
import { refreshGoogleCoords, setupBusiness, type SetupInput } from "@/lib/my-business";

export type JobHandler = (
  payload: Record<string, unknown>,
  job: ClaimedJob,
) => Promise<Record<string, unknown> | void>;

const asRecord = (x: unknown) => x as Record<string, unknown>;

/** Job type → handler. Each pipeline step registers its handler here. */
export const handlers: Record<string, JobHandler> = {
  setup_business: async (p) => asRecord(await setupBusiness(p as unknown as SetupInput)),
  discover_area: async (p) =>
    asRecord(
      await discoverArea(String(p.areaId), {
        googleQueries: Array.isArray(p.googleQueries) ? (p.googleQueries as string[]) : undefined,
        web: p.web ? (p.web as { city: string; categories: string[] }) : undefined,
      }),
    ),
  deep_enrich: async (p) =>
    asRecord(await deepEnrich(String(p.businessId), { force: Boolean(p.force), ref: p.ref ? String(p.ref) : undefined })),
  refresh_profile: async (p) => asRecord(await deepEnrich(String(p.businessId), { force: false })),
  run_analysis: async (p) => runAnalysis(String(p.analysisId)),
};

/** Housekeeping run when the worker starts and every 6 hours. */
export async function startupMaintenance(): Promise<void> {
  if (await ensureDemoBusiness()) console.log("[maintenance] added Biz Launch, the default demo business");
  const r = await refreshGoogleCoords();
  if (r.refreshed || r.replaced || r.failed) console.log("[maintenance] google coords", r);
}
