package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class VTokenPriceDeriveHandlerTest {
    private val vault = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val otherVault = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val mint = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
    private val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111115")

    @Test
    fun `records settlement prices of its own vault only`() {
        val store = RecordingStore()
        val handler = VTokenPriceDeriveHandler(store, vault, mint)
        val events = listOf(
            InvestmentSettled(vault, investor, 1, 1_000_000, 1_000_000, 1_010_000, 0, 1_700_000_000),
            InvestmentSettled(otherVault, investor, 2, 1_000_000, 1_000_000, 5_000_000, 0, 1_700_000_000),
            RedemptionSettled(vault, investor, 3, 1_000_000, 1_000_000, 1_020_000, 0, 1_700_000_000),
            RedemptionSettled(otherVault, investor, 4, 1_000_000, 1_000_000, 5_000_000, 0, 1_700_000_000),
        )

        handler.handle(Transaction(RawTransactionRow(1, "sig", 1, 0, byteArrayOf(), "{}"), null, events), dsl)

        assertEquals(listOf(1_010_000L, 1_020_000L), store.received.map { it.priceRaw })
        assertEquals(setOf(mint), store.received.map { it.mint }.toSet())
    }

    private class RecordingStore : VTokenPriceEventStore {
        val received = mutableListOf<VTokenPriceEvent>()

        override fun upsert(events: List<VTokenPriceEvent>, tx: DSLContext) {
            received += events
        }
    }

    private val dsl: DSLContext = DSL.using(SQLDialect.POSTGRES)
}
