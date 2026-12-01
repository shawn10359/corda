package com.r3.protocol.indexer.ingest

import com.r3.corda.lib.solana.core.AccountManagement
import com.r3.corda.lib.solana.core.tokens.TokenManagement
import com.r3.corda.lib.solana.testing.SolanaTestValidator
import com.r3.protocol.indexer.IngestIndexerSettings
import com.r3.protocol.indexer.idl.vault.Vault
import com.r3.protocol.indexer.support.IndexerDatabase
import com.r3.protocol.indexer.support.PostgresExtension
import com.r3.protocol.indexer.support.VaultExtension
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import org.assertj.core.api.Assertions.assertThat
import org.awaitility.Awaitility.await
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.rpc.json.http.client.SolanaRpcClient
import java.time.Duration.ofSeconds
import com.r3.corda.lib.solana.core.tokens.TokenProgram as CordaTokenProgram
import software.sava.solana.programs.token.TokenProgram as SplTokenProgram

/**
 * Proves that a plain (unchecked) SPL `Transfer` — which never references its mint, unlike
 * `TransferChecked` — is captured by the vToken-mint stream's
 * [com.r3.protocol.indexer.ingest.sources.rpc.TokenAccountChangeSource], which watches token
 * *account* state rather than log mentions of the mint.
 *
 * Uses a throwaway SPL mint the test fully controls, not a real vault's vToken mint: the vault's
 * vtoken mint authority is a program-derived address only the vault program can sign for, and
 * driving a real settlement (mint issuance) requires curator-backend/investor-backend and a price
 * oracle feed, well beyond what this suite talks to. Ingestion doesn't care what a mint represents
 * — [startIngestionPipeline] takes an explicit `vtokenMints` list — so a plain test mint exercises
 * the exact same stream wiring a real vToken mint would.
 *
 * Runs the pipeline in-process (not the subprocess pattern the other integration tests in this
 * package use) since this is a pure ingestion-mechanism check, not a process-lifecycle one — no
 * production startup code needed to change to make this possible.
 */
@ExtendWith(PostgresExtension::class)
@ExtendWith(VaultExtension::class)
class PlainTransferCaptureIntegrationTest(
    private val database: IndexerDatabase,
    private val testValidator: SolanaTestValidator,
) {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var ingestResult: IngestStartResult? = null

    @AfterEach
    fun shutdownPipeline() = runBlocking {
        runCatching { ingestResult?.pipeline?.close() }
        runCatching { ingestResult?.driverJob?.cancelAndJoin() }
        appScope.cancel()
    }

    @Test
    fun `plain unchecked Transfer of a tracked mint is ingested`() {
        val solanaClient = testValidator.client()
        val tokens = TokenManagement(solanaClient)
        val accounts = AccountManagement(solanaClient)

        val mintAuthority = accounts.fundNewAccount(10)
        val mint = tokens.createToken(
            payer = mintAuthority,
            tokenProgram = CordaTokenProgram.TOKEN,
            mintAuthority = mintAuthority.publicKey(),
            decimals = MINT_DECIMALS,
        )

        val senderOwner = accounts.fundNewAccount(10)
        val recipientOwner = accounts.fundNewAccount(10)
        val senderAta = tokens.createAssociatedTokenAccount(mintAuthority, mint, senderOwner.publicKey())
        val recipientAta = tokens.createAssociatedTokenAccount(mintAuthority, mint, recipientOwner.publicKey())
        tokens.mintTo(
            tokenAccount = senderAta,
            tokenMint = mint,
            mintAuthority = mintAuthority,
            amount = MINTED_AMOUNT,
        )

        ingestResult = startIngestionPipeline(
            vaultProgramId = Vault.DEFAULT_PROGRAM_ID,
            settings = IngestIndexerSettings(
                slotPollIntervalMs = 200L,
                slotCompletionLagMs = 200L,
                backfillBatchSizeSlots = 0,
            ),
            dataSource = database.dataSource,
            solanaClient = solanaClient,
            vtokenMints = listOf(mint),
            vtokenPriceFeeds = emptyList(),
            appScope = appScope,
        )

        // Wait until backfill has caught up to (near) the current tip before submitting the
        // transfer, so it's captured by the live subscription rather than raced against the
        // backfill-to-live handoff. ignoreExceptions() so a transient failure early on (e.g. the
        // DB pool or RPC connection still warming up) is retried instead of failing the wait
        // immediately — Awaitility does not retry past an exception by default.
        await().atMost(ofSeconds(60)).ignoreExceptions().until {
            val currentSlot = solanaClient.call(SolanaRpcClient::getSlot)
            database.lastProcessedSlot() >= currentSlot - LIVE_CATCH_UP_SLOT_LAG
        }

        val transferInstruction = SplTokenProgram.transfer(
            CordaTokenProgram.TOKEN.invokedAccount(),
            senderAta,
            recipientAta,
            TRANSFER_AMOUNT,
            senderOwner.publicKey(),
        )
        val transferSignature = solanaClient.sendAndConfirm(
            { it.createTransaction(transferInstruction) },
            senderOwner,
        ).signature

        await().atMost(ofSeconds(60)).ignoreExceptions().until { database.isSignatureIndexed(transferSignature) }
        assertThat(database.rawTransaction(transferSignature).succeeded).isTrue()
    }

    private companion object {
        const val MINT_DECIMALS = 6
        const val MINTED_AMOUNT = 1_000_000L
        const val TRANSFER_AMOUNT = 250_000L
        const val LIVE_CATCH_UP_SLOT_LAG = 2L
    }
}
