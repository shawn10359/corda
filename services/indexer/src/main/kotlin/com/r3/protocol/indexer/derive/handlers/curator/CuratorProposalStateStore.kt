package com.r3.protocol.indexer.derive.handlers.curator

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface CuratorProposalStateStore {

    fun insertDepositCreated(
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
    )

    fun markDepositOfframped(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        usdcAmountRaw: Long,
    )

    fun linkDepositBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        usdcAmountRaw: Long,
        snapshotId: Long,
        snapshotAccount: PublicKey,
    )

    fun markDepositSettled(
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
    )

    fun insertRedemptionCreated(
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
    )

    fun linkRedemptionBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalAccount: PublicKey,
        proposalId: Long,
        timestamp: Long,
        vtokenAmount: Long,
        snapshotId: Long,
        snapshotAccount: PublicKey,
    )

    fun markRedemptionSettled(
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
    )

    fun markRedemptionCancelled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        timestamp: Long,
    )

    fun addDepositNetted(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        nettedUsdcRawDelta: Long,
    )

    fun addRedemptionMatched(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        investor: PublicKey,
        matchedUsdcRawDelta: Long,
    )
}
