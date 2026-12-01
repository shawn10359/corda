-- A deposit build retried with the same Idempotency-Key replaces the retry fields of its
-- signature row. Narrows V1's "signatures are append-only": the identity columns (did,
-- vault, wallet, proposal_id, proposal_pda, amount_atomic, source) stay immutable.
GRANT UPDATE (typed_name, subject_type, wording_version, document_set_id, documents, submit_by, signed_at)
    ON subscription_signature TO records_investor;
