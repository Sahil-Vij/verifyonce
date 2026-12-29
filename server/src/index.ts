import { createApp } from "./app.ts";
import { sweepExpired } from "./cm/expiry.ts";
import { deliverDue } from "./cm/outbox.ts";
import { loadConfig } from "./config.ts";
import { bootstrapRoles, createRolePools, migrateAll } from "./platform/db.ts";
import { loadDirectory } from "./platform/directory.ts";
import { loadSigningKeys } from "./platform/keys.ts";
import { createPool } from "./platform/pool.ts";
import { createSender } from "./platform/signing.ts";
import { seedStaff } from "./orgs/staff.ts";
import { seedSource } from "./sources/seed/people.ts";

const config = loadConfig();
if (config.jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters. `npm run keys` adds one to .env");
}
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
for (const org of directory.participants.filter((p) => p.kind === "org")) await seedStaff(pools[org.roleId], org);
await sweepExpired(pools.cm, new Date());
const server = createApp({ pools, directory, keys, auth: { jwtSecret: config.jwtSecret, secureCookies: config.secureCookies } }).listen(config.port, () => {
  console.log(`verifyonce listening on http://localhost:${config.port}`);
  // Anything left over from before the restart. The orgs are in this process too, so wait until it listens.
  deliverDue({ pool: pools.cm, directory, send: createSender(directory, keys, 2000) }, new Date()).catch((err) => console.error("outbox delivery failed", err));
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void Promise.all(Object.values(pools).map((p) => p.end())).then(() => process.exit(0));
  });
}
