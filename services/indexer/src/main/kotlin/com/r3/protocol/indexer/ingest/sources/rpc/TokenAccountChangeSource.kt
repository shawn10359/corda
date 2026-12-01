package com.r3.protocol.indexer.ingest.sources.rpc

import com.github.benmanes.caffeine.cache.Cache
import com.github.benmanes.caffeine.cache.Caffeine
import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.SolanaAccounts
import software.sava.core.accounts.token.TokenAccount
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.TxSig
import java.time.Duration
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Solana transaction stream that tracks vToken transfers by subscribing to *token account* state
 * changes for a given mint, rather than to log mentions of the mint itself.
 *
 * `logsSubscribe`/`getSignaturesForAddress` on the mint only fire when the mint account is
 * literally referenced in a transaction's account keys. SPL Token's `TransferChecked`
 * instruction includes the mint, so it's always caught, but plain `Transfer` never references
 * the mint (its accounts are just `[source, destination, authority]`) and is invisible to that
 * approach. A token-account-state subscription is instruction-agnostic: both instructions mutate
 * the account's balance field identically, so this catches transfers of this mint regardless of
 * which instruction moved them.
 *
 * The underlying `programSubscribe` notification only carries the changed account's pubkey and
 * new state, not a transaction signature, so each notification is correlated to the transaction(s)
 * that caused it via `getSignaturesForAddress` on that specific account, bounded by the last
 * signature already emitted for it.
 *
 * @param solanaClient  dedicated client for this mint. `SolanaJsonRpcWebsocket` keys its
 *   `programSubscribe` bookkeeping by (program, commitment) only, not by filter, so a client
 *   already hosting another mint's filtered subscription against the same Token Program cannot
 *   also host this one — each mint's source needs its own client/connection.
 * @param tokenMint     vToken mint to track holders of.
 */
