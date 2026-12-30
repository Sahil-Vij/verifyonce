-- Organisations read their own events in id order, from wherever they got to last time.
CREATE INDEX outbox_by_org ON outbox (org_id, id);
