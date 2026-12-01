package com.r3.protocol.indexer.derive.handlers.redemption

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToRedemptionSnapshot
import com.r3.protocol.indexer.idl.vault.events.RedemptionCancelled
import com.r3.protocol.indexer.idl.vault.events.RedemptionCreated
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import io.github.oshai.kotlinlogging.KotlinLogging
import org.jooq.DSLContext

class RedemptionHandler(
    private val repository: RedemptionRepository,
) : EventDeriveHandler() {
    private val logger = KotlinLogging.logger {}

    override val eventRoutes = eventRoutes {
        add(::redemptionCreated)
        add(::redemptionSettled)
        add(::redemptionCancelled)
        add(::proposalAddedToSnapshot)
    }

    private fun redemptionCreated(context: Transaction, event: RedemptionCreated, tx: DSLContext) {
        val row = context.row
        val inserted = repository.insertCreatedRedemption(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            vtokenAmountRaw = event.vtokenAmount,
            usdcExpectedRaw = event.expectedStablecoinAmount,
            timestampSeconds = event.timestamp,
        )
        if (inserted == 0) {
            logger.warn {
                "redemption created event conflicts with an existing row and was ignored; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun redemptionSettled(context: Transaction, event: RedemptionSettled, tx: DSLContext) {
        val row = context.row
        val updated = repository.markRedemptionSettled(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            timestampSeconds = event.timestamp,
            settledVtokensBurnedRaw = event.vtokensBurned,
            settledUsdcPaidRaw = event.stablecoinPaid,
            settledVtokenPriceRaw = event.vtokenPrice,
            redemptionSettledExitFeeRaw = event.exitFee,
        )
        if (updated == 0) {
            logger.warn {
                "settlement could not be matched to an open redemption row; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun redemptionCancelled(context: Transaction, event: RedemptionCancelled, tx: DSLContext) {
        val row = context.row
        val updated = repository.markRedemptionCancelled(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            timestampSeconds = event.timestamp,
        )
        if (updated == 0) {
            logger.warn {
                "cancellation could not be matched to an open redemption row; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun proposalAddedToSnapshot(
        context: Transaction,
        event: ProposalAddedToRedemptionSnapshot,
        tx: DSLContext,
    ) {
        val row = context.row
        val alreadyLinked = repository.isOpenRedemptionAlreadyLinkedToBatch(
            tx = tx,
            vault = event.vault,
            proposalId = event.proposalId,
            vtokenAmountRaw = event.vtokenAmount,
            batchSnapshotId = event.snapshotId,
        )
        if (alreadyLinked) {
            logger.warn {
                "redemption batch is already linked to a redemption row; id=${row.id}, " +
                    "vault=${event.vault}, proposalId=${event.proposalId}, batchSnapshotId=${event.snapshotId}"
            }
            return
        }

        val updated = repository.linkOpenRedemptionToBatch(
            tx = tx,
            vault = event.vault,
            proposalId = event.proposalId,
            vtokenAmountRaw = event.vtokenAmount,
            batchSnapshotId = event.snapshotId,
        )
        if (updated == 0) {
            logger.warn {
                "redemption batch link could not be matched to an open redemption row; id=${row.id}, " +
                    "vault=${event.vault}, proposalId=${event.proposalId}, batchSnapshotId=${event.snapshotId}"
            }
        }
    }
}
