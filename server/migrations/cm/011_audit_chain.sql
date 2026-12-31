-- Each audit entry stores a hash of itself and of the entry before it, so changing or removing one
-- breaks every hash after it. The database does this itself, so no code path can skip it.

-- One spelling of an entry as bytes. The time goes in as microseconds, because its text depends on the time zone.
CREATE FUNCTION audit_hash(
  prev BYTEA, id BIGINT, at TIMESTAMPTZ, person_id BIGINT, consent_id TEXT, actor TEXT, action TEXT, detail JSONB
) RETURNS BYTEA LANGUAGE sql IMMUTABLE AS $$
  SELECT sha256(prev || convert_to(
    jsonb_build_array(id, (extract(epoch FROM at) * 1000000)::bigint, person_id, consent_id, actor, action, detail)::text,
    'UTF8'))
$$;

-- What the first entry points back to: 32 zero bytes.
CREATE FUNCTION audit_genesis() RETURNS BYTEA LANGUAGE sql IMMUTABLE AS $$
  SELECT decode(repeat('00', 32), 'hex')
$$;

ALTER TABLE audit_log ADD COLUMN prev_hash BYTEA, ADD COLUMN hash BYTEA;

-- Entries written before this migration join the chain in id order.
DO $$
DECLARE
  entry audit_log;
  last BYTEA := audit_genesis();
BEGIN
  FOR entry IN SELECT * FROM audit_log ORDER BY id LOOP
    UPDATE audit_log a
       SET prev_hash = last,
           hash = audit_hash(last, a.id, a.at, a.person_id, a.consent_id, a.actor, a.action, a.detail)
     WHERE a.id = entry.id
     RETURNING a.hash INTO last;
  END LOOP;
END $$;

ALTER TABLE audit_log ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- Writers take turns until they commit. The id is picked after the wait, so id order is chain order.
ALTER TABLE audit_log ALTER COLUMN id DROP DEFAULT;
CREATE FUNCTION audit_chain() RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cm.audit_log'));
  NEW.id := nextval('audit_log_id_seq');
  NEW.prev_hash := coalesce((SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1), audit_genesis());
  NEW.hash := audit_hash(NEW.prev_hash, NEW.id, NEW.at, NEW.person_id, NEW.consent_id, NEW.actor, NEW.action, NEW.detail);
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_chain();

-- The app may only add and read. The trigger also stops the admin from changing an entry by accident.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM vo_cm;
CREATE FUNCTION audit_append_only() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_append_only();
