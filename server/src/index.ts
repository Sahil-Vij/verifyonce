import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { bootstrapRoles, createRolePools, migrateAll } from "./platform/db.ts";
import { createPool } from "./platform/pool.ts";

const config = loadConfig();

// Migrate on start-up: the free hosts this targets have no separate release step.
const admin = createPool(config.databaseUrl);
await bootstrapRoles(admin, config.schemaPrefix);
await migrateAll(admin, config.schemaPrefix);
await admin.end();

const pools = createRolePools(config.databaseUrl, config.schemaPrefix);
const server = createApp({ pools }).listen(config.port, () => {
  console.log(`verifyonce listening on http://localhost:${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void Promise.all(Object.values(pools).map((p) => p.end())).then(() => process.exit(0));
  });
}
