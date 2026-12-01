package com.r3.protocol.indexer.derive

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.derive.dispatch.core.DeriveDispatcher
import com.r3.protocol.indexer.derive.dispatch.parsing.RawTransactionContextParser
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionLogParser
import com.r3.protocol.indexer.derive.dispatch.parsing.VaultEventFilter
import com.r3.protocol.indexer.derive.handlers.curator.CuratorHandler
import com.r3.protocol.indexer.derive.handlers.curator.CuratorProposalStateDbStore
import com.r3.protocol.indexer.derive.handlers.deposit.DepositDbRepository
import com.r3.protocol.indexer.derive.handlers.deposit.DepositHandler
import com.r3.protocol.indexer.derive.source.db.DeriveDispatcherCursorDbStore
import com.r3.protocol.indexer.derive.source.db.SucceededRawTransactionDbStore
import com.r3.protocol.indexer.idl.vault.Vault
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.ingest.core.Driver
import com.r3.protocol.indexer.ingest.core.FailFastCoordinator
import com.r3.protocol.indexer.ingest.core.SlotWatermarkTracker
import com.r3.protocol.indexer.ingest.core.Stream
import com.r3.protocol.indexer.ingest.repository.db.DbIngestionRepository
import com.r3.protocol.indexer.ingest.sources.decorator.FailFastStartupLiveSource
import com.r3.protocol.indexer.ingest.sources.decorator.IdleProgressWatchdogSource
import com.r3.protocol.indexer.ingest.sources.rpc.RpcBackfillSource
import com.r3.protocol.indexer.ingest.sources.rpc.RpcSlotDiscoverer
import com.r3.protocol.indexer.ingest.sources.rpc.WebsocketSource
import com.r3.protocol.indexer.support.IndexerDatabase
import com.r3.protocol.indexer.support.PostgresExtension
import com.r3.protocol.indexer.support.VaultExtension
import com.r3.protocol.indexer.support.VaultFixture
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertNotNull
import org.junit.jupiter.api.extension.ExtendWith
import kotlin.time.Duration.Companion.milliseconds

