package com.r3.protocol.indexer.derive.handlers.vtoken

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import software.sava.core.accounts.PublicKey

class VTokenBalanceChangeDecoder(
    private val vTokenMint: PublicKey,
) {
    private val vTokenMintBase58 = vTokenMint.toBase58()

    /**
     * Decodes vToken balance changes from a transaction.
     *
     * A single transaction can contain multiple instructions, but balance changes are recorded
     * only once per transaction as a net delta. Pre and post token balances are captured at the
     * transaction level from Solana metadata.
     * This approach assumes that MINT/BURN operations do not occur in the same transaction as TRANSFER operations,
     * hence the classification may be misleading currently.
     * If a transaction contains both a mint and a transfer, the event type classification may be
     * incorrect. For example:
     * - Mint to wallet A: delta > 0, txNetDelta > 0 => correctly classified as MINT
     * - Transfer from wallet B to wallet C: B's delta < 0 (transfer out) correctly classified,
     *   but C's delta > 0 with txNetDelta > 0 may be incorrectly classified as MINT instead of TRANSFER
     *
     * @param transaction The raw transaction with metadata containing pre/post token balances
     * @return List of vToken balance changes for owners with non-zero deltas, sorted by owner
     */
    fun decode(transaction: RawTransactionRow): List<VTokenBalanceChange> {
        val meta = runCatching {
            JSON.decodeFromString<ParsedTxMeta>(transaction.metadataJson)
        }.getOrNull()

        val preByOwner = balancesByOwner(meta?.preTokenBalances.orEmpty(), vTokenMintBase58)
        val postByOwner = balancesByOwner(meta?.postTokenBalances.orEmpty(), vTokenMintBase58)
        val totalPre = preByOwner.values.sum()
        val totalPost = postByOwner.values.sum()
        val txNetDelta = totalPost - totalPre

        return (preByOwner.keys + postByOwner.keys)
            .sorted()
            .mapNotNull { ownerKey ->
                val pre = preByOwner[ownerKey] ?: 0L
                val post = postByOwner[ownerKey] ?: 0L
                val delta = post - pre
                if (delta == 0L) return@mapNotNull null
                VTokenBalanceChange(
                    signature = transaction.signature,
                    slot = transaction.slot,
                    mint = vTokenMint,
                    owner = PublicKey.fromBase58Encoded(ownerKey),
                    eventType = classifyEventType(delta, txNetDelta),
                    deltaRaw = delta,
                    postBalanceRaw = post,
                    blockTime = null,
                )
            }
    }

    // To properly distinguish, we'd need to inspect the transaction's instruction data
    // to identify which specific token operations (Mint, Burn, Transfer) actually occurred.
    // See class description
    private fun classifyEventType(delta: Long, txNetDelta: Long): VTokenBalanceEventType {
        return when {
            txNetDelta > 0 && delta > 0 -> VTokenBalanceEventType.MINT
            txNetDelta < 0 && delta < 0 -> VTokenBalanceEventType.BURN
            else -> VTokenBalanceEventType.TRANSFER
        }
    }

    private fun balancesByOwner(entries: List<ParsedTokenBalance>, mint: String): Map<String, Long> {
        val byOwner = mutableMapOf<String, Long>()
        for (entry in entries) {
            val entryMint = entry.mint?.trim()
            val owner = entry.owner?.trim()?.takeIf { it.isNotEmpty() }
            if (entryMint == mint && owner != null) {
                val amountRaw = entry.uiTokenAmount
                    ?.amount
                    ?.toLongOrNull()
                    ?: 0L
                byOwner[owner] = amountRaw
            }
        }
        return byOwner
    }

    private companion object {
        val JSON = Json { ignoreUnknownKeys = true }
    }
}

@Serializable
private data class ParsedTxMeta(
    val preTokenBalances: List<ParsedTokenBalance> = emptyList(),
    val postTokenBalances: List<ParsedTokenBalance> = emptyList(),
)

@Serializable
private data class ParsedTokenBalance(
    val mint: String? = null,
    val owner: String? = null,
    val uiTokenAmount: ParsedUiTokenAmount? = null,
)

@Serializable
private data class ParsedUiTokenAmount(
    val amount: String? = null,
)
