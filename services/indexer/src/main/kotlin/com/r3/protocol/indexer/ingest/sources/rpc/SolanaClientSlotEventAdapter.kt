package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.corda.lib.solana.core.SolanaException
import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.getTransactionRaw
import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import software.sava.rpc.json.http.response.JsonRpcException
import software.sava.rpc.json.http.response.RpcCustomError

/**
 * Fetches the raw RPC transaction envelope without performing instruction/account skeleton parsing.
 * Intended for raw_transaction persistence and derive-side decoding.
 *
 * Returns null when the node doesn't know the signature. Throws
 * [MissingTransactionMetadataException] when the node returns the transaction without its
 * metadata, or [UnsupportedTransactionVersionException] when the transaction's version exceeds
 * what [getTransactionRaw] requests.
 */
fun SolanaClient.getRawTransaction(signature: String, orderInSlot: Long): SlotEvent.Transaction? {
    val rawTx = try {
        getTransactionRaw(signature)
    } catch (e: JsonRpcException) {
        if (e.customError() is RpcCustomError.UnsupportedTransactionVersion) {
            throw UnsupportedTransactionVersionException(signature, e)
        }
        throw e
    } ?: return null
    val meta = rawTx.meta ?: throw MissingTransactionMetadataException(signature, rawTx.slot)
    val errNode = meta.get("err")
    return SlotEvent.Transaction(
        RawTransaction(
            signature = signature,
            slot = rawTx.slot,
            orderInSlot = orderInSlot,
            txData = rawTx.transaction,
            metadataJson = meta.toString(),
            succeeded = errNode == null || errNode.isNull,
            version = rawTx.version,
            blockTime = rawTx.blockTime?.let(::epochSecondsToUtc),
        )
    )
}

/**
 * Metadata is produced for every executed transaction, so its absence from a `getTransaction`
 * response means the serving node is missing data (purged or incomplete transaction history),
 * not that the transaction itself lacks metadata. Treated as a node fault, never skipped.
 */
class MissingTransactionMetadataException(signature: String, slot: Long) : SolanaException(
    "RPC node returned transaction $signature in slot $slot without metadata; " +
        "the node is likely missing transaction history for this slot"
)

/**
 * The node refused to serve transaction [signature] because its version exceeds the
 * `maxSupportedTransactionVersion` requested by [com.r3.protocol.indexer.getTransactionRaw]. Treated
 * like [MissingTransactionMetadataException]: a data-integrity gap that must never be silently
 * skipped, since events and balance changes can only be derived from a transaction the node actually
 * hands back.
 */
class UnsupportedTransactionVersionException(signature: String, cause: JsonRpcException) : SolanaException(
    "RPC node refused to serve transaction $signature: its version exceeds the indexer's " +
        "maxSupportedTransactionVersion",
    cause,
)
