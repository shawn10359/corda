package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.TxSig

/**
 * Pages `getSignaturesForAddress`/`getSignaturesForAddressBefore` for [address], collecting
 * every signature whose slot falls within `[startSlotInclusive, endSlotInclusive]`. The RPC
 * node returns newest-to-oldest; this returns oldest-to-newest for stable progression.
 *
 * Shared between [RpcBackfillSource] (one address) and [HolderEnumerationBackfillSource]
 * (many addresses merged into one range), so both walk history identically.
 */
suspend fun fetchSignaturesInSlotRange(
    solanaClient: SolanaClient,
    address: PublicKey,
    startSlotInclusive: Long,
    endSlotInclusive: Long,
    signaturePageSize: Int = 1_000,
): List<TxSig> {
    val collected = mutableListOf<TxSig>()
    var beforeCursor: String? = null
    var reachedSlotBoundary = false

    // TODO
    @Suppress("LoopWithTooManyJumpStatements")
    while (!reachedSlotBoundary) {
        val page: List<TxSig> = withContext(Dispatchers.IO) {
            if (beforeCursor.isNullOrBlank()) {
                solanaClient.call(SolanaRpcClient::getSignaturesForAddress, address, signaturePageSize)
            } else {
                solanaClient.call(
                    SolanaRpcClient::getSignaturesForAddressBefore,
                    address,
                    signaturePageSize,
                    beforeCursor,
                )
            }
        }

        if (page.isEmpty()) break

        for (record in page) {
            if (record.slot() > endSlotInclusive) continue
            if (record.slot() < startSlotInclusive) {
                reachedSlotBoundary = true
                break
            }
            collected += record
        }

        beforeCursor = page.last().signature()
        if (page.size < signaturePageSize) break
    }

    return collected.asReversed()
}
