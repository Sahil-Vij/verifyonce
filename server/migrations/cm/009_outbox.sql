-- News for organisations about their consents. Each row is written in the same transaction as the
-- change it describes, so a change can't be saved without its notification, or the other way round.
CREATE TABLE outbox (
  id              BIGSERIAL PRIMARY KEY,
  org_id          TEXT NOT NULL,
  type            TEXT NOT NULL,
  request_id      TEXT NOT NULL REFERENCES consent_requests (id),
  consent_id      TEXT REFERENCES consents (id),
  created_at      TIMESTAMPTZ NOT NULL,
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL,
  delivered_at    TIMESTAMPTZ
);
CREATE INDEX outbox_due ON outbox (next_attempt_at) WHERE delivered_at IS NULL;
