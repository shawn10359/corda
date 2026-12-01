-- SHA-256 of the build's Idempotency-Key, hex; NULL on migrated rows.
ALTER TABLE deposit_acknowledgement
    ADD COLUMN request_guard TEXT CHECK (request_guard ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX deposit_acknowledgement_did_request_guard
    ON deposit_acknowledgement (did, request_guard) WHERE request_guard IS NOT NULL;
