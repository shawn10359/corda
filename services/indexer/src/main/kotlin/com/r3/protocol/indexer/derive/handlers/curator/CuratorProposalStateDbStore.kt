package com.r3.protocol.indexer.derive.handlers.curator

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.CuratorBatchSnapshotMembers.Companion.CURATOR_BATCH_SNAPSHOT_MEMBERS
import com.r3.protocol.indexer.jooq.tables.CuratorProposalState.Companion.CURATOR_PROPOSAL_STATE
import org.jooq.Condition
import org.jooq.DSLContext
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey

class CuratorProposalStateDbStore : CuratorProposalStateStore {
    override fun insertDepositCreated(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
        usdcAmountRaw: Long,
    ) {
        tx.insertInto(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.VAULT, vault)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE, PROPOSAL_TYPE_DEPOSIT)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_ACCOUNT, proposalAccount)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_ID, proposalId)
            .set(CURATOR_PROPOSAL_STATE.INVESTOR, investor)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_PENDING)
            .set(CURATOR_PROPOSAL_STATE.DEPOSIT_USDC_AMOUNT_RAW, usdcAmountRaw)
            .set(CURATOR_PROPOSAL_STATE.CREATED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.CREATED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.CREATED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_CREATED_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .execute()
    }

    override fun markDepositOfframped(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        usdcAmountRaw: Long,
    ) {
        // Note: Usdcofframped always comes after DepositCreated, so the row already exists.
        tx.update(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_OFFRAMPED)
            .set(CURATOR_PROPOSAL_STATE.OFFRAMPED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.OFFRAMPED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.OFFRAMPED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_OFFRAMPED_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.OFFRAMPED_USDC_RAW, usdcAmountRaw)
            .set(CURATOR_PROPOSAL_STATE.USDC_TX_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.INDEXER_OFFRAMPED_AT, DSL.currentOffsetDateTime())
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(baseWhere(vault, PROPOSAL_TYPE_DEPOSIT, proposalAccount))
            .execute()
    }

    override fun linkDepositBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        usdcAmountRaw: Long,
        snapshotId: Long,
        snapshotAccount: PublicKey,
    ) {
        applyBatchLinked(
            tx = tx,
            vault = vault,
            proposalType = PROPOSAL_TYPE_DEPOSIT,
            proposalAccount = proposalAccount,
            proposalId = proposalId,
            timestampSeconds = timestamp,
            amountRaw = usdcAmountRaw,
            snapshotId = snapshotId,
            snapshotAccount = snapshotAccount,
        )
    }

    override fun markDepositSettled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
        settledUsdcRaw: Long,
        settledVtokensMintedRaw: Long?,
        settledVtokenPriceRaw: Long?,
        settlementFeeProfitRaw: Long?,
    ) {
        val updated = tx.update(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_SETTLED)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_SETTLEMENT_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_RAW, settledUsdcRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_MINTED_RAW, settledVtokensMintedRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKEN_PRICE_RAW, settledVtokenPriceRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLEMENT_FEE_PROFIT_RAW, settlementFeeProfitRaw)
            .set(CURATOR_PROPOSAL_STATE.INDEXER_SETTLED_AT, DSL.currentOffsetDateTime())
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(openDepositWhere(vault, proposalId, investor))
            .execute()
        if (updated == 0) {
            tx.update(CURATOR_PROPOSAL_STATE)
                .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_SETTLED)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID, activityId)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_SIGNATURE, signature)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_SLOT, slot)
                .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_SETTLEMENT_TIMESTAMP, epochSecondsToUtc(timestamp))
                .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_RAW, settledUsdcRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_MINTED_RAW, settledVtokensMintedRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKEN_PRICE_RAW, settledVtokenPriceRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLEMENT_FEE_PROFIT_RAW, settlementFeeProfitRaw)
                .set(CURATOR_PROPOSAL_STATE.INDEXER_SETTLED_AT, DSL.currentOffsetDateTime())
                .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
                .where(baseWhereByBusinessKey(vault, PROPOSAL_TYPE_DEPOSIT, proposalId, investor))
                .execute()
        }
    }

    override fun insertRedemptionCreated(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
        vtokenAmountRaw: Long,
        expectedUsdcRaw: Long,
    ) {
        tx.insertInto(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.VAULT, vault)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE, PROPOSAL_TYPE_REDEMPTION)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_ACCOUNT, proposalAccount)
            .set(CURATOR_PROPOSAL_STATE.PROPOSAL_ID, proposalId)
            .set(CURATOR_PROPOSAL_STATE.INVESTOR, investor)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_PENDING)
            .set(CURATOR_PROPOSAL_STATE.REDEMPTION_VTOKEN_AMOUNT_RAW, vtokenAmountRaw)
            .set(CURATOR_PROPOSAL_STATE.REDEMPTION_EXPECTED_USDC_RAW, expectedUsdcRaw)
            .set(CURATOR_PROPOSAL_STATE.CREATED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.CREATED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.CREATED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_CREATED_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .execute()
    }

    override fun linkRedemptionBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        vtokenAmount: Long,
        snapshotId: Long,
        snapshotAccount: PublicKey,
    ) {
        applyBatchLinked(
            tx = tx,
            vault = vault,
            proposalType = PROPOSAL_TYPE_REDEMPTION,
            proposalAccount = proposalAccount,
            proposalId = proposalId,
            timestampSeconds = timestamp,
            amountRaw = vtokenAmount,
            snapshotId = snapshotId,
            snapshotAccount = snapshotAccount,
        )
    }

    override fun markRedemptionSettled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
        settledUsdcRaw: Long,
        settledVtokensBurnedRaw: Long?,
        settledUsdcPaidRaw: Long?,
        settledVtokenPriceRaw: Long?,
        redemptionExitFeeRaw: Long?,
    ) {
        val updated = tx.update(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_SETTLED)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_SETTLEMENT_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_RAW, settledUsdcRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_BURNED_RAW, settledVtokensBurnedRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_PAID_RAW, settledUsdcPaidRaw)
            .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKEN_PRICE_RAW, settledVtokenPriceRaw)
            .set(CURATOR_PROPOSAL_STATE.REDEMPTION_EXIT_FEE_RAW, redemptionExitFeeRaw)
            .set(CURATOR_PROPOSAL_STATE.USDC_TX_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.INDEXER_SETTLED_AT, DSL.currentOffsetDateTime())
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(openRedemptionWhere(vault, proposalId, investor))
            .execute()
        if (updated == 0) {
            tx.update(CURATOR_PROPOSAL_STATE)
                .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_SETTLED)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID, activityId)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_SIGNATURE, signature)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_SLOT, slot)
                .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_SETTLEMENT_TIMESTAMP, epochSecondsToUtc(timestamp))
                .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_RAW, settledUsdcRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_BURNED_RAW, settledVtokensBurnedRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_USDC_PAID_RAW, settledUsdcPaidRaw)
                .set(CURATOR_PROPOSAL_STATE.SETTLED_VTOKEN_PRICE_RAW, settledVtokenPriceRaw)
                .set(CURATOR_PROPOSAL_STATE.REDEMPTION_EXIT_FEE_RAW, redemptionExitFeeRaw)
                .set(CURATOR_PROPOSAL_STATE.USDC_TX_SIGNATURE, signature)
                .set(CURATOR_PROPOSAL_STATE.INDEXER_SETTLED_AT, DSL.currentOffsetDateTime())
                .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
                .where(baseWhereByBusinessKey(vault, PROPOSAL_TYPE_REDEMPTION, proposalId, investor))
                .execute()
        }
    }

    override fun markRedemptionCancelled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
    ) {
        val updated = tx.update(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_CANCELLED)
            .set(CURATOR_PROPOSAL_STATE.CANCELLED_ACTIVITY_ID, activityId)
            .set(CURATOR_PROPOSAL_STATE.CANCELLED_SIGNATURE, signature)
            .set(CURATOR_PROPOSAL_STATE.CANCELLED_SLOT, slot)
            .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_CANCELLED_TIMESTAMP, epochSecondsToUtc(timestamp))
            .set(CURATOR_PROPOSAL_STATE.INDEXER_CANCELLED_AT, DSL.currentOffsetDateTime())
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(openRedemptionWhere(vault, proposalId, investor))
            .execute()
        if (updated == 0) {
            tx.update(CURATOR_PROPOSAL_STATE)
                .set(CURATOR_PROPOSAL_STATE.STATUS, STATUS_CANCELLED)
                .set(CURATOR_PROPOSAL_STATE.CANCELLED_ACTIVITY_ID, activityId)
                .set(CURATOR_PROPOSAL_STATE.CANCELLED_SIGNATURE, signature)
                .set(CURATOR_PROPOSAL_STATE.CANCELLED_SLOT, slot)
                .set(CURATOR_PROPOSAL_STATE.ON_CHAIN_CANCELLED_TIMESTAMP, epochSecondsToUtc(timestamp))
                .set(CURATOR_PROPOSAL_STATE.INDEXER_CANCELLED_AT, DSL.currentOffsetDateTime())
                .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
                .where(baseWhereByBusinessKey(vault, PROPOSAL_TYPE_REDEMPTION, proposalId, investor))
                .execute()
        }
    }

    override fun addDepositNetted(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        nettedUsdcRawDelta: Long,
    ) {
        tx.update(CURATOR_PROPOSAL_STATE)
            .set(
                CURATOR_PROPOSAL_STATE.NETTED_USDC_RAW,
                CURATOR_PROPOSAL_STATE.NETTED_USDC_RAW.plus(nettedUsdcRawDelta)
            )
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(baseWhereByBusinessKey(vault, PROPOSAL_TYPE_DEPOSIT, proposalId, investor))
            .execute()
    }

    override fun addRedemptionMatched(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        matchedUsdcRawDelta: Long,
    ) {
        tx.update(CURATOR_PROPOSAL_STATE)
            .set(
                CURATOR_PROPOSAL_STATE.MATCHED_USDC_RAW,
                CURATOR_PROPOSAL_STATE.MATCHED_USDC_RAW.plus(matchedUsdcRawDelta)
            )
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(baseWhereByBusinessKey(vault, PROPOSAL_TYPE_REDEMPTION, proposalId, investor))
            .execute()
    }

    private fun applyBatchLinked(
        tx: DSLContext,
        vault: PublicKey,
        proposalType: String,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestampSeconds: Long,
        amountRaw: Long,
        snapshotId: Long,
        snapshotAccount: PublicKey,
    ) {
        tx.update(CURATOR_PROPOSAL_STATE)
            .set(CURATOR_PROPOSAL_STATE.BATCH_SNAPSHOT_ID, snapshotId)
            .set(CURATOR_PROPOSAL_STATE.BATCH_SNAPSHOT_ACCOUNT, snapshotAccount)
            .set(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
            .where(baseWhere(vault, proposalType, proposalAccount))
            .execute()

        tx.insertInto(CURATOR_BATCH_SNAPSHOT_MEMBERS)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.VAULT, vault)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ID, snapshotId)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ACCOUNT, snapshotAccount)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ACCOUNT, proposalAccount)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_TYPE, proposalType)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ID, proposalId)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.AMOUNT_RAW, amountRaw)
            .set(CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_CREATED_AT, epochSecondsToUtc(timestampSeconds))
            .onConflict(
                CURATOR_BATCH_SNAPSHOT_MEMBERS.VAULT,
                CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ID,
                CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ACCOUNT
            )
            .doUpdate()
            .set(
                CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ID,
                DSL.coalesce(
                    DSL.excluded(CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ID),
                    CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ID
                )
            )
            .set(
                CURATOR_BATCH_SNAPSHOT_MEMBERS.INVESTOR,
                DSL.coalesce(
                    DSL.excluded(CURATOR_BATCH_SNAPSHOT_MEMBERS.INVESTOR),
                    CURATOR_BATCH_SNAPSHOT_MEMBERS.INVESTOR
                )
            )
            .set(
                CURATOR_BATCH_SNAPSHOT_MEMBERS.AMOUNT_RAW,
                DSL.coalesce(
                    DSL.excluded(CURATOR_BATCH_SNAPSHOT_MEMBERS.AMOUNT_RAW),
                    CURATOR_BATCH_SNAPSHOT_MEMBERS.AMOUNT_RAW
                )
            )
            .set(
                CURATOR_BATCH_SNAPSHOT_MEMBERS.EXPECTED_AMOUNT_RAW,
                DSL.coalesce(
                    DSL.excluded(CURATOR_BATCH_SNAPSHOT_MEMBERS.EXPECTED_AMOUNT_RAW),
                    CURATOR_BATCH_SNAPSHOT_MEMBERS.EXPECTED_AMOUNT_RAW
                )
            )
            .execute()
    }

    private fun baseWhere(vault: PublicKey, proposalType: String, proposalAccount: PublicKey): Condition =
        CURATOR_PROPOSAL_STATE.VAULT.eq(vault)
            .and(CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE.eq(proposalType))
            .and(CURATOR_PROPOSAL_STATE.PROPOSAL_ACCOUNT.eq(proposalAccount))

    private fun baseWhereByBusinessKey(
        vault: PublicKey,
        proposalType: String,
        proposalId: Long,
        investor: PublicKey,
    ): Condition = CURATOR_PROPOSAL_STATE.VAULT.eq(vault)
        .and(CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE.eq(proposalType))
        .and(CURATOR_PROPOSAL_STATE.PROPOSAL_ID.eq(proposalId))
        .and(CURATOR_PROPOSAL_STATE.INVESTOR.eq(investor))

    private fun openDepositWhere(vault: PublicKey, proposalId: Long, investor: PublicKey): Condition =
        baseWhereByBusinessKey(vault, PROPOSAL_TYPE_DEPOSIT, proposalId, investor)
            .and(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID.isNull)
            .and(CURATOR_PROPOSAL_STATE.CANCELLED_ACTIVITY_ID.isNull)

    private fun openRedemptionWhere(vault: PublicKey, proposalId: Long, investor: PublicKey): Condition =
        baseWhereByBusinessKey(vault, PROPOSAL_TYPE_REDEMPTION, proposalId, investor)
            .and(CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID.isNull)
            .and(CURATOR_PROPOSAL_STATE.CANCELLED_ACTIVITY_ID.isNull)

    private companion object {
        const val PROPOSAL_TYPE_DEPOSIT = "DEPOSIT"
        const val PROPOSAL_TYPE_REDEMPTION = "REDEMPTION"
        const val STATUS_PENDING = "PENDING"
        const val STATUS_OFFRAMPED = "OFFRAMPED"
        const val STATUS_SETTLED = "SETTLED"
        const val STATUS_CANCELLED = "CANCELLED"
    }
}
