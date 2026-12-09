-- The people this source knows, by the identifier it gives them. Seeded with fake records.
CREATE TABLE subjects (
  id          BIGSERIAL PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL
);

-- One row per fact type per subject. The fields match the catalogue.
CREATE TABLE records (
  subject_id BIGINT NOT NULL REFERENCES subjects (id),
  fact_type  TEXT NOT NULL,
  data       JSONB NOT NULL,
  PRIMARY KEY (subject_id, fact_type)
);

-- A one-time code sent to prove a person owns an identifier. Only its hash is kept.
CREATE TABLE link_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id BIGINT NOT NULL REFERENCES subjects (id),
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  used_at    TIMESTAMPTZ
);

-- What the consent manager holds instead of the identifier.
CREATE TABLE links (
  link_ref   TEXT PRIMARY KEY,
  subject_id BIGINT NOT NULL REFERENCES subjects (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

-- A log of every item released under a consent.
CREATE TABLE releases (
  id          BIGSERIAL PRIMARY KEY,
  consent_id  TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  item_index  INT NOT NULL,
  fact_type   TEXT NOT NULL,
  fields      TEXT[] NOT NULL,
  released_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE bank_transactions (
  id         BIGSERIAL PRIMARY KEY,
  subject_id BIGINT NOT NULL REFERENCES subjects (id),
  date       DATE NOT NULL,
  amount     BIGINT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('CREDIT', 'DEBIT')),
  narration  TEXT NOT NULL
);
CREATE INDEX bank_transactions_subject_date ON bank_transactions (subject_id, date);
