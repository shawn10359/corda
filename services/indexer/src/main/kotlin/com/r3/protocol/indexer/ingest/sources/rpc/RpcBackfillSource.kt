package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.sources.api.BackfillResult
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SlotEventSink
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.TxSig

/**
 * Backfill source that fetches signatures and full transactions via RPC, emitting one
 * [com.r3.protocol.indexer.ingest.sources.api.SlotEvent.Transaction] per signature in ascending slot order.
 */
class RpcBackfillSource(
    private val solanaClient: SolanaClient,
    private val programId: PublicKey,
    private val signaturePageSize: Int = 1_000,
) : SolanaBackfillSource {
    init {
        require(signaturePageSize in 1..1_000) { "signaturePageSize must be in 1..1000" }
    }

    private val logger = KotlinLogging.logger {}

    override suspend fun backfill(
        fromSlotInclusive: Long,
        toSlotInclusive: Long?,
        sink: SlotEventSink,
    ): BackfillResult {
        val endSlot = toSlotInclusive ?: withContext(Dispatchers.IO) {
            solanaClient.call(SolanaRpcClient::getSlot)
        }

        if (endSlot < fromSlotInclusive) {
            logger.debug {
                "backfill source found end slot behind start. start=$fromSlotInclusive, end=$endSlot"
            }
            return BackfillResult(
                fromSlotInclusive = fromSlotInclusive,
                toSlotInclusive = fromSlotInclusive,
                transactionsEmitted = 0,
            )
        }

        val signatures = fetchSignaturesInSlotRange(
            solanaClient = solanaClient,
            address = programId,
            startSlotInclusive = fromSlotInclusive,
            endSlotInclusive = endSlot,
            signaturePageSize = signaturePageSize,
        )
        logger.info {
            "backfill source loaded ${signatures.size} signatures in slot range [$fromSlotInclusive, $endSlot] for " +
                "programId=$programId"
        }

        var emitted = 0L
        var orderInSlot = 0L
        var slot: Long = 0
        for (txSig in signatures) {
            if (txSig.slot() != slot) {
                slot = txSig.slot()
                orderInSlot = 0
            }
            val rawTransaction = fetchRawTransaction(txSig, orderInSlot)
            sink.emit(rawTransaction)
            emitted++
            orderInSlot++
        }

        logger.info {
            "backfill source completed. range=[$fromSlotInclusive, $endSlot], emitted=$emitted"
        }

        return BackfillResult(
            fromSlotInclusive = fromSlotInclusive,
            toSlotInclusive = endSlot,
            transactionsEmitted = emitted,
        )
    }

    // The node listed this signature moments ago, so a null here is the node contradicting itself
    // (missing or purged history). Failing the backfill keeps the cursor behind the gap; skipping
    // would advance past it and lose the transaction permanently. The same "never skip" reasoning
    // applies to an unsupported-version response: it's re-thrown as a distinct error.
    private suspend fun fetchRawTransaction(txSig: TxSig, orderInSlot: Long): SlotEvent.Transaction {
        val rawTransaction = try {
            withContext(Dispatchers.IO) {
                solanaClient.getRawTransaction(txSig.signature(), orderInSlot)
            }
        } catch (e: UnsupportedTransactionVersionException) {
            throw IllegalStateException(
                "backfill source cannot recover signature ${txSig.signature()} in slot ${txSig.slot()}: " +
                    "its transaction version exceeds maxSupportedTransactionVersion",
                e,
            )
        }
        checkNotNull(rawTransaction) {
            "RPC node listed signature ${txSig.signature()} in slot ${txSig.slot()} but getTransaction " +
                "returned nothing; the node is likely missing transaction history"
        }
        return rawTransaction
    }
}
