-- Named aliases for the Solana string types. Postgres CREATE DOMAIN defines a custom type with
-- an underlying base type and optional constraints — every column declared with the domain gets
-- the length cap automatically, and the column type documents its semantic meaning.
CREATE DOMAIN solana_signature AS VARCHAR(88);

CREATE DOMAIN solana_pubkey AS VARCHAR(44);

-- The single row is seeded by the indexer at startup with -1 (nothing processed), not by this
-- migration, so the schema and the code agree on what "no progress yet" means.
CREATE TABLE indexer_cursor (
    id SMALLINT PRIMARY KEY DEFAULT 1,
    last_processed_slot BIGINT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT indexer_cursor_singleton CHECK (id = 1) -- singleton table, the table has one row only
);

CREATE TABLE raw_transaction (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    order_in_slot BIGINT NOT NULL,
    tx_data BYTEA NOT NULL,
    metadata JSONB NOT NULL,
    -- Mirrors metadata.err being null. Surfaced as a column so consumers can filter on execution
    -- outcome without digging into the JSON.
    succeeded BOOLEAN NOT NULL,
    -- Transaction version from the RPC response; NULL means a legacy (pre-versioned) transaction.
    version SMALLINT,
    -- Block production time reported by the RPC node; NULL when the node has no timestamp for the
    -- slot.
    block_time TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_raw_transaction_signature UNIQUE (signature),
    -- Execution order within a slot must be unambiguous: the derive processors keyset-paginate on
    -- (slot, order_in_slot) and persist it as their cursor, so a duplicate pair would make resume
    -- skip or replay rows.
    CONSTRAINT uq_raw_transaction_slot_order_in_slot UNIQUE (slot, order_in_slot)
);

-- Most derivation only cares about transactions that executed successfully; the failed view exists
-- for diagnostics and fee accounting. The succeeded column is omitted, being constant within each
-- view. New raw_transaction columns must be added here too.
CREATE VIEW succeeded_raw_transaction AS
SELECT
    id,
    signature,
    slot,
    order_in_slot,
    tx_data,
    metadata,
    version,
    block_time,
    created_at
FROM
    raw_transaction
WHERE
    succeeded;

CREATE VIEW failed_raw_transaction AS
SELECT
    id,
    signature,
    slot,
    order_in_slot,
    tx_data,
    metadata,
    version,
    block_time,
    created_at
FROM
    raw_transaction
WHERE
    NOT succeeded;

