// Talks to the server. Each party has its own sign-in (the consent manager at /cm/api, each org at
// /orgs/<id>/api), so each gets its own client: its own in-memory access token, and a refresh cookie
// the browser only sends to that party's /api/auth.

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export type ApiClient = ReturnType<typeof createApi>;

export function createApi(base: string) {
  let accessToken: string | null = null;
  // Several requests can hit an expired token at once; they share one refresh, because each
  // refresh rotates the cookie and a second one with the old cookie would revoke the session.
  let refreshing: Promise<boolean> | null = null;

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
    if (init.body) headers.set("content-type", "application/json");
    return fetch(`${base}${path}`, { ...init, headers });
  }

  function refresh(): Promise<boolean> {
    refreshing ??= (async () => {
      try {
        const res = await fetch(`${base}/auth/refresh`, { method: "POST" });
        if (!res.ok) return false;
        accessToken = (await res.json()).accessToken;
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  /** Sends a request and returns its JSON. Retries once with a fresh token if the old one expired. */
  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res = await send(path, init);
    if (res.status === 401 && accessToken && (await refresh())) res = await send(path, init);
    const body = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body.error ?? "request_failed");
    return body as T;
  }

  return {
    api,
    refresh,
    setAccessToken: (token: string | null) => {
      accessToken = token;
    },
    signOut: async () => {
      await fetch(`${base}/auth/logout`, { method: "POST" }).catch(() => {});
      accessToken = null;
    },
  };
}

/** The person's client, for the consent manager. */
export const personApi = createApi("/cm/api");

export type Person = { id: string; email: string; handle: string };
export type Link = { id: string; sourceId: string; sourceName: string; hint: string; linkedAt?: string };

/** The simulated sources a person can link. Their public about pages list the demo identifiers. */
export const SOURCES = [
  { id: "src:income-tax", slug: "income-tax", name: "Income Tax Department", gives: "Annual income", example: "FAKEP1234F" },
  { id: "src:address-registry", slug: "address-registry", name: "Address Registry", gives: "Address and identity", example: "ADDR-0001" },
  { id: "src:bank", slug: "bank", name: "Bank", gives: "Balance and transactions", example: "ACCT-90000001" },
] as const;

/** One client per org portal, each with its own staff sign-in. */
const orgClients = new Map<string, ApiClient>();
export function orgApi(slug: string): ApiClient {
  let client = orgClients.get(slug);
  if (!client) {
    client = createApi(`/orgs/${slug}/api`);
    orgClients.set(slug, client);
  }
  return client;
}

export const ORGS = [
  { slug: "housing-scheme", name: "State Housing Scheme" },
  { slug: "quicklend", name: "QuickLend" },
] as const;

export type RequestSummary = {
  id: string;
  orgId: string;
  orgName: string;
  purpose: { code: string; text: string };
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdAt: string;
};

export type Consent = {
  id: string;
  requestId: string;
  orgId: string;
  orgName: string;
  purpose: { code: string; text: string };
  status: "ACTIVE" | "REVOKED" | "EXPIRED" | "EXHAUSTED";
  items: Array<{ factType: string; label: string; fields: Array<{ name: string; label: string }> }>;
  declinedItems: Array<{ factType: string; label: string }>;
  fetchCount: number;
  maxFetches: number;
  approvedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastReceivedAt: string | null;
  deleteBy: string | null;
};

export type RequestDetail = RequestSummary & {
  fetchType: "ONETIME" | "ON_DEMAND";
  maxFetches: number;
  durationDays: number;
  dataLifeDays: number;
  dataRange: { from: string; to: string } | null;
  consentId: string | null;
  items: Array<{
    factType: string;
    label: string;
    required: boolean;
    fields: Array<{ name: string; label: string }>;
    availableFrom: string[];
    sources: Array<{ linkId: string; sourceId: string; sourceName: string; hint: string }>;
  }>;
};
