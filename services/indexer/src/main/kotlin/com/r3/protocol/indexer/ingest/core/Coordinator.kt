package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.repository.api.IngestionRepository
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Coordinates ingestion of events from one or more streams into durable indexed records.
 * Tracks slot progression per stream and signals the persistence layer when a slot is complete.
 */
open class Coordinator(
    streams: Set<Stream>,
    private val slotStore: IngestionRepository,
    private val progressTracker: SlotWatermarkTracker,
    private val bootstrapSlotDiscoverer: BootstrapSlotDiscoverer,
) {
    init {
        require(streams.isNotEmpty()) { "streams must not be empty" }
    }

    private val mutex = Mutex()
    private val logger = KotlinLogging.logger {}
    private val initialized = AtomicBoolean(false)
    private val initMutex = Mutex()
    private var startupSlot: Long = 0L

    // One-time initialization from repository cursor, must be called before processing any data.
    private suspend fun ensureInitialized() {
        initMutex.withLock {
            if (initialized.get()) return

            val lastProcessedSlot = slotStore.readLastProcessedSlot()
                ?: run {
                    val programDeploymentInfo = bootstrapSlotDiscoverer.getLastDeployOrUpgradeSlot()
                    logger.info {
                        "No prior slot recorded in db, discovered slot from RPC=$programDeploymentInfo"
                    }
                    // decrement by -1 will allow to ingest this slot
                    (programDeploymentInfo.slot - 1).also { slotStore.initializeCursor(it) }
                }
            mutex.withLock {
                logger.debug { "Coordinator initializing to slot=$lastProcessedSlot" }
                progressTracker.initializeProgress(lastProcessedSlot)
            }

            startupSlot = lastProcessedSlot + 1
            initialized.set(true)

            logger.info {
                "Coordinator initialized. lastProcessedSlot=$lastProcessedSlot, startupSlot=$startupSlot"
            }
        }
    }

    suspend fun getStartupSlot(): Long {
        ensureInitialized()
        return startupSlot
    }

    /** Returns the current durable upper bound across all streams. */
    open suspend fun getDurableUpperBound(): Long {
        ensureInitialized()
        return mutex.withLock {
            progressTracker.durableUpperBound()
        }
    }

    /**
     * Ingests a single already-decoded transaction and advances slot progress for [stream].
     * Signals the persistence layer if the slot is now complete across all streams.
     */
    open suspend fun ingestTransaction(rawTransaction: RawTransaction, stream: Stream) {
        ensureInitialized()

        val upperBound = mutex.withLock {
            val flushUpperBound = progressTracker.onSlot(stream, rawTransaction.slot)
            logger.debug {
                "buffer progress tracker updated. stream=$stream, slot=${rawTransaction.slot}, " +
                    "flushUpperBound=$flushUpperBound"
            }
            slotStore.addTransaction(rawTransaction)
            flushUpperBound
        }
        slotStore.markTransactionsDurableUpTo(upperBound)
        logger.debug { "buffer drain completed for signature=${rawTransaction.signature}" }
    }

    /**
     * Explicitly advances [stream]'s watermark to [progressedSlotInclusive].
     * If all streams have reached this slot, the persistence layer is signaled to commit up to this point.
     */
    open suspend fun markSlotCompleted(progressedSlotInclusive: Long, stream: Stream) {
        ensureInitialized()
        val (previousUpperBound, flushUpperBound) = mutex.withLock {
            progressTracker.durableUpperBound() to progressTracker.onSlotAdvanced(stream, progressedSlotInclusive)
        }
        if (flushUpperBound > previousUpperBound) {
            logger.info { "ingestion advanced to slot=$flushUpperBound. stream=$stream" }
        }
        slotStore.markTransactionsDurableUpTo(flushUpperBound)
    }
}