// Submits a `create_investment_proposal` transaction to local Solana validator,
// Driver ingests the transaction  and DeriveDispatcher should process it into `deposit_event` table.
// The ingestion part overlaps with IngestionIntegrationTest, it is prerequisite here and uses other vault instruction.
@ExtendWith(PostgresExtension::class)
@ExtendWith(VaultExtension::class)
class DeriveIntegrationTest(
    private val database: IndexerDatabase,
    private val client: SolanaClient,
    vaultFixture: VaultFixture,
) {
    private val testVault = vaultFixture.initializeNewVault()

    @Test
    fun `deposit event is written to derived table after ingest and derive`() {
        runBlocking {
            val investor = testVault.whitelistInvestor()
            val proposalSignature = testVault.submitDepositProposal(
                usdcAmountRaw = 25_000_000L,
                proposalId = 1L,
                investor
            )

            val ingestHandle = startIngest(parentScope = this)
            var deriveProcessor: DeriveDispatcher? = null
            try {
                deriveProcessor = DeriveDispatcher(
                    rawTransactionSource = SucceededRawTransactionDbStore(database.dataSource),
                    cursorStore = DeriveDispatcherCursorDbStore(database.dataSource),
                    processorName = "deposit-derive-integration-test",
                    handlers = listOf(DepositHandler(DepositDbRepository())),
                    vaultProgramId = Vault.DEFAULT_PROGRAM_ID,
                    eventFilter = VaultEventFilter(setOf(testVault.vaultPda)),
                    transactionDataSource = database.dataSource,
                    pollIntervalMs = 100,
                ).also { it.start() }

                withTimeout(20_000.milliseconds) {
                    while (!database.isSignatureIndexed(proposalSignature)) {
                        delay(250.milliseconds)
                    }
                }

                val metadata = database.fetchRawMetadata(proposalSignature)
                assertNotNull(metadata, "expected raw metadata")
                val decodedEvents = RawTransactionContextParser
                    .parseVaultEvents(TransactionLogParser.extractLogMessages(metadata), Vault.DEFAULT_PROGRAM_ID)
                assertTrue(
                    decodedEvents.any { it is DepositCreated },
                    "expected DepositCreated in raw metadata for signature=$proposalSignature" +
                        "\nraw metadata: $metadata",
                )

                withTimeout(20_000.milliseconds) {
                    while (!database.hasDepositCreatedForSignature(proposalSignature)) {
                        delay(200.milliseconds)
                    }
                }

                val derived = database.loadDepositEventByCreatedSignature(proposalSignature)
                assertNotNull(derived, "expected derive row for signature")

                assertEquals(
                    25_000_000L,
                    derived.usdcAmountRaw,
                    "expected derive to persist create_investment_proposal USDC amount",
                )
                assertEquals(1L, derived.proposalId)
                assertEquals(testVault.vaultPda, derived.vault)
                assertEquals(investor.publicKey(), derived.investor)
            } finally {
                deriveProcessor?.stop()
                ingestHandle.close()
            }
        }
    }

    @Test
    fun `curator deposit proposal is written to curator table after DepositCreated event`() {
        runBlocking {
            val investor = testVault.whitelistInvestor()
            val proposalSignature = testVault.submitDepositProposal(
                usdcAmountRaw = 10_000_000L,
                proposalId = 2L,
                investor
            )

            val ingestHandle = startIngest(parentScope = this)
            var deriveProcessor: DeriveDispatcher? = null
            try {
                deriveProcessor = DeriveDispatcher(
                    rawTransactionSource = SucceededRawTransactionDbStore(database.dataSource),
                    cursorStore = DeriveDispatcherCursorDbStore(database.dataSource),
                    processorName = "curator-derive-integration-test",
                    handlers = listOf(CuratorHandler(CuratorProposalStateDbStore(), Vault.DEFAULT_PROGRAM_ID)),
                    vaultProgramId = Vault.DEFAULT_PROGRAM_ID,
                    eventFilter = VaultEventFilter(setOf(testVault.vaultPda)),
                    transactionDataSource = database.dataSource,
                    pollIntervalMs = 100,
                ).also { it.start() }

                withTimeout(20_000.milliseconds) {
                    while (!database.isSignatureIndexed(proposalSignature)) {
                        delay(250.milliseconds)
                    }
                }

                withTimeout(20_000.milliseconds) {
                    while (!database.hasCuratorDepositForSignature(proposalSignature)) {
                        delay(200.milliseconds)
                    }
                }

                val derived = database.loadCuratorDepositByCreatedSignature(proposalSignature)
                assertNotNull(derived, "expected curator_proposal_state row for signature")

                assertEquals(testVault.vaultPda, derived.vault, "vault should match")
                assertEquals(investor.publicKey(), derived.investor, "investor should match")
                assertEquals(2L, derived.proposalId, "proposalId should match")
                assertEquals(10_000_000L, derived.usdcAmountRaw, "USDC amount should match")
                assertEquals("PENDING", derived.status, "new deposit proposal should have PENDING status")
                assertEquals("DEPOSIT", derived.proposalType, "proposal type should be DEPOSIT")
            } finally {
                deriveProcessor?.stop()
                ingestHandle.close()
            }
        }
    }

    /**
     * Wires up and launches the ingest [Driver] (backfill + live websocket sources) in-process against the test
     * database. The returned [IngestHandle] must be closed (e.g. in a `finally`) to release its resources.
     */
    private suspend fun startIngest(parentScope: CoroutineScope): IngestHandle {
        val vaultProgramId = Vault.DEFAULT_PROGRAM_ID
        val durableRepository = DbIngestionRepository(dataSource = database.dataSource, parentScope = parentScope)
        durableRepository.start()

        val coordinator = FailFastCoordinator(
            streams = setOf(Stream(vaultProgramId)),
            slotStore = durableRepository,
            progressTracker = SlotWatermarkTracker(setOf(Stream(vaultProgramId))),
            bootstrapSlotDiscoverer = RpcSlotDiscoverer(client, vaultProgramId),
        )
        val liveSource = IdleProgressWatchdogSource(
            delegate = FailFastStartupLiveSource(WebsocketSource(client, vaultProgramId)),
            slotPollIntervalMs = 50,
            slotCompletionLagMs = 0,
            watchdogIdleWindowMs = 24 * 60 * 60 * 1_000, // effectively disable the watchdog
        )
        val driver = Driver(
            liveSource = liveSource,
            backfillSource = RpcBackfillSource(client, vaultProgramId),
            coordinator = coordinator,
            stream = Stream(vaultProgramId),
            slotPollIntervalMs = 50,
            slotCompletionLagMs = 0,
        )
        val driverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val driverJob = driverScope.launch { driver.run() }
        return IngestHandle(durableRepository, liveSource, driverScope, driverJob)
    }

    /** Holds the running ingest pipeline and allows it to be shut down cleanly. */
    private class IngestHandle(
        private val durableRepository: DbIngestionRepository,
        private val liveSource: IdleProgressWatchdogSource,
        private val driverScope: CoroutineScope,
        private val driverJob: Job,
    ) {
        suspend fun close() {
            driverJob.cancel()
            driverScope.cancel()
            liveSource.close()
            durableRepository.close()
        }
    }
}
