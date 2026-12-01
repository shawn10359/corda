package com.r3.protocol.indexer.derive.handlers.redemption

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface RedemptionRepository {
    fun insertCreatedRedemption(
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
    ): Int

    fun markRedemptionSettled(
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
    ): Int

    fun markRedemptionCancelled(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        timestampSeconds: Long,
    ): Int

    fun isOpenRedemptionAlreadyLinkedToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        vtokenAmountRaw: Long,
        batchSnapshotId: Long,
    ): Boolean

    fun linkOpenRedemptionToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        vtokenAmountRaw: Long,
        batchSnapshotId: Long,
    ): Int
}
