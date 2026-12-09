import { vi } from "vitest";

export type Reply = [status: number, body?: unknown];
type Handler = (body: any, url: URL) => Reply;

/**
 * Replaces fetch with canned replies keyed by "METHOD /path" (query string ignored).
 * Returns the list of calls so a test can check what was sent.
 */
export function stubFetch(routes: Record<string, Reply | Handler>) {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "http://localhost");
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname, body });
      const route = routes[`${method} ${url.pathname}`];
      const [status, json] = route === undefined ? [404, { error: "not_found" }] : typeof route === "function" ? route(body, url) : route;
      return new Response(json === undefined ? null : JSON.stringify(json), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

/** Replies that make the person app think someone is signed in. */
export const SIGNED_IN = {
  "POST /cm/api/auth/refresh": [200, { accessToken: "token-1" }],
  "GET /cm/api/me": [200, { id: "1", email: "asha@example.com", handle: "asha" }],
} satisfies Record<string, Reply>;
