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
 * Lives in its own class so it gets a freshly migrated (cursor-free) database — same reasoning
 * as [com.r3.protocol.indexer.support.PostgresExtension]'s doc and [StartupFailureIntegrationTest]:
 * `PostgresExtension`/`VaultExtension` migrate and deploy once per class (`beforeAll`), so a
 * second `@Test` sharing [PlainTransferCaptureIntegrationTest]'s class would inherit its
 * already-advanced cursor and never exercise startup discovery.
 *
 * Proves that a plain (unchecked) `Transfer` which landed entirely *before* the indexer ever
 * started is still recovered by [com.r3.protocol.indexer.ingest.sources.rpc.HolderEnumerationBackfillSource],
 * not just while live. The transfer is submitted before [startIngestionPipeline] is ever
 * called, so there is no possible live-path capture — the only way it can end up indexed is
 * startup backfill.
 */
@ExtendWith(PostgresExtension::class)
@ExtendWith(VaultExtension::class)
class PlainTransferBackfillCaptureIntegrationTest(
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
    fun `plain unchecked Transfer that landed before the indexer ever started is recovered by backfill`() {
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

        // Submitted before the pipeline exists at all: no live subscription is running yet, so
        // this can only ever be recovered via startup backfill, never the live path.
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

        // Driver computes its backfill toSlot as (currentSlot - slotCompletionLagMs-in-slots) at the exact
        // moment the pipeline starts, deliberately excluding the newest slot(s) as "not yet
        // safe" — on the assumption the live subscription will pick up anything that recent as
        // it happens. That assumption doesn't hold here: the transfer already happened, before
        // any live subscription exists to catch it. Without a buffer, submitting the transfer
        // and immediately starting the pipeline risks the transfer landing in exactly that
        // excluded margin, falling through the backfill/live handoff gap (the same class of
        // flakiness EndToEndIngestionIntegrationTest's own comments warn about) — so wait for a
        // few more slots to tick before starting, ensuring the transfer is comfortably behind
        // the safety margin by the time Driver checks.
        val slotAfterTransfer = solanaClient.call(SolanaRpcClient::getSlot)
        await().atMost(ofSeconds(30)).ignoreExceptions().until {
            solanaClient.call(SolanaRpcClient::getSlot) >= slotAfterTransfer + SLOT_SAFETY_MARGIN
        }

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

        await().atMost(ofSeconds(60)).ignoreExceptions().until { database.isSignatureIndexed(transferSignature) }
        assertThat(database.rawTransaction(transferSignature).succeeded).isTrue()
    }

    private companion object {
        const val MINT_DECIMALS = 6
        const val MINTED_AMOUNT = 1_000_000L
        const val TRANSFER_AMOUNT = 250_000L
        const val SLOT_SAFETY_MARGIN = 5L
    }
}
