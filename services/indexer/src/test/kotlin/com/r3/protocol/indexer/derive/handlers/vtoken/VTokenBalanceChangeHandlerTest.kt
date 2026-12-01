package com.r3.protocol.indexer.derive.handlers.vtoken

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class VTokenBalanceChangeHandlerTest {
    private val configuredMint = PublicKey.NONE
    private val configuredMintBase58 = configuredMint.toBase58()
    private val alice = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val bob = PublicKey.fromBase58Encoded("11111111111111111111111111111113")

    @Test
    fun `handler forwards decoded changes to store using single-change upsert`() {
        val store = RecordingStore()
        val handler = VTokenBalanceChangeHandler(store, configuredMint)

        handler.handle(transaction(metadataJson = transferMetadata), dummyDslContext)

        assertEquals(2, store.received.size)
        assertEquals(listOf(alice, bob), store.received.map { it.owner })
        assertEquals(listOf(-3L, 3L), store.received.map { it.deltaRaw })
        assertEquals(
            listOf(VTokenBalanceEventType.TRANSFER, VTokenBalanceEventType.TRANSFER),
            store.received.map { it.eventType },
        )
        assertEquals(listOf("sig-1", "sig-1"), store.received.map { it.signature })
    }

    private fun transaction(id: Long = 1L, metadataJson: String): Transaction {
        return Transaction(
            row = RawTransactionRow(
                id = id,
                signature = "sig-$id",
                slot = 99L,
                orderInSlot = 0L,
                txData = byteArrayOf(),
                metadataJson = metadataJson,
            ),
            selectedInstructionIndex = null,
            events = emptyList(),
        )
    }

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

    private class RecordingStore : VTokenBalanceChangeStore {
        val received = mutableListOf<VTokenBalanceChange>()

        override fun upsert(change: VTokenBalanceChange, tx: DSLContext) {
            received += change
            received.sortBy { it.owner.toBase58() }
        }
    }

    private val dummyDslContext = DSL.using(SQLDialect.POSTGRES)
}
