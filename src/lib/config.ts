import { z } from "zod";

/**
 * Server-side configuration, validated once. Next.js loads `.env` automatically;
 * the worker and scripts load it with `tsx --env-file=.env`.
 */
const EnvSchema = z.object({
  TAVILY_API_KEY: z.string().min(1, "TAVILY_API_KEY is missing from .env"),
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_API_KEY: z.string().optional(),
  GOOGLE_PLACES_API_KEY: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: z.string().optional(),
  DATABASE_URL: z.string().default("file:data/app.db"),

  // Monthly spending caps (the budget guard refuses work past these).
  TAVILY_MONTHLY_CREDIT_CAP: z.coerce.number().default(900),
  CLAUDE_MONTHLY_USD_CAP: z.coerce.number().default(20),
  GOOGLE_MONTHLY_CALL_CAP: z.coerce.number().default(900),

  // Pipeline knobs.
  DEEP_ENRICH_TOP_N: z.coerce.number().int().positive().default(8),
  TAVILY_LOOKBACK_YEARS: z.coerce.number().positive().default(3),
  HTTP_USER_AGENT: z
    .string()
    .default("local-biz-intel/0.1 (local demo; contact via repository owner)"),
});

export type AppConfig = z.infer<typeof EnvSchema> & { claudeApiKey: string | undefined };

let cached: AppConfig | undefined;

export function config(): AppConfig {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  cached = {
    ...parsed.data,
    // The project's .env names the key CLAUDE_API_KEY; the SDK's default is ANTHROPIC_API_KEY.
    claudeApiKey: parsed.data.ANTHROPIC_API_KEY || parsed.data.CLAUDE_API_KEY,
  };
  return cached;
}

export function googleEnabled(): boolean {
  return Boolean(config().GOOGLE_PLACES_API_KEY);
}