CREATE TABLE event_processor_cursor (
    processor_name TEXT PRIMARY KEY,
    last_processed_slot BIGINT NOT NULL DEFAULT 0,
    last_processed_order_in_slot BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE deposit_event (
    -- artificial primary key
    id BIGSERIAL PRIMARY KEY,
    -- business compound unique key
    vault solana_pubkey NOT NULL,
    investor solana_pubkey NOT NULL,
    proposal_id BIGINT NOT NULL,
    -- DepositCreated
    created_activity_id BIGINT NOT NULL UNIQUE,
    created_signature solana_signature NOT NULL,
    created_slot BIGINT NOT NULL,
    usdc_amount_raw BIGINT NOT NULL,
    on_chain_deposit_timestamp TIMESTAMPTZ NOT NULL,
    indexer_deposit_timestamp TIMESTAMPTZ NOT NULL,
    -- InvestmentSettled
    settled_activity_id BIGINT UNIQUE,
    settled_signature solana_signature,
    settled_slot BIGINT,
    settled_vtokens_minted_raw BIGINT,
    investment_settled_fee_profit_raw BIGINT,
    on_chain_settlement_timestamp TIMESTAMPTZ,
    indexer_settlement_timestamp TIMESTAMPTZ,
    -- InvestmentRejected
    rejected_activity_id BIGINT UNIQUE,
    rejected_slot BIGINT,
    on_chain_deposit_rejection_timestamp TIMESTAMPTZ,
    indexer_deposit_rejection_timestamp TIMESTAMPTZ,
    -- ProposalAddedToSnapshot
    batch_snapshot_id BIGINT,
    snapshot_activity_id BIGINT,
    snapshot_slot BIGINT,
    on_chain_batch_snapshot_timestamp TIMESTAMPTZ,
    indexer_batch_snapshot_timestamp TIMESTAMPTZ,
    CONSTRAINT uq_deposit_event UNIQUE (vault, investor, proposal_id),
    CONSTRAINT fk_deposit_event_created_activity_id FOREIGN KEY (created_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT fk_deposit_event_settled_activity_id FOREIGN KEY (settled_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT fk_deposit_event_rejected_activity_id FOREIGN KEY (rejected_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT fk_deposit_event_snapshot_activity_id FOREIGN KEY (snapshot_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    -- TODO consider relaxing constraints below and alerting on violations,
    --  missing some fields from events be a business issue that should not be constrained by database?
    CONSTRAINT chk_deposit_settlement_fields CHECK (
        (
            settled_activity_id IS NULL
            AND settled_signature IS NULL
            AND settled_slot IS NULL
            AND settled_vtokens_minted_raw IS NULL
            AND investment_settled_fee_profit_raw IS NULL
            AND on_chain_settlement_timestamp IS NULL
            AND indexer_settlement_timestamp IS NULL
        )
        OR (
            settled_activity_id IS NOT NULL
            AND settled_signature IS NOT NULL
            AND settled_slot IS NOT NULL
            AND settled_vtokens_minted_raw IS NOT NULL
            AND investment_settled_fee_profit_raw IS NOT NULL
            AND on_chain_settlement_timestamp IS NOT NULL
            AND indexer_settlement_timestamp IS NOT NULL
        )
    ),
    CONSTRAINT chk_deposit_rejection_fields CHECK (
        (
            rejected_activity_id IS NULL
            AND rejected_slot IS NULL
            AND on_chain_deposit_rejection_timestamp IS NULL
            AND indexer_deposit_rejection_timestamp IS NULL
        )
        OR (
            rejected_activity_id IS NOT NULL
            AND rejected_slot IS NOT NULL
            AND on_chain_deposit_rejection_timestamp IS NOT NULL
            AND indexer_deposit_rejection_timestamp IS NOT NULL
        )
    ),
    CONSTRAINT chk_deposit_terminal_state CHECK (
        NOT (
            settled_activity_id IS NOT NULL
            AND rejected_activity_id IS NOT NULL
        )
    ),
    CONSTRAINT chk_deposit_batch_snapshot_fields CHECK (
        (
            batch_snapshot_id IS NULL
            AND snapshot_activity_id IS NULL
            AND snapshot_slot IS NULL
            AND on_chain_batch_snapshot_timestamp IS NULL
            AND indexer_batch_snapshot_timestamp IS NULL
        )
        OR (
            batch_snapshot_id IS NOT NULL
            AND snapshot_activity_id IS NOT NULL
            AND snapshot_slot IS NOT NULL
            AND on_chain_batch_snapshot_timestamp IS NOT NULL
            AND indexer_batch_snapshot_timestamp IS NOT NULL
        )
    )
);

CREATE INDEX idx_deposit_event_vault_proposal_id ON deposit_event (vault, proposal_id);

CREATE INDEX idx_deposit_event_investor_created_activity_desc ON deposit_event (investor, created_activity_id DESC);

CREATE TABLE redemption_event (
    -- artificial primary key
    id BIGSERIAL PRIMARY KEY,
    -- business compound unique key
    vault solana_pubkey NOT NULL,
    investor solana_pubkey NOT NULL,
    proposal_id BIGINT NOT NULL,
    -- RedemptionCreated
    vtoken_amount_raw BIGINT NOT NULL,
    usdc_expected_raw BIGINT NOT NULL,
    created_activity_id BIGINT NOT NULL UNIQUE,
    created_signature solana_signature NOT NULL,
    created_slot BIGINT NOT NULL,
    on_chain_created_timestamp TIMESTAMPTZ NOT NULL,
    indexer_created_timestamp TIMESTAMPTZ NOT NULL,
    -- RedemptionSettled
    settled_activity_id BIGINT UNIQUE,
    settled_signature solana_signature,
    settled_slot BIGINT,
    on_chain_settled_timestamp TIMESTAMPTZ,
    indexer_settled_timestamp TIMESTAMPTZ,
    settled_vtokens_burned_raw BIGINT,
    settled_usdc_paid_raw BIGINT,
    settled_vtoken_price_raw BIGINT,
    redemption_settled_exit_fee_raw BIGINT,
    -- RedemptionCancelled
    cancelled_activity_id BIGINT UNIQUE,
    cancelled_signature solana_signature,
    cancelled_slot BIGINT,
    on_chain_cancelled_timestamp TIMESTAMPTZ,
    indexer_cancelled_timestamp TIMESTAMPTZ,
    -- ProposalAddedToRedemptionSnapshot
    batch_snapshot_id BIGINT,
    CONSTRAINT uq_redemption_event UNIQUE (vault, investor, proposal_id),
    CONSTRAINT fk_redemption_event_created_activity_id FOREIGN KEY (created_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT fk_redemption_event_settled_activity_id FOREIGN KEY (settled_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT fk_redemption_event_cancelled_activity_id FOREIGN KEY (cancelled_activity_id) REFERENCES raw_transaction (id) ON DELETE CASCADE,
    CONSTRAINT chk_redemption_settlement_fields CHECK (
        (
            settled_activity_id IS NULL
            AND settled_signature IS NULL
            AND settled_slot IS NULL
            AND on_chain_settled_timestamp IS NULL
            AND indexer_settled_timestamp IS NULL
            AND settled_vtokens_burned_raw IS NULL
            AND settled_usdc_paid_raw IS NULL
            AND settled_vtoken_price_raw IS NULL
            AND redemption_settled_exit_fee_raw IS NULL
        )
        OR (
            settled_activity_id IS NOT NULL
            AND settled_signature IS NOT NULL
            AND settled_slot IS NOT NULL
            AND on_chain_settled_timestamp IS NOT NULL
            AND indexer_settled_timestamp IS NOT NULL
            AND settled_vtokens_burned_raw IS NOT NULL
            AND settled_usdc_paid_raw IS NOT NULL
            AND settled_vtoken_price_raw IS NOT NULL
            AND redemption_settled_exit_fee_raw IS NOT NULL
        )
    ),
    CONSTRAINT chk_redemption_cancellation_fields CHECK (
        (
            cancelled_activity_id IS NULL
            AND cancelled_signature IS NULL
            AND cancelled_slot IS NULL
            AND on_chain_cancelled_timestamp IS NULL
            AND indexer_cancelled_timestamp IS NULL
        )
        OR (
            cancelled_activity_id IS NOT NULL
            AND cancelled_signature IS NOT NULL
            AND cancelled_slot IS NOT NULL
            AND on_chain_cancelled_timestamp IS NOT NULL
            AND indexer_cancelled_timestamp IS NOT NULL
        )
    ),
    CONSTRAINT chk_redemption_terminal_state CHECK (
        NOT (
            settled_activity_id IS NOT NULL
            AND cancelled_activity_id IS NOT NULL
        )
    )
);

CREATE INDEX idx_redemption_event_investor_created_activity_desc ON redemption_event (investor, created_activity_id DESC);

CREATE TABLE vtoken_price_event (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    mint solana_pubkey NOT NULL,
    price_raw BIGINT NOT NULL,
    source_event_type TEXT NOT NULL,
    on_chain_timestamp TIMESTAMPTZ NOT NULL,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_vtoken_price_event_mint_timestamp_price UNIQUE (
        mint,
        source_event_type,
        on_chain_timestamp,
        price_raw
    ),
    CONSTRAINT chk_vtoken_price_event_non_negative_price CHECK (price_raw >= 0)
);

CREATE INDEX idx_vtoken_price_event_mint_slot_desc ON vtoken_price_event (mint, slot DESC, id DESC);

CREATE INDEX idx_vtoken_price_event_signature ON vtoken_price_event (signature, id DESC);

CREATE TABLE curator_proposal_state (
    id BIGSERIAL PRIMARY KEY,
    vault solana_pubkey NOT NULL,
    proposal_type VARCHAR(16) NOT NULL,
    proposal_account solana_pubkey NOT NULL,
    proposal_id BIGINT NOT NULL,
    investor solana_pubkey NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    created_activity_id BIGINT,
    created_signature solana_signature,
    created_slot BIGINT,
    on_chain_created_timestamp TIMESTAMPTZ,
    offramped_activity_id BIGINT,
    offramped_signature solana_signature,
    offramped_slot BIGINT,
    on_chain_offramped_timestamp TIMESTAMPTZ,
    offramped_usdc_raw BIGINT,
    settled_activity_id BIGINT,
    settled_signature solana_signature,
    settled_slot BIGINT,
    on_chain_settlement_timestamp TIMESTAMPTZ,
    settled_usdc_raw BIGINT,
    settled_vtokens_minted_raw BIGINT,
    settlement_fee_profit_raw BIGINT,
    settled_vtokens_burned_raw BIGINT,
    settled_usdc_paid_raw BIGINT,
    settled_vtoken_price_raw BIGINT,
    redemption_exit_fee_raw BIGINT,
    cancelled_activity_id BIGINT,
    cancelled_signature solana_signature,
    cancelled_slot BIGINT,
    on_chain_cancelled_timestamp TIMESTAMPTZ,
    batch_snapshot_id BIGINT,
    batch_snapshot_account solana_pubkey,
    snapshot_sealed_timestamp TIMESTAMPTZ,
    snapshot_finalized_timestamp TIMESTAMPTZ,
    usdc_tx_signature solana_signature,
    deposit_usdc_amount_raw BIGINT,
    redemption_vtoken_amount_raw BIGINT,
    redemption_expected_usdc_raw BIGINT,
    netted_usdc_raw BIGINT NOT NULL DEFAULT 0,
    matched_usdc_raw BIGINT NOT NULL DEFAULT 0,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_offramped_at TIMESTAMPTZ,
    indexer_settled_at TIMESTAMPTZ,
    indexer_cancelled_at TIMESTAMPTZ,
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_curator_proposal_state UNIQUE (vault, proposal_type, proposal_account),
    CONSTRAINT chk_curator_proposal_type CHECK (proposal_type IN ('DEPOSIT', 'REDEMPTION')),
    CONSTRAINT chk_curator_status CHECK (
        status IN ('PENDING', 'OFFRAMPED', 'SETTLED', 'CANCELLED')
    ),
    -- The settled branch only requires the shared activity fields. The deposit-specific
    -- (minted/fee) and redemption-specific (burned/paid/price/exit-fee) amounts are mutually
    -- exclusive per proposal_type, so they cannot all be non-null at once.
    CONSTRAINT chk_settlement_fields_consistency CHECK (
        (
            settled_activity_id IS NULL
            AND settled_signature IS NULL
            AND settled_slot IS NULL
            AND on_chain_settlement_timestamp IS NULL
            AND indexer_settled_at IS NULL
            AND settled_vtokens_minted_raw IS NULL
            AND settlement_fee_profit_raw IS NULL
            AND settled_vtokens_burned_raw IS NULL
            AND settled_usdc_paid_raw IS NULL
            AND settled_vtoken_price_raw IS NULL
            AND redemption_exit_fee_raw IS NULL
        )
        OR (
            settled_activity_id IS NOT NULL
            AND settled_signature IS NOT NULL
            AND settled_slot IS NOT NULL
            AND on_chain_settlement_timestamp IS NOT NULL
            AND indexer_settled_at IS NOT NULL
        )
    ),
    CONSTRAINT chk_cancelled_fields_consistency CHECK (
        (
            cancelled_activity_id IS NULL
            AND cancelled_signature IS NULL
            AND cancelled_slot IS NULL
            AND on_chain_cancelled_timestamp IS NULL
            AND indexer_cancelled_at IS NULL
        )
        OR (
            cancelled_activity_id IS NOT NULL
            AND cancelled_signature IS NOT NULL
            AND cancelled_slot IS NOT NULL
            AND on_chain_cancelled_timestamp IS NOT NULL
            AND indexer_cancelled_at IS NOT NULL
        )
    )
);

CREATE INDEX idx_curator_state_vault_type_status ON curator_proposal_state (vault, proposal_type, status);

CREATE INDEX idx_curator_state_settled_sig ON curator_proposal_state (settled_signature);

CREATE INDEX idx_curator_state_offramped_sig ON curator_proposal_state (offramped_signature);

CREATE INDEX idx_curator_state_indexer_updated_desc ON curator_proposal_state (indexer_updated_at DESC);

CREATE INDEX idx_curator_state_vault_status_type ON curator_proposal_state (vault, status, proposal_type);

CREATE INDEX idx_curator_state_investor_pending ON curator_proposal_state (investor, status, proposal_type)
WHERE
    status = 'PENDING';

CREATE TABLE curator_batch_snapshot_members (
    id BIGSERIAL PRIMARY KEY,
    vault solana_pubkey NOT NULL,
    batch_snapshot_id BIGINT NOT NULL,
    batch_snapshot_account solana_pubkey NOT NULL,
    proposal_account solana_pubkey NOT NULL,
    proposal_type VARCHAR(16) NOT NULL,
    proposal_id BIGINT,
    investor solana_pubkey,
    amount_raw BIGINT,
    expected_amount_raw BIGINT,
    batch_created_at TIMESTAMPTZ,
    batch_sealed_at TIMESTAMPTZ,
    batch_finalized_at TIMESTAMPTZ,
    indexed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_curator_batch_vault_type_snapshot FOREIGN KEY (vault, proposal_type, proposal_account) REFERENCES curator_proposal_state (vault, proposal_type, proposal_account) ON DELETE CASCADE,
    CONSTRAINT uq_curator_batch_member UNIQUE (vault, batch_snapshot_id, proposal_account)
);

CREATE INDEX idx_curator_batch_snapshot_id ON curator_batch_snapshot_members (batch_snapshot_id);

CREATE INDEX idx_curator_batch_proposal_account ON curator_batch_snapshot_members (proposal_account);

CREATE INDEX idx_curator_batch_vault_type ON curator_batch_snapshot_members (vault, proposal_type);

CREATE TYPE vtoken_balance_event_type AS ENUM('MINT', 'BURN', 'TRANSFER');

CREATE TABLE vtoken_balance_event (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    mint solana_pubkey NOT NULL,
    owner solana_pubkey NOT NULL,
    event_type vtoken_balance_event_type NOT NULL,
    delta_raw BIGINT NOT NULL,
    post_balance_raw BIGINT NOT NULL,
    on_chain_timestamp TIMESTAMPTZ,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_vtoken_balance_event_signature_mint_owner UNIQUE (signature, mint, owner),
    CONSTRAINT chk_vtoken_balance_event_non_zero_delta CHECK (delta_raw <> 0),
    CONSTRAINT chk_vtoken_balance_event_non_negative_post CHECK (post_balance_raw >= 0)
);

CREATE INDEX idx_vtoken_balance_event_mint_owner_slot_desc ON vtoken_balance_event (mint, owner, slot DESC, id DESC);

CREATE INDEX idx_vtoken_balance_event_signature ON vtoken_balance_event (signature, id DESC);

CREATE TABLE vault_whitelist_event (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    vault solana_pubkey NOT NULL,
    owner solana_pubkey NOT NULL,
    event_type TEXT NOT NULL,
    on_chain_timestamp TIMESTAMPTZ NOT NULL,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_vault_whitelist_event_type CHECK (
        event_type IN ('VtokenWhitelistAdded', 'VtokenWhitelistRemoved')
    )
);

CREATE INDEX idx_vault_whitelist_event_vault_owner_id_desc ON vault_whitelist_event (vault, owner, id DESC);

CREATE TABLE vault_emergency_event (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    vault solana_pubkey NOT NULL,
    event_type TEXT NOT NULL,
    deposits BOOLEAN,
    redemptions BOOLEAN,
    engaged_by solana_pubkey,
    lifted_by solana_pubkey,
    on_chain_timestamp TIMESTAMPTZ NOT NULL,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_vault_emergency_event_payload CHECK (
        (
            event_type IN ('VaultPaused', 'VaultResumed')
            AND (
                deposits IS NOT NULL
                OR redemptions IS NOT NULL
            )
            AND engaged_by IS NULL
            AND lifted_by IS NULL
        )
        OR (
            event_type = 'EmergencyStopEngaged'
            AND deposits IS NULL
            AND redemptions IS NULL
            AND engaged_by IS NOT NULL
            AND lifted_by IS NULL
        )
        OR (
            event_type = 'EmergencyStopLifted'
            AND deposits IS NULL
            AND redemptions IS NULL
            AND engaged_by IS NULL
            AND lifted_by IS NOT NULL
        )
    )
);

CREATE TABLE netting_event (
    id BIGSERIAL PRIMARY KEY,
    signature solana_signature NOT NULL,
    slot BIGINT NOT NULL,
    vault solana_pubkey NOT NULL,
    depositor solana_pubkey NOT NULL,
    redeemer solana_pubkey NOT NULL,
    deposit_proposal_id BIGINT NOT NULL,
    redemption_proposal_id BIGINT NOT NULL,
    usdc_amount_raw BIGINT NOT NULL,
    vtoken_amount_raw BIGINT NOT NULL,
    vtoken_price_raw BIGINT NOT NULL,
    deposit_settled BOOLEAN NOT NULL,
    redemption_settled BOOLEAN NOT NULL,
    on_chain_timestamp TIMESTAMPTZ NOT NULL,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_netting_event_vault_depositor_proposal ON netting_event (vault, depositor, deposit_proposal_id);

CREATE INDEX idx_netting_event_vault_redeemer_proposal ON netting_event (vault, redeemer, redemption_proposal_id);

CREATE TABLE netting_deposit_aggregate (
    id BIGSERIAL PRIMARY KEY,
    vault solana_pubkey NOT NULL,
    depositor solana_pubkey NOT NULL,
    deposit_proposal_id BIGINT NOT NULL,
    netted_usdc_raw BIGINT NOT NULL DEFAULT 0,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_netting_deposit_aggregate UNIQUE (vault, depositor, deposit_proposal_id),
    CONSTRAINT fk_netting_deposit_aggregate_deposit_event FOREIGN KEY (vault, depositor, deposit_proposal_id) REFERENCES deposit_event (vault, investor, proposal_id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE netting_redemption_aggregate (
    id BIGSERIAL PRIMARY KEY,
    vault solana_pubkey NOT NULL,
    redeemer solana_pubkey NOT NULL,
    redemption_proposal_id BIGINT NOT NULL,
    netted_vtokens_raw BIGINT NOT NULL DEFAULT 0,
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_netting_redemption_aggregate UNIQUE (vault, redeemer, redemption_proposal_id),
    CONSTRAINT fk_netting_redemption_aggregate_redemption_event FOREIGN KEY (vault, redeemer, redemption_proposal_id) REFERENCES redemption_event (vault, investor, proposal_id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);

-- Generic per-(processor, source table) high-watermark cursor used by the projector subsystem
-- (polling recompute workers, as opposed to the raw-transaction derive dispatcher).
CREATE TABLE projector_source_cursor (
    processor_name TEXT NOT NULL,
    source_table TEXT NOT NULL,
    last_processed_id BIGINT NOT NULL DEFAULT 0,
    last_processed_updated_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT pk_projector_source_cursor PRIMARY KEY (processor_name, source_table)
);

-- One row per (investor, mint, NAV date). A "NAV date" is any calendar date that has at least one
-- vtoken_price_event for the mint — the vault prices its vToken once a day, on business days only,
-- so this table naturally has no weekend rows without any day-of-week logic in the projector.
--
-- Windowed PnL between two snapshot dates A (start) and B (end) is a plain subtraction, no
-- time-weighting needed since NAV only moves once a day:
--   pnl_usdc = (B.value_usdc_raw - A.value_usdc_raw)
--            + (B.cumulative_redemptions_settled_usdc_raw - A.cumulative_redemptions_settled_usdc_raw)
--            - (B.cumulative_deposits_settled_usdc_raw   - A.cumulative_deposits_settled_usdc_raw)
-- The cumulative_* columns are running totals since the investor's first activity, as of the end of
-- that snapshot's date, so this works for an arbitrary (A, B) pair without re-scanning cash flows at
-- query time. See InvestorPnlDbStore for how netting-matched flows are folded in at netting time
-- (not deferred to formal settlement) so a balance drop from a netted-but-unsettled redemption is
-- never mistaken for an unrealized loss.
CREATE TABLE investor_pnl_daily_snapshot (
    id BIGSERIAL PRIMARY KEY,
    investor solana_pubkey NOT NULL,
    vtoken_mint solana_pubkey NOT NULL,
    snapshot_date DATE NOT NULL,
    vtoken_balance_raw BIGINT NOT NULL DEFAULT 0,
    price_raw BIGINT NOT NULL,
    value_usdc_raw BIGINT NOT NULL DEFAULT 0,
    cumulative_deposits_settled_usdc_raw BIGINT NOT NULL DEFAULT 0,
    cumulative_redemptions_settled_usdc_raw BIGINT NOT NULL DEFAULT 0,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    indexer_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_investor_pnl_daily_snapshot UNIQUE (investor, vtoken_mint, snapshot_date)
);

CREATE INDEX idx_investor_pnl_daily_snapshot_investor_mint_date ON investor_pnl_daily_snapshot (investor, vtoken_mint, snapshot_date DESC);

CREATE INDEX idx_investor_pnl_daily_snapshot_mint_date ON investor_pnl_daily_snapshot (vtoken_mint, snapshot_date DESC);
