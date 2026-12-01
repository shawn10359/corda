package com.r3.protocol.indexer.ingest

import com.r3.corda.lib.solana.core.SolanaUtils
import com.r3.corda.lib.solana.testing.SolanaTestValidator
import com.r3.protocol.indexer.support.IndexerDatabase
import com.r3.protocol.indexer.support.PostgresExtension
import com.r3.protocol.indexer.support.VaultExtension
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.util.concurrent.TimeUnit

/**
 * Lives in its own class so it gets a freshly migrated (cursor-free) database. With no recorded
 * cursor the coordinator runs startup slot discovery, which is the path that fails on an undeployed
 * program id. Sharing a database with a test that has already ingested would leave a cursor behind,
 * skip discovery, and never exercise the failure.
 */
@ExtendWith(PostgresExtension::class)
@ExtendWith(VaultExtension::class)
class StartupFailureIntegrationTest(
    private val database: IndexerDatabase,
    private val testValidator: SolanaTestValidator,
) {
    private var indexerProcess: Process? = null

    @AfterEach
    fun shutdownIndexer() {
        indexerProcess?.destroyForcibly()
    }

    @Test
    fun `exits non-zero when the configured vault program id is not deployed`() {
        val undeployedProgramId = SolanaUtils.randomSigner().publicKey()
        startIndexer(vaultProgramId = undeployedProgramId)

        assertThat(indexerProcess!!.waitFor(30, TimeUnit.SECONDS))
            .withFailMessage("Indexer should have terminated")
            .isTrue
        assertThat(indexerProcess!!.exitValue()).isNotEqualTo(0)
    }

    private fun startIndexer(vaultProgramId: PublicKey) {
        indexerProcess = ProcessBuilder()
            .command(
                "${System.getProperty("java.home")}/bin/java",
                "-Dindexer.vaultProgramId=${vaultProgramId.toBase58()}",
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
}
