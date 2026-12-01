package com.r3.protocol.indexer.derive.handlers.curator

import com.r3.protocol.indexer.derive.dispatch.core.InstructionDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionInstructionAccountParser
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.DepositRedemptionOffset
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToDepositSnapshot
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToRedemptionSnapshot
import com.r3.protocol.indexer.idl.vault.events.RedemptionCancelled
import com.r3.protocol.indexer.idl.vault.events.RedemptionCreated
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import com.r3.protocol.indexer.idl.vault.events.StablecoinOfframped
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import io.github.oshai.kotlinlogging.KotlinLogging
import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey
import kotlin.reflect.KClass

class CuratorHandler(
    private val store: CuratorProposalStateStore,
    private val vaultProgramId: PublicKey,
) : InstructionDeriveHandler() {
    private val logger = KotlinLogging.logger {}

    /**
     * Handles curator-related vault events in the correct event sequence order:
     * 1. Creation (DepositCreated, RedemptionCreated) → inserts a new row with all creation fields
     * 2. Batch-linking (ProposalAdded*Snapshot) → updates batch info on the existing row
     * 3. Settlement/Cancellation → updates status, investor required to find correct row
     */
    override val eventsOfInterest: Set<KClass<out VaultEvent>> = setOf(
        DepositCreated::class,
        StablecoinOfframped::class,
        ProposalAddedToDepositSnapshot::class,
        InvestmentSettled::class,
        RedemptionCreated::class,
        ProposalAddedToRedemptionSnapshot::class,
        RedemptionSettled::class,
        RedemptionCancelled::class,
        DepositRedemptionOffset::class,
    )

    override fun handleInstruction(transaction: Transaction, tx: DSLContext) {
        val accounts = instructionAccounts(transaction)
        var depositSnapshotEventIndex = 0
        var redemptionSnapshotEventIndex = 0

        transaction.events.forEach { event ->
            when (event) {
                is DepositCreated -> depositCreated(transaction, event, tx)

                // intentional naming mismatch - a vault event is incorrectly named "offrampd"
                is StablecoinOfframped -> usdcOfframped(transaction, event, tx, accounts)

                is ProposalAddedToDepositSnapshot -> {
                    proposalAddedToDepositSnapshot(transaction, event, tx, accounts, depositSnapshotEventIndex)
                    depositSnapshotEventIndex += 1
                }

                is InvestmentSettled -> investmentSettled(transaction, event, tx)

                is RedemptionCreated -> redemptionCreated(transaction, event, tx)

                is ProposalAddedToRedemptionSnapshot -> {
                    proposalAddedToRedemptionSnapshot(transaction, event, tx, accounts, redemptionSnapshotEventIndex)
                    redemptionSnapshotEventIndex += 1
                }

                is RedemptionSettled -> redemptionSettled(transaction, event, tx)

                is RedemptionCancelled -> redemptionCancelled(transaction, event, tx)

                is DepositRedemptionOffset -> depositRedemptionOffset(event, tx)

                else -> Unit
            }
        }
    }

    private fun depositCreated(context: Transaction, event: DepositCreated, tx: DSLContext) {
        store.insertDepositCreated(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalAccount = PdaUtils.deriveProposalPda(
                seedPrefix = "investment_proposal",
                vault = event.vault,
                investor = event.investor,
                proposalId = event.proposalId,
                programId = vaultProgramId,
            ),
            proposalId = event.proposalId,
            investor = event.investor,
            timestamp = event.timestamp,
            usdcAmountRaw = event.stablecoinAmount,
        )
    }

    private fun usdcOfframped(
        context: Transaction,
        event: StablecoinOfframped,
        tx: DSLContext,
        accounts: List<String>,
    ) {
        val proposalAccount = accountAt(context, accounts, 2) ?: return
        store.markDepositOfframped(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalAccount = PublicKey.fromBase58Encoded(proposalAccount),
            proposalId = event.proposalId,
            timestamp = event.timestamp,
            usdcAmountRaw = event.stablecoinAmount,
        )
    }

    private fun proposalAddedToDepositSnapshot(
        context: Transaction,
        event: ProposalAddedToDepositSnapshot,
        tx: DSLContext,
        accounts: List<String>,
        eventIndex: Int,
    ) {
        val snapshotAccount = accountAt(context, accounts, 2) ?: return
        val proposalAccount = accountAt(context, accounts, 3 + eventIndex) ?: return
        store.linkDepositBatch(
            tx = tx,
            vault = event.vault,
            proposalAccount = PublicKey.fromBase58Encoded(proposalAccount),
            proposalId = event.proposalId,
            timestamp = event.timestamp,
            usdcAmountRaw = event.stablecoinAmount,
            snapshotId = event.snapshotId,
            snapshotAccount = PublicKey.fromBase58Encoded(snapshotAccount),
        )
    }

    private fun investmentSettled(context: Transaction, event: InvestmentSettled, tx: DSLContext) {
        store.markDepositSettled(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalId = event.proposalId,
            investor = event.investor,
            timestamp = event.timestamp,
            settledUsdcRaw = event.stablecoinAmount,
            settledVtokensMintedRaw = event.vtokensMinted,
            settledVtokenPriceRaw = event.vtokenPrice,
            settlementFeeProfitRaw = event.feeProfit,
        )
    }

    private fun redemptionCreated(context: Transaction, event: RedemptionCreated, tx: DSLContext) {
        store.insertRedemptionCreated(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalAccount = PdaUtils.deriveProposalPda(
                seedPrefix = "redemption_proposal",
                vault = event.vault,
                investor = event.investor,
                proposalId = event.proposalId,
                programId = vaultProgramId,
            ),
            proposalId = event.proposalId,
            investor = event.investor,
            timestamp = event.timestamp,
            vtokenAmountRaw = event.vtokenAmount,
            expectedUsdcRaw = event.expectedStablecoinAmount,
        )
    }

    private fun proposalAddedToRedemptionSnapshot(
        context: Transaction,
        event: ProposalAddedToRedemptionSnapshot,
        tx: DSLContext,
        accounts: List<String>,
        eventIndex: Int,
    ) {
        val snapshotAccount = accountAt(context, accounts, 2) ?: return
        val proposalAccount = accountAt(context, accounts, 3 + eventIndex) ?: return
        store.linkRedemptionBatch(
            tx = tx,
            vault = event.vault,
            proposalAccount = PublicKey.fromBase58Encoded(proposalAccount),
            proposalId = event.proposalId,
            timestamp = event.timestamp,
            vtokenAmount = event.vtokenAmount,
            snapshotId = event.snapshotId,
            snapshotAccount = PublicKey.fromBase58Encoded(snapshotAccount),
        )
    }

    private fun redemptionSettled(context: Transaction, event: RedemptionSettled, tx: DSLContext) {
        store.markRedemptionSettled(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalId = event.proposalId,
            investor = event.investor,
            timestamp = event.timestamp,
            settledUsdcRaw = event.stablecoinPaid,
            settledVtokensBurnedRaw = event.vtokensBurned,
            settledUsdcPaidRaw = event.stablecoinPaid,
            settledVtokenPriceRaw = event.vtokenPrice,
            redemptionExitFeeRaw = event.exitFee,
        )
    }

    private fun redemptionCancelled(context: Transaction, event: RedemptionCancelled, tx: DSLContext) {
        store.markRedemptionCancelled(
            tx = tx,
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            proposalId = event.proposalId,
            investor = event.investor,
            timestamp = event.timestamp,
        )
    }

    private fun depositRedemptionOffset(event: DepositRedemptionOffset, tx: DSLContext) {
        store.addDepositNetted(
            tx = tx,
            vault = event.vault,
            proposalId = event.depositProposalId,
            investor = event.depositor,
            nettedUsdcRawDelta = event.stablecoinAmount,
        )
        store.addRedemptionMatched(
            tx = tx,
            vault = event.vault,
            proposalId = event.redemptionProposalId,
            investor = event.redeemer,
            matchedUsdcRawDelta = event.stablecoinAmount,
        )
    }

    /**
     * Extracts instruction accounts from the transaction.
     *
     * The handler currently extracts accounts by hardcoded indices (0, 1, 2, etc.),
     * assuming they maintain order within Solana's grouping.
     * This relies on client side convention, but may be not guaranteed by the protocol.
     */
    @Suppress("ForbiddenComment")
    // TODO Account extraction should identify accounts by either
    //  deriving expected proposal account PDA from vault + proposalId
    //  or Matching against known account roles/types
    private fun instructionAccounts(context: Transaction): List<String> {
        val instructionIndex = context.selectedInstructionIndex
        return if (instructionIndex == null) {
            logger.warn {
                "curator handler skipped event because instruction index could not be resolved; " +
                    "signature=${context.row.signature}"
            }
            emptyList()
        } else {
            TransactionInstructionAccountParser.extractInstructionAccounts(
                txData = context.row.txData,
                metadataJson = context.row.metadataJson,
                instructionIndex = instructionIndex,
            )
        }
    }

    private fun accountAt(context: Transaction, accounts: List<String>, index: Int): String? {
        val value = accounts.getOrNull(index)
        if (value == null) {
            logger.warn {
                "curator handler skipped event because required instruction account is missing; " +
                    "signature=${context.row.signature}, accountIndex=$index"
            }
        }
        return value
    }
}
