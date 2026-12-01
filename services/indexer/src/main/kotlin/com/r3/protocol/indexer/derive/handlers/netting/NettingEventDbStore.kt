package com.r3.protocol.indexer.derive.handlers.netting

import com.r3.protocol.indexer.jooq.tables.NettingDepositAggregate.Companion.NETTING_DEPOSIT_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.NettingEvent.Companion.NETTING_EVENT
import com.r3.protocol.indexer.jooq.tables.NettingRedemptionAggregate.Companion.NETTING_REDEMPTION_AGGREGATE
import org.jooq.DSLContext
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset

class NettingEventDbStore : NettingEventStore {
    override fun upsertMatchedDepositRedemption(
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
    ) {
        val onChainTimestamp: OffsetDateTime = Instant.ofEpochSecond(timestampSeconds).atOffset(ZoneOffset.UTC)
        tx.insertInto(NETTING_EVENT)
            .set(NETTING_EVENT.SIGNATURE, signature)
            .set(NETTING_EVENT.SLOT, slot)
            .set(NETTING_EVENT.VAULT, vault)
            .set(NETTING_EVENT.DEPOSITOR, depositor)
            .set(NETTING_EVENT.REDEEMER, redeemer)
            .set(NETTING_EVENT.DEPOSIT_PROPOSAL_ID, depositProposalId)
            .set(NETTING_EVENT.REDEMPTION_PROPOSAL_ID, redemptionProposalId)
            .set(NETTING_EVENT.USDC_AMOUNT_RAW, usdcAmountRaw)
            .set(NETTING_EVENT.VTOKEN_AMOUNT_RAW, vtokenAmountRaw)
            .set(NETTING_EVENT.VTOKEN_PRICE_RAW, vtokenPriceRaw)
            .set(NETTING_EVENT.DEPOSIT_SETTLED, depositSettled)
            .set(NETTING_EVENT.REDEMPTION_SETTLED, redemptionSettled)
            .set(NETTING_EVENT.ON_CHAIN_TIMESTAMP, onChainTimestamp)
            .execute()

        updateDepositNettingAggregate(
            dsl = tx,
            vault = vault,
            depositor = depositor,
            depositProposalId = depositProposalId,
        )
        updateRedemptionNettingAggregate(
            dsl = tx,
            vault = vault,
            redeemer = redeemer,
            redemptionProposalId = redemptionProposalId,
        )
    }
}

private fun updateDepositNettingAggregate(
    dsl: DSLContext,
    vault: PublicKey,
    depositor: PublicKey,
    depositProposalId: Long,
) {
    val totalNettedUsdc = dsl.select(DSL.coalesce(DSL.sum(NETTING_EVENT.USDC_AMOUNT_RAW), 0L))
        .from(NETTING_EVENT)
        .where(NETTING_EVENT.VAULT.eq(vault))
        .and(NETTING_EVENT.DEPOSITOR.eq(depositor))
        .and(NETTING_EVENT.DEPOSIT_PROPOSAL_ID.eq(depositProposalId))
        .fetchOne(0, Long::class.java) ?: 0L

    dsl.insertInto(NETTING_DEPOSIT_AGGREGATE)
        .set(NETTING_DEPOSIT_AGGREGATE.VAULT, vault)
        .set(NETTING_DEPOSIT_AGGREGATE.DEPOSITOR, depositor)
        .set(NETTING_DEPOSIT_AGGREGATE.DEPOSIT_PROPOSAL_ID, depositProposalId)
        .set(NETTING_DEPOSIT_AGGREGATE.NETTED_USDC_RAW, totalNettedUsdc)
        .set(NETTING_DEPOSIT_AGGREGATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
        .onConflict(
            NETTING_DEPOSIT_AGGREGATE.VAULT,
            NETTING_DEPOSIT_AGGREGATE.DEPOSITOR,
            NETTING_DEPOSIT_AGGREGATE.DEPOSIT_PROPOSAL_ID,
        )
        .doUpdate()
        .set(NETTING_DEPOSIT_AGGREGATE.NETTED_USDC_RAW, DSL.excluded(NETTING_DEPOSIT_AGGREGATE.NETTED_USDC_RAW))
        .set(NETTING_DEPOSIT_AGGREGATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
        .execute()
}

private fun updateRedemptionNettingAggregate(
    dsl: DSLContext,
    vault: PublicKey,
    redeemer: PublicKey,
    redemptionProposalId: Long,
) {
    val totalNettedVtokens = dsl.select(DSL.coalesce(DSL.sum(NETTING_EVENT.VTOKEN_AMOUNT_RAW), 0L))
        .from(NETTING_EVENT)
        .where(NETTING_EVENT.VAULT.eq(vault))
        .and(NETTING_EVENT.REDEEMER.eq(redeemer))
        .and(NETTING_EVENT.REDEMPTION_PROPOSAL_ID.eq(redemptionProposalId))
        .fetchOne(0, Long::class.java) ?: 0L

    dsl.insertInto(NETTING_REDEMPTION_AGGREGATE)
        .set(NETTING_REDEMPTION_AGGREGATE.VAULT, vault)
        .set(NETTING_REDEMPTION_AGGREGATE.REDEEMER, redeemer)
        .set(NETTING_REDEMPTION_AGGREGATE.REDEMPTION_PROPOSAL_ID, redemptionProposalId)
        .set(NETTING_REDEMPTION_AGGREGATE.NETTED_VTOKENS_RAW, totalNettedVtokens)
        .set(NETTING_REDEMPTION_AGGREGATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
        .onConflict(
            NETTING_REDEMPTION_AGGREGATE.VAULT,
            NETTING_REDEMPTION_AGGREGATE.REDEEMER,
            NETTING_REDEMPTION_AGGREGATE.REDEMPTION_PROPOSAL_ID,
        )
        .doUpdate()
        .set(
            NETTING_REDEMPTION_AGGREGATE.NETTED_VTOKENS_RAW,
            DSL.excluded(NETTING_REDEMPTION_AGGREGATE.NETTED_VTOKENS_RAW),
        )
        .set(NETTING_REDEMPTION_AGGREGATE.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
        .execute()
}
