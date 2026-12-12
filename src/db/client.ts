import { mkdirSync } from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { config } from "@/lib/config";
import * as schema from "./schema";

export type DB = LibSQLDatabase<typeof schema>;

type Holder = { client: Client; db: DB; ready: Promise<void> };
const g = globalThis as unknown as { __lbiDb?: Holder };

function open(): Holder {
  const url = config().DATABASE_URL;
  if (url.startsWith("file:")) {
    mkdirSync(path.dirname(path.resolve(url.slice("file:".length))), { recursive: true });
  }
  const client = createClient({ url });
  const db = drizzle(client, { schema });
  // WAL lets the web server read while the worker writes; busy_timeout waits out short write locks.
  const ready = (async () => {
    await client.execute("PRAGMA journal_mode = WAL");
    await client.execute("PRAGMA busy_timeout = 5000");
    await client.execute("PRAGMA foreign_keys = ON");
  })();
  return { client, db, ready };
}

function holder(): Holder {
  g.__lbiDb ??= open();
  return g.__lbiDb;
}

/** The Drizzle database. Await `dbReady()` once at process start. */
export const db: DB = new Proxy({} as DB, {
  get(_t, prop) {
    return Reflect.get(holder().db as object, prop);
  },
});

export function dbReady(): Promise<void> {
  return holder().ready;
}

export function rawClient(): Client {
  return holder().client;
}
