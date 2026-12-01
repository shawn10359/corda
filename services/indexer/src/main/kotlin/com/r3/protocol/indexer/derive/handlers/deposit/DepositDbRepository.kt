package com.r3.protocol.indexer.derive.handlers.deposit

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.DepositEvent.Companion.DEPOSIT_EVENT
import org.jooq.DSLContext
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey

class DepositDbRepository : DepositRepository {
    override fun insertCreatedDeposit(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        timestampSeconds: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.insertInto(DEPOSIT_EVENT)
            .set(DEPOSIT_EVENT.VAULT, vault)
            .set(DEPOSIT_EVENT.INVESTOR, investor)
            .set(DEPOSIT_EVENT.PROPOSAL_ID, proposalId)
            .set(DEPOSIT_EVENT.USDC_AMOUNT_RAW, usdcAmountRaw)
            .set(DEPOSIT_EVENT.CREATED_ACTIVITY_ID, activityId)
            .set(DEPOSIT_EVENT.CREATED_SIGNATURE, signature)
            .set(DEPOSIT_EVENT.CREATED_SLOT, slot)
            .set(DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_TIMESTAMP, onChainTimestamp)
            .set(DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP, DSL.currentOffsetDateTime())
            .onConflict(DEPOSIT_EVENT.VAULT, DEPOSIT_EVENT.INVESTOR, DEPOSIT_EVENT.PROPOSAL_ID)
            .doNothing()
            .execute()
    }

    override fun isOpenDepositAlreadyLinkedToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        batchSnapshotId: Long,
    ): Boolean {
        return tx.fetchExists(
            tx.selectOne()
                .from(DEPOSIT_EVENT)
                .where(DEPOSIT_EVENT.VAULT.eq(vault))
                .and(DEPOSIT_EVENT.PROPOSAL_ID.eq(proposalId))
                .and(DEPOSIT_EVENT.USDC_AMOUNT_RAW.eq(usdcAmountRaw))
                .and(DEPOSIT_EVENT.BATCH_SNAPSHOT_ID.eq(batchSnapshotId))
                .and(DEPOSIT_EVENT.SETTLED_ACTIVITY_ID.isNull())
                .and(DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP.isNull)
        )
    }

    override fun linkOpenDepositToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        batchSnapshotId: Long,
        snapshotActivityId: Long,
        slot: Long,
        timestampSeconds: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.update(DEPOSIT_EVENT)
            .set(DEPOSIT_EVENT.BATCH_SNAPSHOT_ID, batchSnapshotId)
            .set(DEPOSIT_EVENT.SNAPSHOT_ACTIVITY_ID, snapshotActivityId)
            .set(DEPOSIT_EVENT.SNAPSHOT_SLOT, slot)
            .set(DEPOSIT_EVENT.ON_CHAIN_BATCH_SNAPSHOT_TIMESTAMP, onChainTimestamp)
            .set(DEPOSIT_EVENT.INDEXER_BATCH_SNAPSHOT_TIMESTAMP, DSL.currentOffsetDateTime())
            .where(DEPOSIT_EVENT.VAULT.eq(vault))
            .and(DEPOSIT_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(DEPOSIT_EVENT.USDC_AMOUNT_RAW.eq(usdcAmountRaw))
            .and(DEPOSIT_EVENT.SETTLED_ACTIVITY_ID.isNull())
            .and(DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP.isNull)
            .and(DEPOSIT_EVENT.BATCH_SNAPSHOT_ID.isNull)
            .execute()
    }

    override fun markDepositSettled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        timestampSeconds: Long,
        vtokensMintedRaw: Long,
        investmentSettledFeeProfitRaw: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.update(DEPOSIT_EVENT)
            .set(DEPOSIT_EVENT.SETTLED_ACTIVITY_ID, activityId)
            .set(DEPOSIT_EVENT.SETTLED_SIGNATURE, signature)
            .set(DEPOSIT_EVENT.SETTLED_SLOT, slot)
            .set(DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP, onChainTimestamp)
            .set(DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP, DSL.currentOffsetDateTime())
            .set(DEPOSIT_EVENT.SETTLED_VTOKENS_MINTED_RAW, vtokensMintedRaw)
            .set(DEPOSIT_EVENT.INVESTMENT_SETTLED_FEE_PROFIT_RAW, investmentSettledFeeProfitRaw)
            .where(DEPOSIT_EVENT.VAULT.eq(vault))
            .and(DEPOSIT_EVENT.INVESTOR.eq(investor))
            .and(DEPOSIT_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(DEPOSIT_EVENT.USDC_AMOUNT_RAW.eq(usdcAmountRaw))
            .and(
                DEPOSIT_EVENT.SETTLED_ACTIVITY_ID.isNull
                    .or(DEPOSIT_EVENT.SETTLED_ACTIVITY_ID.eq(activityId))
            )
            .execute()
    }

    override fun markDepositRejected(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        timestampSeconds: Long,
    ): Int {
        val onChainTimestamp = epochSecondsToUtc(timestampSeconds)
        return tx.update(DEPOSIT_EVENT)
            .set(DEPOSIT_EVENT.REJECTED_ACTIVITY_ID, activityId)
            .set(DEPOSIT_EVENT.REJECTED_SLOT, slot)
            .set(DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP, onChainTimestamp)
            .set(DEPOSIT_EVENT.INDEXER_DEPOSIT_REJECTION_TIMESTAMP, DSL.currentOffsetDateTime())
            .where(DEPOSIT_EVENT.VAULT.eq(vault))
            .and(DEPOSIT_EVENT.INVESTOR.eq(investor))
            .and(DEPOSIT_EVENT.PROPOSAL_ID.eq(proposalId))
            .and(DEPOSIT_EVENT.USDC_AMOUNT_RAW.eq(usdcAmountRaw))
            .and(DEPOSIT_EVENT.SETTLED_ACTIVITY_ID.isNull())
            .and(
                DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP.isNull
                    .or(DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP.eq(onChainTimestamp))
            )
            .and(
                DEPOSIT_EVENT.REJECTED_ACTIVITY_ID.isNull
                    .or(DEPOSIT_EVENT.REJECTED_ACTIVITY_ID.eq(activityId))
            )
            .execute()
    }
}