class TokenAccountChangeSource(
    private val solanaClient: SolanaClient,
    private val tokenMint: PublicKey,
    private val signaturePageSize: Int = 1_000,
    fetchRetryDelay: Duration = Duration.ofMillis(200),
) : SolanaSource, SubscriptionStatus {
    private companion object {
        const val FETCH_ATTEMPTS = 5
    }

    private val logger = KotlinLogging.logger {}
    private val closed = AtomicBoolean(false)
    private val fetchRetryDelayMs = fetchRetryDelay.toMillis()

    // Last signature already emitted for each account, so a later notification only resolves the
    // transactions that landed since. Unbounded growth isn't a concern: entries are one per token
    // account ever seen for this mint, which is bounded by the mint's holder count.
    private val lastSeenSignatureByAccount: Cache<String, String> = Caffeine.newBuilder().build()

    // Guards order_in_slot assignment so concurrently-resolved notifications for different
    // accounts can't both claim order_in_slot=0 for the same slot, which would collide with
    // raw_transaction's UNIQUE(slot, order_in_slot) constraint.
    private val emitMutex = Mutex()
    private var lastEmittedSlot: Long = -1L
    private var nextOrderInSlot: Long = 0L

    private val callbackExecutor = Executors.newCachedThreadPool()
    private val subscriptionConfirmation =
        SubscriptionConfirmation("tokenAccounts:$tokenMint") { solanaClient.websocket.closed() }

    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = channelFlow {
        val subscribed = solanaClient.websocket.programSubscribe(
            SolanaAccounts.MAIN_NET.tokenProgram(),
            listOf(TokenAccount.TOKEN_ACCOUNT_SIZE_FILTER, TokenAccount.createMintFilter(tokenMint)),
            { subscription -> subscriptionConfirmation.onSent(subscription) },
        ) { accountInfo ->
            val account = accountInfo.pubKey()
            callbackExecutor.execute {
                try {
                    runBlocking { onAccountChanged(account) { event -> send(event) } }
                } catch (e: Exception) {
                    logger.error(e) { "failed to process token account change. account=$account, mint=$tokenMint" }
                }
            }
        }
        check(subscribed) { "failed to subscribe to token account changes for mint=$tokenMint" }
        logger.info { "token account change subscription active. mint=$tokenMint" }

        awaitClose {
            runCatching { solanaClient.websocket.programUnsubscribe(SolanaAccounts.MAIN_NET.tokenProgram()) }
                .onFailure { error -> logger.warn(error) { "failed to unsubscribe from program. mint=$tokenMint" } }
        }
    }

    override suspend fun awaitSubscribed() = subscriptionConfirmation.await()

    override suspend fun awaitSubscriptionLost() = subscriptionConfirmation.awaitLost()

    private suspend fun onAccountChanged(account: PublicKey, emit: suspend (SlotEvent) -> Unit) {
        val accountKey = account.toBase58()
        val lastSeen = lastSeenSignatureByAccount.getIfPresent(accountKey)
        val newSignatures = resolveNewSignatures(account, lastSeen)
        if (newSignatures.isEmpty()) return

        for (txSig in newSignatures) {
            val transaction = fetchWithRetry(txSig.signature()) ?: continue
            emitMutex.withLock {
                if (transaction.rawTransaction.slot != lastEmittedSlot) {
                    lastEmittedSlot = transaction.rawTransaction.slot
                    nextOrderInSlot = 0L
                }
                val ordered = SlotEvent.Transaction(
                    transaction.rawTransaction.copy(orderInSlot = nextOrderInSlot)
                )
                nextOrderInSlot++
                emit(ordered)
            }
        }
        lastSeenSignatureByAccount.put(accountKey, newSignatures.last().signature())
    }

    /**
     * Resolves the transactions that landed for [account] since [lastSeen] (exclusive), oldest
     * first. On first sighting of an account (`lastSeen == null`), only the single most recent
     * signature is taken — this is a live-forward tracker, not a historical backfill, so it
     * starts counting from "now" rather than walking the account's full history.
     */
    private suspend fun resolveNewSignatures(account: PublicKey, lastSeen: String?): List<TxSig> {
        if (lastSeen == null) {
            return withContext(Dispatchers.IO) {
                solanaClient.call(SolanaRpcClient::getSignaturesForAddress, account, 1)
            }
        }

        val collected = mutableListOf<TxSig>()
        var beforeCursor: String? = null
        while (true) {
            val page: List<TxSig> = withContext(Dispatchers.IO) {
                if (beforeCursor == null) {
                    solanaClient.call(SolanaRpcClient::getSignaturesForAddress, account, signaturePageSize)
                } else {
                    solanaClient.call(
                        SolanaRpcClient::getSignaturesForAddressBefore,
                        account,
                        signaturePageSize,
                        beforeCursor,
                    )
                }
            }
            val lastSeenIndex = page.indexOfFirst { it.signature() == lastSeen }
            val foundLastSeen = lastSeenIndex >= 0
            collected += if (foundLastSeen) page.subList(0, lastSeenIndex) else page

            val exhausted = page.isEmpty() || foundLastSeen || page.size < signaturePageSize
            if (exhausted) break
            beforeCursor = page.last().signature()
        }
        // RPC returns newest->oldest; emit oldest->newest for stable order_in_slot progression.
        return collected.asReversed()
    }

    /**
     * Retries a null `getTransaction` result because the account-change notification can arrive
     * before the transaction is queryable at the client's commitment.
     */
    private fun fetchWithRetry(signature: String): SlotEvent.Transaction? {
        repeat(FETCH_ATTEMPTS) { attempt ->
            solanaClient.getRawTransaction(signature, orderInSlot = 0)?.let { return it }
            if (attempt < FETCH_ATTEMPTS - 1) {
                logger.debug { "transaction not yet queryable, retrying. signature=$signature attempt=${attempt + 1}" }
                Thread.sleep(fetchRetryDelayMs)
            }
        }
        return null
    }

    override suspend fun currentSlot(): Long = withContext(Dispatchers.IO) {
        solanaClient.call(SolanaRpcClient::getSlot)
    }

    /**
     * Closes the dedicated [solanaClient] passed to this source, since — unlike [WebsocketSource]
     * — it isn't shared with any other stream (`programSubscribe`'s subscription bookkeeping is
     * keyed by program+commitment only, so one connection can't host more than one differently
     * filtered subscription against the Token Program).
     */
    override suspend fun close() {
        if (!closed.compareAndSet(false, true)) return
        callbackExecutor.close()

        runCatching { solanaClient.websocket.programUnsubscribe(SolanaAccounts.MAIN_NET.tokenProgram()) }
            .onFailure { error -> logger.warn(error) { "failed to unsubscribe from program. mint=$tokenMint" } }

        lastSeenSignatureByAccount.invalidateAll()
        runCatching { solanaClient.close() }
            .onFailure { error -> logger.warn(error) { "failed to close dedicated solana client. mint=$tokenMint" } }
    }
}
