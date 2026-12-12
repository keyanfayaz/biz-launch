import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Never touch real keys or the real database from tests.
const dir = mkdtempSync(path.join(os.tmpdir(), "lbi-test-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.TAVILY_API_KEY = "test-not-a-real-key";
delete process.env.CLAUDE_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GOOGLE_PLACES_API_KEY;
process.env.TAVILY_MONTHLY_CREDIT_CAP = "10";
process.env.CLAUDE_MONTHLY_USD_CAP = "1";
process.env.GOOGLE_MONTHLY_CALL_CAP = "5";
