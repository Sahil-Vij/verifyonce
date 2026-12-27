-- For the sweep that marks overdue consents as expired: it only ever looks at active ones.
CREATE INDEX consents_active_expiry ON consents (consent_expiry) WHERE status = 'ACTIVE';
