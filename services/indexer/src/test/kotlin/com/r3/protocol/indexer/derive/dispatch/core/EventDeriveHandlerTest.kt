package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.corda.lib.solana.core.SolanaUtils
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.InvestmentRejected
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicInteger
import kotlin.reflect.KClass

// Test if EventDeriveHandler calls correct route for each event type
// and if all routes are called when multiple events are present in the transaction
class EventDeriveHandlerTest {
    @Test
    fun `handle invokes each configured route for matching event types`() {
        val depositCreatedCalls = AtomicInteger(0)
        val investmentSettledCalls = AtomicInteger(0)
        val investmentRejectedCalls = AtomicInteger(0)

        val handler = object : EventDeriveHandler() {
            // to me more explicit creating map of routes without helper EventRoutesBuilder
            override val eventRoutes: Map<KClass<out VaultEvent>, (Transaction, VaultEvent, DSLContext) -> Unit> =
                mapOf(
                    DepositCreated::class to { _, _, _ -> depositCreatedCalls.incrementAndGet() },
                    InvestmentSettled::class to { _, _, _ -> investmentSettledCalls.incrementAndGet() },
                    InvestmentRejected::class to { _, _, _ -> investmentRejectedCalls.incrementAndGet() },
                )
        }

        val vault = SolanaUtils.randomSigner().publicKey()
        val investor1 = SolanaUtils.randomSigner().publicKey()
        val investor2 = SolanaUtils.randomSigner().publicKey()

        val transaction = Transaction(
            RawTransactionRow(1L, "sig-1", 42L, 7L, byteArrayOf(), "{}"),
            null,
            listOf(
                DepositCreated(vault, investor1, 11L, 100L, 1_700_000_000L),
                InvestmentSettled(vault, investor1, 11L, 100L, 90L, 1_100_000L, 5L, 1_700_000_001L),
                InvestmentRejected(vault, investor2, 12L, 50L, 1_700_000_002L),
            ),
        )

        handler.handle(transaction, DSL.using(SQLDialect.POSTGRES))

        assertEquals(1, depositCreatedCalls.get())
        assertEquals(1, investmentSettledCalls.get())
        assertEquals(1, investmentRejectedCalls.get())
    }
}
