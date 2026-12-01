package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.sources.api.BackfillResult
import com.r3.protocol.indexer.ingest.sources.api.SlotEventSink
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.SolanaAccounts
import software.sava.core.accounts.token.TokenAccount
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.TxSig

/**
 * Backfill source for a vToken mint that recovers plain (unchecked) `Transfer` history too,
 * not just transactions that mention the mint.
 *
 * `getSignaturesForAddress(mint)` alone (what [RpcBackfillSource] uses) can never find a
 * plain `Transfer`: it doesn't reference the mint at all, only its source/destination token
 * accounts. So this also enumerates the mint's *current* holders
 * (`getProgramAccounts(TOKEN_PROGRAM_ID, [size, mint])` — the same filter
 * [TokenAccountChangeSource] uses live, here as a one-shot snapshot) and walks each holder's
 * own signature history for the requested range, since a plain `Transfer` does reference the
 * holder accounts.
 *
 * The mint's own mention-based history is still walked too — a holder-only scan would miss
 * anything that only touches the mint account itself (`SetAuthority`, `MintTo`/`Burn`'s
 * effect on the mint's own supply field, any vault-program instruction that merely
 * references it without touching a specific holder).
 *
 * All candidate signatures (mint + every holder) are collected and sorted *before* anything
 * is emitted — not streamed address-by-address — because
 * [com.r3.protocol.indexer.ingest.core.SlotWatermarkTracker] assumes monotonically
 * increasing slot delivery per stream. Emitting one address's already-sorted signatures
 * before another's could advance the durability watermark past a lower-slot transaction a
 * later address hasn't yielded yet, which
 * [com.r3.protocol.indexer.ingest.repository.db.IngestionBuffer] would then silently drop.
 *
 * No holder-level state is persisted between calls: holder enumeration and each holder's
 * history are re-derived fresh on every [backfill] call, scoped to whatever
 * `[fromSlotInclusive, toSlotInclusive]` the caller asks for — the same single per-stream
 * cursor already used for the mint-only backfill today, not new per-holder tracking. A
 * holder that closed its token account within the gap won't appear in the current-holder
 * snapshot, so its history in that window is not recoverable this way — accepted, narrower
 * than the gap this closes.
 */
class HolderEnumerationBackfillSource(
    private val solanaClient: SolanaClient,
    private val tokenMint: PublicKey,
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
                "holder backfill found end slot behind start. start=$fromSlotInclusive, end=$endSlot"
            }
            return BackfillResult(
                fromSlotInclusive = fromSlotInclusive,
                toSlotInclusive = fromSlotInclusive,
                transactionsEmitted = 0,
            )
        }

        val holders = enumerateHolders()
        logger.info { "holder backfill found ${holders.size} current holder(s) for mint=$tokenMint" }

        val ordered = collectOrderedSignatures(holders, fromSlotInclusive, endSlot)
        logger.info {
            "holder backfill loaded ${ordered.size} unique signature(s) in slot range " +
                "[$fromSlotInclusive, $endSlot] across ${holders.size + 1} address(es) for mint=$tokenMint"
        }

        val emitted = emitOrdered(ordered, sink)
        logger.info {
            "holder backfill completed. range=[$fromSlotInclusive, $endSlot], emitted=$emitted"
        }

        return BackfillResult(
            fromSlotInclusive = fromSlotInclusive,
            toSlotInclusive = endSlot,
            transactionsEmitted = emitted,
        )
    }

    /**
     * Fetches signatures for the mint plus every holder within `[fromSlot, endSlot]`, deduped
     * by signature, sorted by `(slot, signature)`. See class doc for why this merge-sort has to
     * happen before anything is emitted, rather than emitting address-by-address.
     */
    private suspend fun collectOrderedSignatures(
        holders: List<PublicKey>,
        fromSlot: Long,
        endSlot: Long,
    ): List<TxSig> {
        val addresses = listOf(tokenMint) + holders
        val bySignature = LinkedHashMap<String, TxSig>()
        for (address in addresses) {
            val signatures = fetchSignaturesInSlotRange(
                solanaClient = solanaClient,
                address = address,
                startSlotInclusive = fromSlot,
                endSlotInclusive = endSlot,
                signaturePageSize = signaturePageSize,
            )
            for (txSig in signatures) {
                bySignature.putIfAbsent(txSig.signature(), txSig)
            }
        }
        return bySignature.values.sortedWith(compareBy({ it.slot() }, { it.signature() }))
    }

    /** Fetches and emits each signature's transaction in order, with a freshly-reset-per-slot `orderInSlot`. */
    private suspend fun emitOrdered(ordered: List<TxSig>, sink: SlotEventSink): Long {
        var emitted = 0L
        var orderInSlot = 0L
        var slot = 0L
        for (txSig in ordered) {
            if (txSig.slot() != slot) {
                slot = txSig.slot()
                orderInSlot = 0
            }
            // The node listed this signature moments ago, so a null here is the node contradicting
            // itself (missing or purged history). Failing the backfill keeps the cursor behind the
            // gap; skipping would advance past it and lose the transaction permanently.
            val rawTransaction = withContext(Dispatchers.IO) {
                solanaClient.getRawTransaction(txSig.signature(), orderInSlot)
            }
            checkNotNull(rawTransaction) {
                "RPC node listed signature ${txSig.signature()} in slot ${txSig.slot()} but getTransaction " +
                    "returned nothing; the node is likely missing transaction history"
            }

            sink.emit(rawTransaction)
            emitted++
            orderInSlot++
        }
        return emitted
    }

    private suspend fun enumerateHolders(): List<PublicKey> = withContext(Dispatchers.IO) {
        solanaClient.call(
            SolanaRpcClient::getProgramAccounts,
            SolanaAccounts.MAIN_NET.tokenProgram(),
            listOf(TokenAccount.TOKEN_ACCOUNT_SIZE_FILTER, TokenAccount.createMintFilter(tokenMint)),
            TokenAccount.FACTORY,
        ).map { it.pubKey() }
    }
}
