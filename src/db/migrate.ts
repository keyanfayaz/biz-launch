import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { db, dbReady } from "./client";

export async function runMigrations(): Promise<void> {
  await dbReady();
  await migrate(db, { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
}

// Run directly: `npm run db:migrate`
if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrations()
    .then(() => {
      console.log("Migrations applied.");
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
