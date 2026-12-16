-- Facts received under a consent, decrypted. delete_after is the dataLife the person agreed to.
CREATE TABLE received (
  id           BIGSERIAL PRIMARY KEY,
  consent_id   TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  item_index   INT NOT NULL,
  source_id    TEXT NOT NULL,
  fact_type    TEXT NOT NULL,
  data         JSONB NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL,
  delete_after TIMESTAMPTZ NOT NULL,
  UNIQUE (session_id, item_index)
);
CREATE INDEX received_consent ON received (consent_id, received_at DESC);
CREATE INDEX received_delete_after ON received (delete_after);
