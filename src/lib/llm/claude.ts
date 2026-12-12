import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { config } from "@/lib/config";
import { assertBudget, claudeCostUsd, logUsage } from "@/lib/usage";

export const MODELS = {
  /** Bulk tagging/extraction (one call per business). */
  tagging: "claude-sonnet-5-5",
  /** Insight generation across businesses. */
  insights: "claude-opus-5-5",
} as const;

/** Server-side refusal fallbacks: the API reroutes a declined request inside the same call. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  const key = config().claudeApiKey;
  if (!key) throw new Error("No Claude API key: set CLAUDE_API_KEY (or ANTHROPIC_API_KEY) in .env");
  client ??= new Anthropic({ apiKey: key });
  return client;
}

export class ClaudeOutputError extends Error {
  constructor(
    message: string,
    public stopReason: string | null,
  ) {
    super(message);
    this.name = "ClaudeOutputError";
  }
}

export type StructuredCall<S extends z.ZodType> = {
  model: string;
  /** Stable instructions; cached across calls, so keep volatile data out of it. */
  system: string;
  /** Per-call content (evidence, profiles, …). */
  user: string;
  schema: S;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens?: number;
  /** Stream the response (use for long outputs or Opus). */
  stream?: boolean;
  /** Worst-case cost in USD, checked against the monthly cap before calling. */
  budgetUsd: number;
  operation: string;
  ref?: string;
};

/** One Claude call that returns schema-validated JSON. */
export async function structured<S extends z.ZodType>(c: StructuredCall<S>): Promise<z.infer<S>> {
  await assertBudget("claude", c.budgetUsd);

  const params = {
    model: c.model,
    max_tokens: c.maxTokens ?? (c.stream ? 64_000 : 16_000),
    betas: [FALLBACK_BETA],
    fallbacks: "default" as const,
    system: [{ type: "text" as const, text: c.system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: c.user }],
    output_config: {
      effort: c.effort ?? "medium",
      format: betaZodOutputFormat(c.schema),
    },
  };

  const msg = c.stream
    ? await anthropic().beta.messages.stream(params).finalMessage()
    : await anthropic().beta.messages.parse(params);

  const u = msg.usage;
  const usage = {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
  await logUsage({
    provider: "claude",
    operation: c.operation,
    model: msg.model,
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    costUsd: claudeCostUsd(msg.model, usage),
    ref: c.ref,
  });

  if (msg.stop_reason === "refusal") {
    throw new ClaudeOutputError(
      `Claude declined (${msg.stop_details?.category ?? "unspecified"})`,
      msg.stop_reason,
    );
  }
  if (msg.stop_reason === "max_tokens") {
    throw new ClaudeOutputError("Claude ran out of output tokens; raise maxTokens", msg.stop_reason);
  }
  if (msg.parsed_output == null) {
    throw new ClaudeOutputError("Claude's output did not match the schema", msg.stop_reason);
  }
  return msg.parsed_output as z.infer<S>;
}
