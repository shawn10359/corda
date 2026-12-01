package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.repository.api.IngestionRepository
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicLong
import javax.sql.DataSource

/**
 * Durable ingestion repository for transaction rows and finalized cursor progression.
 *
 * Acts as an actor: all writes are serialised through an internal command channel so the
 * caller never needs to worry about concurrency.  The actual buffering/batching logic
 * lives in [IngestionBuffer] (pure, testable without a DB) and I/O is handled by
 * [IngestionPersistence] (swappable in tests).
 *
 * Public write calls may be buffered briefly during bursts.
 * Backpressure starts once the command queue reaches its configured capacity.
 * Completion of a write call does not guarantee that data has already been persisted.
 * Cursor progression is contiguous.
 * SQL is committed atomically per flush batch.
 * Writes are idempotent for duplicates/late data.
 */
class DbIngestionRepository(
    dataSource: DataSource,
    parentScope: CoroutineScope,
    maxSlotsPerDrain: Int = 64,
    maxRecordsPerDrain: Int = 20_000,
    commandBufferCapacity: Int = 10_000,
    // expose to allow testing DbIngestionRepository without real database
    private val persistence: IngestionPersistence = PostgresIngestionPersistence(dataSource),
) : IngestionRepository {

    init {
        require(commandBufferCapacity > 0) { "commandBufferCapacity must be > 0" }
    }

    private val bufferEngine = IngestionBuffer(
        maxSlotsPerDrain = maxSlotsPerDrain,
        maxRecordsPerDrain = maxRecordsPerDrain,
    )

    private sealed interface Command {
        data class AddSignature(
            val transaction: RawTransaction,
            val reply: CompletableDeferred<Unit>,
        ) : Command

        data class MarkDurableUpTo(
            val slotInclusive: Long,
            val reply: CompletableDeferred<Unit>,
        ) : Command

        data class Shutdown(
            val reply: CompletableDeferred<Unit>,
        ) : Command
    }

    private val logger = KotlinLogging.logger {}

    private val scope = CoroutineScope(
        parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job.Key])
    )

    private val commands = Channel<Command>(
        capacity = commandBufferCapacity,
        onBufferOverflow = BufferOverflow.SUSPEND,
    )

    private val lastCommittedSlot = AtomicLong(-1L)
    private lateinit var processingJob: Job

    /**
     * Initialize cursor row, load the durable slot, and start the actor loop.
     *
     * Must be called exactly once, before any other method, and before [close].
     * Performs blocking JDBC work on [Dispatchers.IO].
     */
    suspend fun start() {
        check(!::processingJob.isInitialized) { "DbIngestionRepository.start() called twice" }
        val initialSlot = withContext(Dispatchers.IO) {
            persistence.ensureCursorRow()
            persistence.readInitialSlot()
        }
        lastCommittedSlot.set(initialSlot)

        processingJob = scope.launch(Dispatchers.IO) {
            runLoop(initialSlot)
        }
    }

    /**
     * Register one [RawTransaction] for future persistence.
     *
     * Duplicate signatures and slots already finalized are silently dropped.
     * During bursts, the call may wait in the internal queue before being handled.
     */
    override suspend fun addTransaction(transaction: RawTransaction) {
        val reply = CompletableDeferred<Unit>()
        commands.send(Command.AddSignature(transaction, reply))
        reply.await()
    }

    /**
     * Request durable progression through [slotInclusive].
     *
     * Cursor advancement is contiguous and may span multiple DB batches when caps are hit.
     */
    override suspend fun markTransactionsDurableUpTo(slotInclusive: Long) {
        val reply = CompletableDeferred<Unit>()
        commands.send(Command.MarkDurableUpTo(slotInclusive, reply))
        reply.await()
    }

    /** Return the latest committed finalized slot snapshot. */
    override suspend fun readLastProcessedSlot(): Long? = lastCommittedSlot.get().takeIf { it > -1L }

    override suspend fun initializeCursor(slotInclusive: Long) {
        check(lastCommittedSlot.compareAndSet(-1L, slotInclusive)) {
            "cursor already recorded at slot=${lastCommittedSlot.get()}, cannot initialize to slot=$slotInclusive"
        }
        logger.info { "db repository cursor initialized from bootstrap slot. lastCommittedSlot=$slotInclusive" }
    }

    /** Stop processing and wait for in-flight queued work to finish. */
    override suspend fun close() {
        check(::processingJob.isInitialized) { "DbIngestionRepository.close() called before start()" }
        val reply = CompletableDeferred<Unit>()
        commands.send(Command.Shutdown(reply))
        reply.await()
        processingJob.join()
        scope.cancel()
    }

    private suspend fun runLoop(initialLastCommittedSlot: Long) {
        logger.info { "db repository actor started. lastCommittedSlot=$initialLastCommittedSlot" }
        try {
            for (command in commands) {
                when (command) {
                    is Command.AddSignature -> command.runCatching {
                        bufferEngine.addTransaction(transaction, lastCommittedSlot.get())
                        reply.complete(Unit)
                    }.onFailure { command.reply.completeExceptionally(it) }

                    is Command.MarkDurableUpTo -> command.runCatching {
                        bufferEngine.markDurableUpTo(slotInclusive)
                        flushDurablePrefix()
                        reply.complete(Unit)
                    }.onFailure { command.reply.completeExceptionally(it) }

                    is Command.Shutdown -> {
                        try {
                            logger.info {
                                "db repository actor shutting down. " +
                                    "bufferedSlots=${bufferEngine.bufferedSlotCount}, " +
                                    "lastCommittedSlot=${lastCommittedSlot.get()}"
                            }
                            command.reply.complete(Unit)
                        } catch (t: Throwable) {
                            command.reply.completeExceptionally(t)
                        } finally {
                            commands.close()
                        }
                        break
                    }
                }
            }
        } finally {
            logger.info { "db repository actor stopped" }
        }
    }

    /**
     * Drain as many contiguous batches as the engine produces, persisting each one atomically.
     */
    private fun flushDurablePrefix() {
        while (true) {
            val currentLast = lastCommittedSlot.get()
            val batch = bufferEngine.buildNextBatch(currentLast) ?: return

            persistence.persistBatch(batch)
            lastCommittedSlot.set(batch.advanceCursorTo)

            if (batch.drainedTransactions.isEmpty()) {
                logger.debug { "db repository advanced cursor. advancedTo=${batch.advanceCursorTo}" }
            } else {
                logger.info {
                    "db repository persisted transactions. advancedTo=${batch.advanceCursorTo}, " +
                        "signatures=${batch.drainedTransactions.map { it.signature }}"
                }
            }

            if (batch.advanceCursorTo >= bufferEngine.durableRequestedUpTo) return
        }
    }
}
