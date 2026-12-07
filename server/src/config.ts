export type Config = {
  port: number;
  databaseUrl: string;
  /** Empty in production. Lets a scratch database hold several copies of the schemas. */
  schemaPrefix: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const port = Number(env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT "${env.PORT}" is not a port number`);
  return { port, databaseUrl, schemaPrefix: env.SCHEMA_PREFIX ?? "" };
}
