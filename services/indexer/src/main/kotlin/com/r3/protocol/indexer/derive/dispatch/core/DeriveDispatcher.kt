package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.parsing.RawTransactionContextParser
import com.r3.protocol.indexer.derive.dispatch.parsing.VaultEventFilter
import com.r3.protocol.indexer.derive.source.api.DeriveCursor
import com.r3.protocol.indexer.derive.source.api.ProcessorCursorStore
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.derive.source.api.RawTransactionStore
import io.github.oshai.kotlinlogging.KotlinLogging
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.sql.DataSource

/**
 * Background dispatcher for derived processing.
 *
 * The dispatcher continuously polls [rawTransactionSource] for rows after the last persisted cursor,
 * parses each row, and invokes all [handlers] for that parsed transaction.
 *
 * The row is marked as processed after all handlers successfully complete their computation for this row.
 * The underlying database commits only after the row is processed, ensuring the effects of each
 * handler's work appear in the database consistently.
 *
 * A failed row halts the dispatcher on that row, as derived state is order-dependent. It is retried
 * with exponential backoff, from [pollIntervalMs] up to [maxFailureBackoffMs].
 */
class DeriveDispatcher(
    private val rawTransactionSource: RawTransactionStore,
    private val cursorStore: ProcessorCursorStore,
    private val processorName: String,
    private val handlers: List<DeriveHandler>,
    private val vaultProgramId: PublicKey,
    private val eventFilter: VaultEventFilter,
    private val transactionDataSource: DataSource,
    private val pollIntervalMs: Long = 1_000L,
    private val batchSize: Int = 500,
    private val maxFailureBackoffMs: Long = 60_000L,
) {
    private val logger = KotlinLogging.logger {}

    @Volatile
    private var running = false
    private var worker: Thread? = null

    @Volatile
    private var handlerExecutor: ExecutorService? = null

    fun start() {
        if (running) return
        handlerExecutor = createHandlerExecutor()
        running = true
        val executor = checkNotNull(handlerExecutor) {
            "handler executor is not initialized. processorName=$processorName"
        }
        val workerThread = createWorker(executor).apply { isDaemon = true }
        worker = workerThread
        workerThread.start()
    }

    private fun createHandlerExecutor(): ExecutorService =
        Executors.newFixedThreadPool(maxOf(1, handlers.size)) { runnable ->
            Thread(runnable, "derive-handler-$processorName").apply { isDaemon = true }
        }

    private fun createWorker(executor: ExecutorService): Thread =
        Thread({ dispatchLoop(executor) }, "derive-dispatch-$processorName")

    private fun dispatchLoop(executor: ExecutorService) {
        var cursor = cursorStore.readLastProcessedCursor(processorName)
        var consecutiveFailures = 0
        logStartup(cursor)

        while (running) {
            val rows = readBatch(cursor)
            if (rows == null) {
                // readBatch already slept and logged in this branch
            } else if (rows.isEmpty()) {
                sleepUnlessInterrupted(pollIntervalMs)
            } else {
                val batchResult = processBatch(rows, cursor, executor)
                if (batchResult.lastSuccessfulCursor != cursor) {
                    consecutiveFailures = 0
                }
                cursor = batchResult.lastSuccessfulCursor
                if (batchResult.failed) {
                    consecutiveFailures++
                    sleepUnlessInterrupted(failureBackoffMs(consecutiveFailures))
                } else if (rows.size < batchSize) {
                    sleepUnlessInterrupted(pollIntervalMs)
                }
            }
        }
    }

    private fun failureBackoffMs(consecutiveFailures: Int): Long {
        val doublings = (consecutiveFailures - 1).coerceIn(0, MAX_BACKOFF_DOUBLINGS)
        return minOf(pollIntervalMs shl doublings, maxFailureBackoffMs)
    }

    private fun logStartup(cursor: DeriveCursor) {
        logger.info {
            "derive dispatcher started. processorName=$processorName, " +
                "handlers=${handlers.map { it::class.simpleName }}, " +
                "lastProcessedSlot=${cursor.slot}, lastProcessedOrderInSlot=${cursor.orderInSlot}"
        }
    }

    private fun readBatch(cursor: DeriveCursor): List<RawTransactionRow>? {
        return try {
            rawTransactionSource.readAfter(cursor.slot, cursor.orderInSlot, batchSize)
        } catch (e: Exception) {
            logger.error(e) {
                "derive dispatcher failed to read raw transactions. processorName=$processorName"
            }
            sleepUnlessInterrupted(pollIntervalMs)
            null
        }
    }

    private fun processBatch(
        rows: List<RawTransactionRow>,
        initialCursor: DeriveCursor,
        executor: ExecutorService,
    ): BatchProcessingResult {
        var cursor = initialCursor
        for (row in rows) {
            val succeeded = processRow(row, executor)
            if (!succeeded) {
                return BatchProcessingResult(lastSuccessfulCursor = cursor, failed = true)
            }
            cursor = DeriveCursor(slot = row.slot, orderInSlot = row.orderInSlot)
        }
        return BatchProcessingResult(lastSuccessfulCursor = cursor, failed = false)
    }

    private fun processRow(row: RawTransactionRow, executor: ExecutorService): Boolean {
        val connection = transactionDataSource.connection
        connection.autoCommit = false
        val tx = DSL.using(connection, SQLDialect.POSTGRES)

        return try {
            executeHandlers(row, tx, executor)
            cursorStore.advanceLastProcessedCursor(
                tx,
                processorName,
                DeriveCursor(slot = row.slot, orderInSlot = row.orderInSlot),
            )
            connection.commit()
            true
        } catch (_: Exception) {
            runCatching { connection.rollback() }
            logger.warn {
                "derive dispatcher stopped batch after handler failure. processorName=$processorName, " +
                    "id=${row.id}, signature=${row.signature}"
            }
            false
        } finally {
            runCatching { connection.autoCommit = true }
            runCatching { connection.close() }
        }
    }

    private fun executeHandlers(row: RawTransactionRow, tx: org.jooq.DSLContext, executor: ExecutorService) {
        val parsedRow = RawTransactionContextParser.parse(row, vaultProgramId, eventFilter)
        val futures = handlers.map { handler ->
            executor.submit {
                try {
                    handler.handle(parsedRow, tx)
                } catch (e: Exception) {
                    logger.error(e) {
                        "derive handler failed. processorName=$processorName," +
                            " handler=${handler::class.simpleName}, " +
                            "id=${row.id}, signature=${row.signature}"
                    }
                    throw e
                }
            }
        }

        val firstFailure = firstExecutionFailure(futures)
        if (firstFailure != null) {
            throw firstFailure
        }
    }

    private fun firstExecutionFailure(futures: List<java.util.concurrent.Future<*>>): Exception? {
        var firstFailure: Exception? = null
        for (future in futures) {
            try {
                future.get()
            } catch (e: ExecutionException) {
                if (firstFailure == null) {
                    firstFailure = (e.cause as? Exception) ?: RuntimeException(e.cause ?: e)
                }
            }
        }
        return firstFailure
    }

    private data class BatchProcessingResult(
        val lastSuccessfulCursor: DeriveCursor,
        val failed: Boolean,
    )

    fun stop() {
        running = false
        worker?.interrupt()
        try {
            worker?.join()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        worker = null
        handlerExecutor?.shutdownNow()
        runCatching { handlerExecutor?.awaitTermination(5, TimeUnit.SECONDS) }
        handlerExecutor = null
        logger.info { "derive dispatcher stopped. processorName=$processorName" }
    }

    private fun sleepUnlessInterrupted(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    private companion object {
        // Keeps the shift from overflowing; the cap is reached long before this.
        const val MAX_BACKOFF_DOUBLINGS = 20
    }
}
