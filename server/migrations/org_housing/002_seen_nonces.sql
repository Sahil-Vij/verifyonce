-- Nonces from signed requests this participant accepted recently. A repeat means a replay.
-- Rows older than the allowed clock skew can go: a request that old is refused anyway.
CREATE TABLE seen_nonces (
  nonce   TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX seen_nonces_seen_at ON seen_nonces (seen_at);
