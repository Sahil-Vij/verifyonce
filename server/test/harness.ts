import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppOptions } from "../src/app.ts";
import { loadDirectory, type Directory } from "../src/platform/directory.ts";
import { generateSigningKeys, loadSigningKeys, type SigningKeys } from "../src/platform/keys.ts";
import { createSender, type Sender } from "../src/platform/signing.ts";
import { seedStaff } from "../src/orgs/staff.ts";
import { seedSource } from "../src/sources/seed/people.ts";
import { createTestEnv, type TestEnv } from "./db.ts";

export const TEST_AUTH = { jwtSecret: "test-secret-".padEnd(40, "x"), secureCookies: false };

export type TestApp = {
  url: string;
  env: TestEnv;
  keys: SigningKeys;
  directory: Directory;
  send: Sender;
  /** Lets a test move the server's clock. */
  clock: { now: number | null };
  close: () => Promise<void>;
};

/** The whole app on a random port, with fresh schemas and fresh keys, reached over real HTTP. */
export async function startTestApp(extend?: AppOptions["extend"]): Promise<TestApp> {
  const env = await createTestEnv();
  for (const roleId of ["src_income_tax", "src_address", "src_bank"] as const) await seedSource(env.pools[roleId], roleId);
  const keys = await loadSigningKeys(await generateSigningKeys());
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const directory = loadDirectory(url);
  for (const org of directory.participants.filter((p) => p.kind === "org")) await seedStaff(env.pools[org.roleId], org);
  const clock: TestApp["clock"] = { now: null };
  const now = () => clock.now ?? Date.now();
  server.on("request", createApp({ pools: env.pools, directory, keys, now, extend, auth: TEST_AUTH }));
  return {
    url,
    env,
    keys,
    directory,
    send: createSender(directory, keys),
    clock,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await env.drop();
    },
  };
}

let people = 0;

/** Signs up a fresh person and returns their access token. */
export async function signUpPerson(app: TestApp, handle = `person${++people}${Date.now() % 1000}`): Promise<string> {
  const res = await fetch(`${app.url}/cm/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: `${handle}@example.com`, password: "password-123", handle }),
  });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${await res.text()}`);
  return (await res.json()).accessToken;
}
