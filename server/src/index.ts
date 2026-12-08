import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { bootstrapRoles, createRolePools, migrateAll } from "./platform/db.ts";
import { loadDirectory } from "./platform/directory.ts";
import { loadSigningKeys } from "./platform/keys.ts";
import { createPool } from "./platform/pool.ts";
import { seedSource } from "./sources/seed/people.ts";

const config = loadConfig();
const keys = await loadSigningKeys(process.env);

// Migrate on start-up: the free hosts this targets have no separate release step.
const admin = createPool(config.databaseUrl);
await bootstrapRoles(admin, config.schemaPrefix);
await migrateAll(admin, config.schemaPrefix);
await admin.end();

const pools = createRolePools(config.databaseUrl, config.schemaPrefix);
// The simulated sources need their fake people before anyone can link to them.
for (const roleId of ["src_income_tax", "src_address", "src_bank"] as const) await seedSource(pools[roleId], roleId);
const directory = loadDirectory(config.publicUrl);
const server = createApp({ pools, directory, keys }).listen(config.port, () => {
  console.log(`verifyonce listening on http://localhost:${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void Promise.all(Object.values(pools).map((p) => p.end())).then(() => process.exit(0));
  });
}
