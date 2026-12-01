package com.r3.protocol.indexer.derive.handlers.redemption

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.RedemptionEvent.Companion.REDEMPTION_EVENT
import org.jooq.DSLContext
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey

class RedemptionDbRepository : RedemptionRepository {
    override fun insertCreatedRedemption(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        vtokenAmountRaw: Long,
        usdcExpectedRaw: Long,
        timestampSeconds: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.insertInto(REDEMPTION_EVENT)
            .set(REDEMPTION_EVENT.VAULT, vault)
            .set(REDEMPTION_EVENT.INVESTOR, investor)
            .set(REDEMPTION_EVENT.PROPOSAL_ID, proposalId)
            .set(REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW, vtokenAmountRaw)
            .set(REDEMPTION_EVENT.USDC_EXPECTED_RAW, usdcExpectedRaw)
            .set(REDEMPTION_EVENT.CREATED_ACTIVITY_ID, activityId)
            .set(REDEMPTION_EVENT.CREATED_SIGNATURE, signature)
            .set(REDEMPTION_EVENT.CREATED_SLOT, slot)
            .set(REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP, onChainTimestamp)
            .set(REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP, DSL.currentOffsetDateTime())
            .onConflict(REDEMPTION_EVENT.VAULT, REDEMPTION_EVENT.INVESTOR, REDEMPTION_EVENT.PROPOSAL_ID)
            .doNothing()
            .execute()
    }

    override fun markRedemptionSettled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        timestampSeconds: Long,
        settledVtokensBurnedRaw: Long,
        settledUsdcPaidRaw: Long,
        settledVtokenPriceRaw: Long,
        redemptionSettledExitFeeRaw: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.update(REDEMPTION_EVENT)
            .set(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID, activityId)
            .set(REDEMPTION_EVENT.SETTLED_SIGNATURE, signature)
            .set(REDEMPTION_EVENT.SETTLED_SLOT, slot)
            .set(REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP, onChainTimestamp)
            .set(REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP, DSL.currentOffsetDateTime())
            .set(REDEMPTION_EVENT.SETTLED_VTOKENS_BURNED_RAW, settledVtokensBurnedRaw)
            .set(REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW, settledUsdcPaidRaw)
            .set(REDEMPTION_EVENT.SETTLED_VTOKEN_PRICE_RAW, settledVtokenPriceRaw)
            .set(REDEMPTION_EVENT.REDEMPTION_SETTLED_EXIT_FEE_RAW, redemptionSettledExitFeeRaw)
            .where(REDEMPTION_EVENT.VAULT.eq(vault))
            .and(REDEMPTION_EVENT.INVESTOR.eq(investor))
            .and(REDEMPTION_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.isNull())
            .and(
                REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.isNull
                    .or(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.eq(activityId))
            )
            .execute()
    }

    override fun markRedemptionCancelled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        timestampSeconds: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.update(REDEMPTION_EVENT)
            .set(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID, activityId)
            .set(REDEMPTION_EVENT.CANCELLED_SIGNATURE, signature)
            .set(REDEMPTION_EVENT.CANCELLED_SLOT, slot)
            .set(REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP, onChainTimestamp)
            .set(REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP, DSL.currentOffsetDateTime())
            .where(REDEMPTION_EVENT.VAULT.eq(vault))
            .and(REDEMPTION_EVENT.INVESTOR.eq(investor))
            .and(REDEMPTION_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.isNull())
            .and(
                REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.isNull
                    .or(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.eq(activityId))
            )
            .execute()
    }

    override fun isOpenRedemptionAlreadyLinkedToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        vtokenAmountRaw: Long,
        batchSnapshotId: Long,
    ): Boolean {
        return tx.fetchExists(
            tx.selectOne()
                .from(REDEMPTION_EVENT)
                .where(REDEMPTION_EVENT.VAULT.eq(vault))
                .and(REDEMPTION_EVENT.PROPOSAL_ID.eq(proposalId))
                .and(REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW.eq(vtokenAmountRaw))
                .and(REDEMPTION_EVENT.BATCH_SNAPSHOT_ID.eq(batchSnapshotId))
                .and(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.isNull)
                .and(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.isNull)
        )
    }

    override fun linkOpenRedemptionToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        vtokenAmountRaw: Long,
        batchSnapshotId: Long,
    ): Int {
        return tx.update(REDEMPTION_EVENT)
            .set(REDEMPTION_EVENT.BATCH_SNAPSHOT_ID, batchSnapshotId)
            .where(REDEMPTION_EVENT.VAULT.eq(vault))
            .and(REDEMPTION_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW.eq(vtokenAmountRaw))
            .and(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.isNull)
            .and(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.isNull)
            .and(REDEMPTION_EVENT.BATCH_SNAPSHOT_ID.isNull)
            .execute()
    }
}
