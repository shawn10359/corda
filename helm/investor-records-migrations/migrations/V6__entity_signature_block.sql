-- A legal entity signs through a natural person (PROT-4121): beside the signer's typed name the
-- row keeps the investor named, the signer's title and the signer's confirmation of authority.
-- NULL and false on an individual's row, and on an entity's row signed before this version.
ALTER TABLE subscription_signature
    ADD COLUMN investor_name TEXT CHECK (length(btrim(investor_name)) BETWEEN 1 AND 256),
    ADD COLUMN signatory_title TEXT CHECK (length(btrim(signatory_title)) BETWEEN 1 AND 256),
    ADD COLUMN authority_confirmed BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT subscription_signature_entity_block CHECK (
        (investor_name IS NULL AND signatory_title IS NULL AND NOT authority_confirmed)
        OR (subject_type = 'company' AND investor_name IS NOT NULL AND signatory_title IS NOT NULL
            AND authority_confirmed)
    );

-- A build retry replaces the block with the rest of V4's retry fields.
GRANT UPDATE (investor_name, signatory_title, authority_confirmed)
    ON subscription_signature TO records_investor;
