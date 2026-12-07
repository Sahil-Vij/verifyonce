import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// The consent manager, the sources and the orgs stand in for separate companies. They may share
// plumbing from platform/, but must reach each other over HTTP, never by importing each other's code.
const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const ROLE_FOLDERS = ["cm", "sources", "orgs"];
const IMPORT = /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : path.endsWith(".ts") ? [path] : [];
  });
}

test("no role imports another role", () => {
  const offences: string[] = [];
  for (const folder of ROLE_FOLDERS) {
    for (const file of filesUnder(join(SRC, folder))) {
      for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) {
        const spec = match[1] ?? match[2]!;
        if (!spec.startsWith(".")) continue;
        const target = relative(SRC, join(file, "..", spec)).split(sep)[0];
        if (target && ROLE_FOLDERS.includes(target) && target !== folder) {
          offences.push(`${relative(SRC, file)} imports ${spec}`);
        }
      }
    }
  }
  assert.deepEqual(offences, []);
});
