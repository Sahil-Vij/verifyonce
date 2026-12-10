-- One fetch by an org under a consent. Opening one is what counts against max_fetches.
CREATE TABLE fetch_sessions (
  id         TEXT PRIMARY KEY,
  consent_id TEXT NOT NULL REFERENCES consents (id),
  opened_at  TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX fetch_sessions_consent ON fetch_sessions (consent_id, opened_at DESC);

-- Each item can be released at most once per session.
CREATE TABLE fetch_grants (
  session_id TEXT NOT NULL REFERENCES fetch_sessions (id),
  item_index INT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (session_id, item_index)
);

-- What happened to a person's consents, for their activity page. Holds field names, never values.
CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  person_id  BIGINT NOT NULL REFERENCES people (id),
  consent_id TEXT REFERENCES consents (id),
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  detail     JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_person ON audit_log (person_id, id DESC);
CREATE INDEX audit_log_consent ON audit_log (consent_id, id);
