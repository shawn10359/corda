package com.r3.protocol.indexer.derive.handlers.deposit

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.InvestmentRejected
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToDepositSnapshot
import io.github.oshai.kotlinlogging.KotlinLogging
import org.jooq.DSLContext

/**
 * Deposit lifecycle handler for derive dispatcher migration.
 */
class DepositHandler(
    private val repository: DepositRepository,
) : EventDeriveHandler() {
    private val logger = KotlinLogging.logger {}

    override val eventRoutes = eventRoutes {
        add(::depositCreated)
        add(::investmentSettled)
        add(::investmentRejected)
        add(::proposalAddedToSnapshot)
    }

    private fun depositCreated(context: Transaction, event: DepositCreated, tx: DSLContext) {
        val row = context.row
        val inserted = repository.insertCreatedDeposit(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            usdcAmountRaw = event.stablecoinAmount,
            timestampSeconds = event.timestamp,
        )
        if (inserted == 0) {
            logger.warn {
                "deposit created event conflicts with an existing row and was ignored; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun investmentSettled(context: Transaction, event: InvestmentSettled, tx: DSLContext) {
        val row = context.row
        val updated = repository.markDepositSettled(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            usdcAmountRaw = event.stablecoinAmount,
            timestampSeconds = event.timestamp,
            vtokensMintedRaw = event.vtokensMinted,
            investmentSettledFeeProfitRaw = event.feeProfit,
        )
        if (updated == 0) {
            logger.warn {
                "settlement could not be matched to an open deposit row; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun investmentRejected(context: Transaction, event: InvestmentRejected, tx: DSLContext) {
        val row = context.row
        val updated = repository.markDepositRejected(
            tx = tx,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            vault = event.vault,
            investor = event.investor,
            proposalId = event.proposalId,
            usdcAmountRaw = event.stablecoinRefunded,
            timestampSeconds = event.timestamp,
        )
        if (updated == 0) {
            logger.warn {
                "rejection could not be matched to an open deposit row; id=${row.id}, " +
                    "investor=${event.investor}, vault=${event.vault}, proposalId=${event.proposalId}."
            }
        }
    }

    private fun proposalAddedToSnapshot(context: Transaction, event: ProposalAddedToDepositSnapshot, tx: DSLContext) {
        val row = context.row
        val alreadyLinked = repository.isOpenDepositAlreadyLinkedToBatch(
            tx = tx,
            vault = event.vault,
            proposalId = event.proposalId,
            usdcAmountRaw = event.stablecoinAmount,
            batchSnapshotId = event.snapshotId,
        )
        if (alreadyLinked) {
            logger.warn {
                "deposit batch is already linked to a deposit row; id=${row.id}, " +
                    "vault=${event.vault}, proposalId=${event.proposalId}, batchSnapshotId=${event.snapshotId}"
            }
            return
        }

        val updated = repository.linkOpenDepositToBatch(
            tx = tx,
            vault = event.vault,
            proposalId = event.proposalId,
            usdcAmountRaw = event.stablecoinAmount,
            batchSnapshotId = event.snapshotId,
            snapshotActivityId = row.id,
            slot = row.slot,
            timestampSeconds = event.timestamp,
        )
        if (updated == 0) {
            logger.warn {
                "deposit batch link could not be matched to an open deposit row; id=${row.id}, " +
                    "vault=${event.vault}, proposalId=${event.proposalId}, batchSnapshotId=${event.snapshotId}"
            }
        }
    }
}
