export type Config = {
  port: number;
  databaseUrl: string;
  /** Empty in production. Lets a scratch database hold several copies of the schemas. */
  schemaPrefix: string;
  /** The base URL participants use to reach each other, e.g. https://verifyonce.example. */
  publicUrl: string;
  /** Signs people's and staff's access tokens. Checked when the server starts, not by the migrate CLI. */
  jwtSecret: string;
  secureCookies: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const port = Number(env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT "${env.PORT}" is not a port number`);
  const publicUrl = env.PUBLIC_URL ?? `http://localhost:${port}`;
  if (!/^https?:\/\//.test(publicUrl)) throw new Error(`PUBLIC_URL "${publicUrl}" must start with http:// or https://`);
  return {
    port,
    databaseUrl,
    schemaPrefix: env.SCHEMA_PREFIX ?? "",
    publicUrl,
    jwtSecret: env.JWT_SECRET ?? "",
    secureCookies: env.NODE_ENV === "production",
  };
}
