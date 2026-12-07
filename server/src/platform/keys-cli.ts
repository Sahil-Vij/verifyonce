// Adds a signing key for every participant that doesn't have one yet to ../.env (or the file given).
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { generateSigningKeys } from "./keys.ts";

const file = process.argv[2] ?? new URL("../../../.env", import.meta.url);
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
const fresh = await generateSigningKeys();
const missing = Object.entries(fresh).filter(([name]) => !new RegExp(`^${name}=`, "m").test(current));
if (missing.length === 0) {
  console.log("Every participant already has a key");
} else {
  const lines = missing.map(([name, value]) => `${name}='${value}'`).join("\n");
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}${lines}\n`);
  console.log(`Added ${missing.map(([name]) => name).join(", ")}`);
}
