package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.core.support.noOpDataSource
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.dispatch.parsing.VaultEventFilter
import com.r3.protocol.indexer.derive.source.api.DeriveCursor
import com.r3.protocol.indexer.derive.source.api.ProcessorCursorStore
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.derive.source.api.RawTransactionStore
import org.jooq.DSLContext
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// Testing if dispatcher calls handlers correctly
class DeriveDispatcherTest {

    private val row = RawTransactionRow(1L, "sig-1", 42L, 7L, byteArrayOf(), "{}")

    @Test
    fun `single data row is processed by two handlers before marking is completed (commited)`() {
        val source = object : RawTransactionStore {
            override fun readAfter(
                lastProcessedSlot: Long,
                lastProcessedOrderInSlot: Long,
                limit: Int,
            ): List<RawTransactionRow> {
                return if (
                    lastProcessedSlot < row.slot ||
                    (lastProcessedSlot == row.slot && lastProcessedOrderInSlot < row.orderInSlot)
                ) {
                    listOf(row)
                } else {
                    emptyList()
                }
            }
        }

        val cursorAdvanced = CountDownLatch(1)
        val commitCalled = CountDownLatch(1)
        val commitCount = AtomicInteger(0)
        val handlersEntered = CountDownLatch(2)
        val releaseHandlers = CountDownLatch(1)
        val cursorStore = object : ProcessorCursorStore {
            override fun readLastProcessedCursor(processorName: String): DeriveCursor = DeriveCursor(0L, 0L)

            override fun advanceLastProcessedCursor(processorName: String, cursor: DeriveCursor) {
                if (cursor.slot == row.slot && cursor.orderInSlot == row.orderInSlot) {
                    cursorAdvanced.countDown()
                }
            }

            override fun advanceLastProcessedCursor(tx: DSLContext, processorName: String, cursor: DeriveCursor) {
                advanceLastProcessedCursor(processorName, cursor)
            }
        }

        val handlerCalls = AtomicInteger(0)
        val handlers = listOf(
            object : DeriveHandler {
                override fun handle(transaction: Transaction, tx: DSLContext) {
                    assertEquals(row.id, transaction.row.id)
                    handlersEntered.countDown()
                    assertTrue(releaseHandlers.await(2, TimeUnit.SECONDS), "handler 1 did not get release signal")
                    handlerCalls.incrementAndGet()
                }
            },
            object : DeriveHandler {
                override fun handle(transaction: Transaction, tx: DSLContext) {
                    assertEquals(row.id, transaction.row.id)
                    handlersEntered.countDown()
                    assertTrue(releaseHandlers.await(2, TimeUnit.SECONDS), "handler 2 did not get release signal")
                    handlerCalls.incrementAndGet()
                }
            },
        )

        val commitSawAllHandlersCompleted = AtomicBoolean(false)
        val dispatcher = DeriveDispatcher(
            rawTransactionSource = source,
            cursorStore = cursorStore,
            processorName = "derive-dispatcher-test",
            handlers = handlers,
            vaultProgramId = PublicKey.NONE,
            eventFilter = VaultEventFilter(emptySet()),
            transactionDataSource = noOpDataSource(commitCount, commitCalled) {
                commitSawAllHandlersCompleted.set(handlerCalls.get() == 2)
            },
            pollIntervalMs = 10,
            batchSize = 10,
        )

        try {
            dispatcher.start()
            assertTrue(handlersEntered.await(2, TimeUnit.SECONDS), "expected both handlers to start")

            releaseHandlers.countDown()
            assertTrue(cursorAdvanced.await(2, TimeUnit.SECONDS), "expected cursor to be advanced for test row")
            assertTrue(commitCalled.await(2, TimeUnit.SECONDS), "expected connection.commit() to be called")
            assertEquals(2, handlerCalls.get(), "expected both handlers to process the same row")
            assertEquals(1, commitCount.get(), "expected exactly one commit for the single processed row")
            // proof that handlers have finished before a commit
            assertTrue(commitSawAllHandlersCompleted.get(), "commit was called before both handlers completed")
        } finally {
            dispatcher.stop()
        }
    }

