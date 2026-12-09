-- A signed consent. The artefact is what was agreed and never changes; status and fetch_count are the
-- live state that sources check before releasing anything.
CREATE TABLE consents (
  id             TEXT PRIMARY KEY,
  request_id     TEXT NOT NULL UNIQUE REFERENCES consent_requests (id),
  artefact_jws   TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  person_id      BIGINT NOT NULL REFERENCES people (id),
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED', 'EXHAUSTED')),
  consent_start  TIMESTAMPTZ NOT NULL,
  consent_expiry TIMESTAMPTZ NOT NULL,
  max_fetches    INT NOT NULL,
  fetch_count    INT NOT NULL DEFAULT 0,
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX consents_person ON consents (person_id, created_at DESC);
