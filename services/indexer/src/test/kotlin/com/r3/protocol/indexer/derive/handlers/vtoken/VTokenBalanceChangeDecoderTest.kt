package com.r3.protocol.indexer.derive.handlers.vtoken

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class VTokenBalanceChangeDecoderTest {

    @Test
    fun `decoder records transfer deltas for configured mint`() {
        val decoded = decoder.decode(transactionRow(metadataJson = transferMetadata))

        assertEquals(2, decoded.size)
        assertEquals(listOf(alice, bob), decoded.map { it.owner })
        assertEquals(
            listOf(VTokenBalanceEventType.TRANSFER, VTokenBalanceEventType.TRANSFER),
            decoded.map { it.eventType },
        )
        assertEquals(listOf(-3L, 3L), decoded.map { it.deltaRaw })
    }

    @Test
    fun `decoder classifies mint and burn from net supply delta`() {
        val minted = decoder.decode(transactionRow(id = 10L, metadataJson = mintMetadata))
        val burned = decoder.decode(transactionRow(id = 11L, metadataJson = burnMetadata))

        assertEquals(
            listOf(VTokenBalanceEventType.MINT, VTokenBalanceEventType.BURN),
            listOf(minted.single().eventType, burned.single().eventType),
        )
        assertEquals(listOf(2L, -2L), listOf(minted.single().deltaRaw, burned.single().deltaRaw))
    }

    @Test
    fun `decoder produces no events for degraded simulator metadata where mint and owner are objects`() {
        // Degraded metadata  where `mint` and `owner` fields are empty JSON objects rather than pubkey strings
        // is not supported.
        val decoded = decoder.decode(transactionRow(id = 23L, metadataJson = simulatorLikeMetadata))

        assertEquals(0, decoded.size)
    }

    @Test
    fun `decoder returns no events when metadata is invalid json`() {
        val decoded = decoder.decode(transactionRow(id = 50L, metadataJson = "not-a-json"))
        assertEquals(0, decoded.size)
    }

    private fun transactionRow(id: Long = 1L, metadataJson: String): RawTransactionRow {
        return RawTransactionRow(
            id = id,
            signature = "sig-$id",
            slot = 99L,
            orderInSlot = 0L,
            txData = byteArrayOf(),
            metadataJson = metadataJson,
        )
    }

    private val configuredMint = PublicKey.NONE
    private val configuredMintBase58 = configuredMint.toBase58()
    private val alice = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val bob = PublicKey.fromBase58Encoded("11111111111111111111111111111113")

    private val transferMetadata =
        """
        {
          "preTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "10"}},
            {"mint": "$configuredMintBase58", "owner": "${bob.toBase58()}", "uiTokenAmount": {"amount": "0"}}
          ],
          "postTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "7"}},
            {"mint": "$configuredMintBase58", "owner": "${bob.toBase58()}", "uiTokenAmount": {"amount": "3"}}
          ]
        }
        """.trimIndent()

    private val mintMetadata =
        """
        {
          "preTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "10"}}
          ],
          "postTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "12"}}
          ]
        }
        """.trimIndent()

    private val burnMetadata =
        """
        {
          "preTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "5"}}
          ],
          "postTokenBalances": [
            {"mint": "$configuredMintBase58", "owner": "${alice.toBase58()}", "uiTokenAmount": {"amount": "3"}}
          ]
        }
        """.trimIndent()

    private val simulatorLikeMetadata =
        """
        {
          "preTokenBalances": [
            {"mint": {}, "owner": {}, "amount": 10, "accountIndex": 2},
            {"mint": {}, "owner": {}, "amount": 0, "accountIndex": 3}
          ],
          "postTokenBalances": [
            {"mint": {}, "owner": {}, "amount": 7, "accountIndex": 2},
            {"mint": {}, "owner": {}, "amount": 3, "accountIndex": 3}
          ],
          "innerInstructions": [
            {
              "index": 0,
              "instructions": [
                {"accountIndices": [2, 3], "programIdIndex": 11}
              ]
            }
          ]
        }
        """.trimIndent()

    private val decoder = VTokenBalanceChangeDecoder(configuredMint)
}
