package com.r3.protocol.indexer.derive.handlers.deposit

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface DepositRepository {
    fun insertCreatedDeposit(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        timestampSeconds: Long,
    ): Int

    fun isOpenDepositAlreadyLinkedToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        batchSnapshotId: Long,
    ): Boolean

    fun linkOpenDepositToBatch(
        tx: DSLContext,
        vault: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        batchSnapshotId: Long,
        snapshotActivityId: Long,
        slot: Long,
        timestampSeconds: Long,
    ): Int

    fun markDepositSettled(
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
    ): Int

    fun markDepositRejected(
        tx: DSLContext,
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        usdcAmountRaw: Long,
        timestampSeconds: Long,
    ): Int
}
