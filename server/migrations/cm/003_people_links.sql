-- Password columns arrive with sign-in.
CREATE TABLE people (
  id         BIGSERIAL PRIMARY KEY,
  handle     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX people_handle_lower ON people (lower(handle));

-- A link start the person hasn't confirmed yet. Ties the source's attempt to the person who began it.
-- Holds no identifier: the consent manager forwards it to the source and forgets it.
CREATE TABLE link_attempts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id         BIGINT NOT NULL REFERENCES people (id),
  source_id         TEXT NOT NULL,
  source_attempt_id TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A confirmed link: the opaque reference the source issued, and a masked hint for display.
CREATE TABLE links (
  id          BIGSERIAL PRIMARY KEY,
  person_id   BIGINT NOT NULL REFERENCES people (id),
  source_id   TEXT NOT NULL,
  link_ref    TEXT NOT NULL UNIQUE,
  hint        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  unlinked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX links_one_active_per_source ON links (person_id, source_id) WHERE unlinked_at IS NULL;
