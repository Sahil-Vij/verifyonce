import type pg from "pg";

export type AuditEntry = {
  personId: bigint;
  consentId?: string;
  /** The participant id that acted, or "person". Expiry is recorded as "cm". */
  actor: string;
  action: "FETCH_GRANTED" | "CONSENT_REVOKED" | "CONSENT_EXPIRED";
  detail: Record<string, unknown>;
};

/** Records an event in the caller's transaction, so it's written exactly when the change it describes is. */
export async function writeAudit(client: pg.PoolClient, entry: AuditEntry): Promise<void> {
  await client.query(
    "INSERT INTO audit_log (person_id, consent_id, actor, action, detail) VALUES ($1, $2, $3, $4, $5)",
    [entry.personId, entry.consentId ?? null, entry.actor, entry.action, JSON.stringify(entry.detail)],
  );
}
