package com.r3.protocol.indexer.derive.handlers.netting

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface NettingEventStore {
    fun upsertMatchedDepositRedemption(
        tx: DSLContext,
        signature: String,
        slot: Long,
        vault: PublicKey,
        depositor: PublicKey,
        redeemer: PublicKey,
        depositProposalId: Long,
        redemptionProposalId: Long,
        usdcAmountRaw: Long,
        vtokenAmountRaw: Long,
        vtokenPriceRaw: Long,
        depositSettled: Boolean,
        redemptionSettled: Boolean,
        timestampSeconds: Long,
    )
}
