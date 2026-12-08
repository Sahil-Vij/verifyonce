ALTER TABLE people
  ADD COLUMN email TEXT NOT NULL,
  ADD COLUMN password_hash TEXT NOT NULL;
CREATE UNIQUE INDEX people_email_lower ON people (lower(email));

CREATE TABLE refresh_tokens (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES people (id),
  family_id   UUID NOT NULL,
  token_hash  BYTEA NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  replaced_at TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ
);
CREATE INDEX refresh_tokens_family ON refresh_tokens (family_id);
