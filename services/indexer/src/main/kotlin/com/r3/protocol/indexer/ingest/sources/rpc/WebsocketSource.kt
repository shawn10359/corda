package com.r3.protocol.indexer.ingest.sources.rpc

import com.github.benmanes.caffeine.cache.Cache
import com.github.benmanes.caffeine.cache.Caffeine
import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import java.time.Duration
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Solana transaction stream that subscribes to a program's logs via Websocket and fetches full transactions via HTTP
 * RPC.
 *
 * The websocket, HTTP client, and reconnect/rate-limit/retry policies are owned by the supplied
 * [com.r3.corda.lib.solana.core.SolanaClient].
 *
 * @param solanaClient  toolkit client owning the websocket + rate-limited RPC
 * @param programId     program address to subscribe to via `logsSubscribe`
 * @param dedupeWindow  window used to suppress duplicate signatures from the websocket
 */
class WebsocketSource(
    private val solanaClient: SolanaClient,
    private val programId: PublicKey,
    dedupeWindow: Duration = Duration.ofMinutes(2),
) : SolanaSource, SubscriptionStatus {
    private companion object {
        // Spans roughly two slots of confirmation lag between the log notification and the
        // transaction becoming queryable at the client's commitment.
        const val FETCH_ATTEMPTS = 5
        const val FETCH_RETRY_DELAY_MS = 200L
    }

    private val logger = KotlinLogging.logger {}
    private val closed = AtomicBoolean(false)
    private val started = AtomicBoolean(false)
    private val seenSignatures: Cache<String, Boolean> = Caffeine.newBuilder()
        .expireAfterWrite(dedupeWindow)
        .build()
    private val callbackExecutor = Executors.newCachedThreadPool()
    private val subscriptionConfirmation =
        SubscriptionConfirmation("logs:$programId") { solanaClient.websocket.closed() }

    private val transactionChannel = Channel<SlotEvent>(capacity = 256)

    private fun start() {
        check(started.compareAndSet(false, true)) { "WebsocketSource.start() called twice" }

        val orderInSlot = AtomicLong(0)
        var slot: Long = 0
        val subscribed = solanaClient.websocket.logsSubscribe(
            programId,
            { subscription -> subscriptionConfirmation.onSent(subscription) },
        ) { txLogs ->
            val signature = txLogs.signature()
            logger.debug { "websocket received log subscription event. signature=$signature" }
            if (signature.isNullOrBlank()) {
                logger.debug { "websocket event has null/blank signature, skipping" }
                return@logsSubscribe
            }
            if (isDuplicate(signature)) {
                logger.debug { "websocket event is duplicate. signature=$signature" }
                return@logsSubscribe
            }

            val slotHint = txLogs.context()!!.slot()
            if (slotHint != slot) {
                slot = slotHint
                orderInSlot.set(0)
                // TODO blockSunscribe should make obsolete this very approximated way of deriving execution order
                //  from an unreliable subscription
            }
            logger.debug { "websocket event processing. signature=$signature, slotHint=$slotHint" }

            callbackExecutor.execute { processLogEvent(signature, slotHint, orderInSlot) }
        }

        check(subscribed) {
            "failed to subscribe to logs for programId=$programId"
        }

        logger.info { "solana websocket + transaction-fetch subscription active. programId=$programId" }
    }

    private fun processLogEvent(signature: String, slotHint: Long, orderInSlot: AtomicLong) {
        try {
            logger.debug { "websocket fetching full transaction. signature=$signature" }
            val rawTransaction = fetchWithRetry(signature, orderInSlot.get())
            if (rawTransaction != null) {
                val resolvedSlot = rawTransaction.slot
                logger.debug {
                    "websocket successfully fetched transaction. signature=$signature, slot=$resolvedSlot"
                }
                runBlocking {
                    transactionChannel.send(rawTransaction)
                    orderInSlot.incrementAndGet()
                }
                logger.debug { "websocket sent to channel. signature=$signature" }
            } else {
                // Still unknown to the node after the retries exhausted the commitment race window,
                // so the transaction most likely landed on an abandoned fork and never reached the
                // subscription's commitment. Not part of the chain, so skipping is correct.
                logger.warn {
                    "transaction not found after $FETCH_ATTEMPTS attempts, likely dropped from an " +
                        "abandoned fork. signature=$signature slot=$slotHint"
                }
            }
        } catch (e: MissingTransactionMetadataException) {
            logger.error(e) { "node returned transaction without metadata. signature=$signature" }
            runBlocking {
                transactionChannel.send(SlotEvent.SlotFailed(slotHint, e, isRecoverable = false))
            }
        } catch (e: UnsupportedTransactionVersionException) {
            // Not skipped, for the same reason as MissingTransactionMetadataException: the generic
            // catch-all below would otherwise silently drop this transaction (the signature is
            // already marked seen and will never be retried), leaving a stale balance behind with
            // nothing to indicate the stream stopped seeing this signer's transfers.
            logger.error(e) { "node refused to serve transaction: unsupported version. signature=$signature" }
            runBlocking {
                transactionChannel.send(SlotEvent.SlotFailed(slotHint, e, isRecoverable = false))
            }
        } catch (e: Exception) {
            logger.error(e) {
                "failed to process websocket signature=$signature slot=$slotHint"
            }
        }
    }

    override suspend fun close() {
        closed.set(true)
        callbackExecutor.close()

        runCatching { solanaClient.websocket.logsUnsubscribe(programId) }
            .onFailure { error ->
                logger.warn(error) { "failed to unsubscribe from logs" }
            }

        transactionChannel.close()
        seenSignatures.invalidateAll()

        logger.info { "solana websocket + transaction-fetch stopped" }
    }

    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
        start()
        return transactionChannel.consumeAsFlow()
    }

    override suspend fun awaitSubscribed() = subscriptionConfirmation.await()

    override suspend fun awaitSubscriptionLost() = subscriptionConfirmation.awaitLost()

    /**
     * Retries a null `getTransaction` result because the log notification can arrive before the
     * transaction is queryable at the client's commitment. A transaction that is still unknown
     * after the last attempt is assumed dropped from an abandoned fork, and null is returned.
     */
    private fun fetchWithRetry(signature: String, orderInSlot: Long): SlotEvent.Transaction? {
        repeat(FETCH_ATTEMPTS) { attempt ->
            solanaClient.getRawTransaction(signature, orderInSlot)?.let { return it }
            if (attempt < FETCH_ATTEMPTS - 1) {
                logger.debug { "transaction not yet queryable, retrying. signature=$signature attempt=${attempt + 1}" }
                Thread.sleep(FETCH_RETRY_DELAY_MS)
            }
        }
        return null
    }

    private fun isDuplicate(signature: String): Boolean {
        return seenSignatures.asMap().put(signature, true) != null
    }

    override suspend fun currentSlot(): Long = withContext(Dispatchers.IO) {
        solanaClient.call(SolanaRpcClient::getSlot)
    }
}
