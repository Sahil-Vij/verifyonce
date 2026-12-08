import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppOptions } from "../src/app.ts";
import { loadDirectory, type Directory } from "../src/platform/directory.ts";
import { generateSigningKeys, loadSigningKeys, type SigningKeys } from "../src/platform/keys.ts";
import { createSender, type Sender } from "../src/platform/signing.ts";
import { seedSource } from "../src/sources/seed/people.ts";
import { createTestEnv, type TestEnv } from "./db.ts";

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
  const clock: TestApp["clock"] = { now: null };
  const now = () => clock.now ?? Date.now();
  server.on("request", createApp({ pools: env.pools, directory, keys, now, extend, testPersonHeader: true }));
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
