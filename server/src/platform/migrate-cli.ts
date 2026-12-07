import { loadConfig } from "../config.ts";
import { bootstrapRoles, migrateAll } from "./db.ts";
import { createPool } from "./pool.ts";

const config = loadConfig();
const admin = createPool(config.databaseUrl);
try {
  await bootstrapRoles(admin, config.schemaPrefix);
  const ran = await migrateAll(admin, config.schemaPrefix);
  const applied = Object.entries(ran).flatMap(([role, names]) => names.map((n) => `${role}/${n}`));
  console.log(applied.length ? `Applied ${applied.join(", ")}` : "Nothing to migrate");
} finally {
  await admin.end();
}
