package com.r3.protocol.indexer.ingest

import com.r3.corda.lib.solana.testing.SolanaTestValidator
import com.r3.protocol.indexer.getTransactionRaw
import com.r3.protocol.indexer.idl.vault.Vault
import com.r3.protocol.indexer.jooq.tables.records.RawTransactionRecord
import com.r3.protocol.indexer.support.IndexerDatabase
import com.r3.protocol.indexer.support.PostgresExtension
import com.r3.protocol.indexer.support.VaultExtension
import com.r3.protocol.indexer.support.VaultFixture
import net.javacrumbs.jsonunit.assertj.assertThatJson
import org.assertj.core.api.Assertions.assertThat
import org.awaitility.Awaitility.await
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import java.time.Duration.ofSeconds

@ExtendWith(PostgresExtension::class)
@ExtendWith(VaultExtension::class)
class EndToEndIngestionIntegrationTest(
    private val database: IndexerDatabase,
    private val testValidator: SolanaTestValidator,
    vaultFixture: VaultFixture,
) {
    private val testVault = vaultFixture.newVault()

    private var indexerProcess: Process? = null

    @AfterEach
    fun shutdownIndexer() {
        indexerProcess?.destroyForcibly()
    }

    @Test
    fun `backfills missed and failed transactions and resumes without reprocessing after restart`() {
        // A transaction that landed before the indexer started must be picked up by backfill.
        val initSignature = testVault.initialize()
        startIndexer()
        with(assertTransaction(initSignature)) {
            assertThat(succeeded).isTrue
            assertThat(orderInSlot).isEqualTo(0)
        }
        // Backfill starts from the program's deploy slot, so it also picks up the vault's bootstrap transactions
        // (the upgradeable program deploy and initialize_protocol_config) that landed before this init transaction.
        // It also ingests the vault's vToken price feed stream, so the oracle wrapper transaction creating that feed
        // is in too, though it never touches the vault program.
        assertThat(database.rawTransactionCount()).isEqualTo(VaultExtension.BOOTSTRAP_VAULT_TRANSACTIONS + 2)
        assertValidLastProcessedSlot()

        // While the indexer is down, land one successful and one failed (below-minimum) vault transaction.
        stopIndexer()
        val succeededSignature = testVault.submitDepositProposal(proposalId = 1L)
        val failedSignature = testVault.submitDepositProposalBelowMinimum(proposalId = 2L)

        // On restart, backfill catches up on everything missed, preserving each transaction's success or failure.
        // The failed transaction lands last, so asserting it first waits for the successful one to be in too.
        startIndexer()
        assertThat(assertTransaction(failedSignature).succeeded).isFalse
        assertThat(assertTransaction(succeededSignature).succeeded).isTrue
        assertValidLastProcessedSlot()

        // Restarting from a populated cursor resumes cleanly: it backfills the transaction that landed while it was
        // down without regressing the cursor or reprocessing what it already ingested.
        // TODO add a dedicated live-ingestion test: submit a transaction once the indexer is caught up and live, and
        //  assert it is picked up via the websocket. Submitting after a restart here proved flaky because a
        //  transaction landing during the backfill-to-live handoff can fall through the gap.
        val slotBeforeRestart = database.lastProcessedSlot()
        stopIndexer()
        val postRestartProposalSig = testVault.submitDepositProposal(proposalId = 3L)
        startIndexer()
        assertTransaction(postRestartProposalSig)
        assertThat(database.lastProcessedSlot()).isGreaterThan(slotBeforeRestart)
        // No transaction was ingested twice: the unique signature still resolves to a single row, and the one
        // failed transaction was not duplicated.
        assertTransaction(initSignature)
        assertThat(database.failedTransactionCount()).isEqualTo(1)
    }

    private fun startIndexer() {
        indexerProcess = ProcessBuilder()
            .command(
                "${System.getProperty("java.home")}/bin/java",
                "-Dindexer.vaultProgramId=${Vault.DEFAULT_PROGRAM_ID}",
                "-Dindexer.rpcUrl=${testValidator.rpcUrl()}",
                "-Dindexer.websocketUrl=${testValidator.websocketUrl()}",
                "-Dindexer.database.jdbcUrl=${database.dataSource.jdbcUrl}",
                "-Dindexer.database.user=${database.dataSource.username}",
                "-Dindexer.database.password=${database.dataSource.password}",
                "-Dindexer.mode=INGEST",
                "-jar",
                System.getProperty("test.indexer.jar"),
            )
            .inheritIO()
            .start()
    }

    private fun stopIndexer() {
        indexerProcess?.destroyForcibly()?.waitFor()
        indexerProcess = null
    }

    private fun assertTransaction(signature: String): RawTransactionRecord {
        await().atMost(ofSeconds(60)).until { database.isSignatureIndexed(signature) }
        val dbTx = database.rawTransaction(signature)
        val rpcTx = testValidator.client().getTransactionRaw(signature)!!
        assertThat(dbTx.slot).isEqualTo(rpcTx.slot)
        assertThat(dbTx.txData).isEqualTo(rpcTx.transaction)
        assertThatJson(dbTx.metadata.data()).isEqualTo(rpcTx.meta?.toString())
        assertThat(dbTx.version).isEqualTo(rpcTx.version?.toShort())
        assertThat(dbTx.blockTime?.toInstant()?.epochSecond).isEqualTo(rpcTx.blockTime)
        return dbTx
    }

    private fun assertValidLastProcessedSlot() {
        assertThat(database.lastProcessedSlot()).isGreaterThanOrEqualTo(database.latestRawTransactionSlot())
    }
}
