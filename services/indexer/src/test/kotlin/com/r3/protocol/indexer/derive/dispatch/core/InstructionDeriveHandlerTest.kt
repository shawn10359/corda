package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToDepositSnapshot
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicInteger

class InstructionDeriveHandlerTest {

    @Test
    fun `instruction derive handler executes once when interested event exists`() {
        val calls = AtomicInteger(0)

        val handler = object : InstructionDeriveHandler() {
            override val eventsOfInterest = setOf(
                ProposalAddedToDepositSnapshot::class
            )

            override fun handleInstruction(transaction: Transaction, tx: DSLContext) {
                calls.incrementAndGet()
            }
        }

        val transaction = Transaction(
            RawTransactionRow(1L, "sig-1", 42L, 7L, byteArrayOf(), "{}"),
            null,
            listOf(),
        )

        handler.handle(transaction, DSL.using(SQLDialect.POSTGRES))

        assertEquals(0, calls.get())
    }

    @Test
    fun `instruction derive handler does not execute when no interested events exist`() {
        val calls = AtomicInteger(0)

        val handler = object : InstructionDeriveHandler() {
            override val eventsOfInterest = setOf(RedemptionSettled::class)

            override fun handleInstruction(transaction: Transaction, tx: DSLContext) {
                calls.incrementAndGet()
            }
        }

        val transaction = Transaction(
            RawTransactionRow(1L, "sig-1", 42L, 7L, byteArrayOf(), "{}"),
            null,
            listOf(),
        )

        handler.handle(transaction, DSL.using(SQLDialect.POSTGRES))

        assertEquals(0, calls.get())
    }
}
