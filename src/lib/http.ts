import { z } from "zod";
import { BudgetExceededError } from "./usage";

/** Wraps a route handler: Zod errors → 400, budget → 402, anything else → 500 with the message. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return Response.json({ error: "Invalid request", issues: err.issues }, { status: 400 });
      }
      if (err instanceof BudgetExceededError) {
        return Response.json({ error: err.message }, { status: 402 });
      }
      if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
      console.error(err);
      return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
  };
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const num = (v: string | null, d?: number) => (v == null || v === "" ? d : Number(v));
export const bool = (v: string | null, d = false) => (v == null ? d : v === "1" || v === "true");