    @Test
    fun `when one handler throws, row is not committed and cursor is not advanced`() {
        val emitted = AtomicBoolean(false)
        val source = object : RawTransactionStore {
            override fun readAfter(
                lastProcessedSlot: Long,
                lastProcessedOrderInSlot: Long,
                limit: Int,
            ): List<RawTransactionRow> {
                return if (emitted.compareAndSet(false, true)) listOf(row) else emptyList()
            }
        }

        val commitCalled = CountDownLatch(1)
        val commitCount = AtomicInteger(0)
        val handlersEntered = CountDownLatch(2)
        val cursorAdvanceCount = AtomicInteger(0)
        val thrownByHandler = AtomicReference<RuntimeException?>(null)
        val cursorStore = object : ProcessorCursorStore {
            override fun readLastProcessedCursor(processorName: String): DeriveCursor = DeriveCursor(0L, 0L)

            override fun advanceLastProcessedCursor(processorName: String, cursor: DeriveCursor) {
                if (cursor.slot == row.slot && cursor.orderInSlot == row.orderInSlot) {
                    cursorAdvanceCount.incrementAndGet()
                }
            }

            override fun advanceLastProcessedCursor(tx: DSLContext, processorName: String, cursor: DeriveCursor) {
                advanceLastProcessedCursor(processorName, cursor)
            }
        }

        val handlers = listOf(
            object : DeriveHandler {
                override fun handle(transaction: Transaction, tx: DSLContext) {
                    assertEquals(row.id, transaction.row.id)
                    handlersEntered.countDown()
                }
            },
            object : DeriveHandler {
                override fun handle(transaction: Transaction, tx: DSLContext) {
                    assertEquals(row.id, transaction.row.id)
                    handlersEntered.countDown()
                    val failure = RuntimeException("handler failure")
                    thrownByHandler.set(failure)
                    throw failure
                }
            },
        )

        val dispatcher = DeriveDispatcher(
            rawTransactionSource = source,
            cursorStore = cursorStore,
            processorName = "derive-dispatcher-test-failure",
            handlers = handlers,
            vaultProgramId = PublicKey.NONE,
            eventFilter = VaultEventFilter(emptySet()),
            transactionDataSource = noOpDataSource(commitCount, commitCalled) {},
            pollIntervalMs = 10,
            batchSize = 10,
        )

        try {
            dispatcher.start()
            assertTrue(handlersEntered.await(2, TimeUnit.SECONDS), "expected both handlers to run for the row")

            // give dispatcher enough time to finish the failing row path and attempt commit if it was going to
            Thread.sleep(200)

            assertTrue(thrownByHandler.get() != null, "expected one handler to throw")
            assertEquals(0, commitCount.get(), "commit must not be called when a handler fails")
            assertEquals(0, cursorAdvanceCount.get(), "cursor must not advance when a handler fails")
        } finally {
            dispatcher.stop()
        }
    }

    @Test
    fun `a row that always fails is retried with backoff, not in a tight loop`() {
        val source = object : RawTransactionStore {
            override fun readAfter(
                lastProcessedSlot: Long,
                lastProcessedOrderInSlot: Long,
                limit: Int,
            ): List<RawTransactionRow> = listOf(row)
        }
        val cursorStore = object : ProcessorCursorStore {
            override fun readLastProcessedCursor(processorName: String): DeriveCursor = DeriveCursor(0L, 0L)

            override fun advanceLastProcessedCursor(processorName: String, cursor: DeriveCursor) = Unit

            override fun advanceLastProcessedCursor(tx: DSLContext, processorName: String, cursor: DeriveCursor) = Unit
        }
        val attempts = AtomicInteger(0)
        val handlers = listOf(
            object : DeriveHandler {
                override fun handle(transaction: Transaction, tx: DSLContext) {
                    attempts.incrementAndGet()
                    throw IllegalStateException("poison row")
                }
            },
        )

        val dispatcher = DeriveDispatcher(
            rawTransactionSource = source,
            cursorStore = cursorStore,
            processorName = "derive-dispatcher-test-backoff",
            handlers = handlers,
            vaultProgramId = PublicKey.NONE,
            eventFilter = VaultEventFilter(emptySet()),
            transactionDataSource = noOpDataSource(AtomicInteger(0), CountDownLatch(1)) {},
            pollIntervalMs = 10,
            batchSize = 10,
            maxFailureBackoffMs = 1_000,
        )

        try {
            dispatcher.start()
            // Backoff of 10, 20, 40, 80, 160 ms allows about 6 attempts in 500 ms
            Thread.sleep(500)
            assertTrue(attempts.get() in 2..8, "expected a few backed-off retries, got ${attempts.get()}")
        } finally {
            dispatcher.stop()
        }
    }
}
