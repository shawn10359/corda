package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction
import io.github.oshai.kotlinlogging.KotlinLogging
import java.util.*

/**
 * Pure in-memory buffer and batching engine for ingested transactions.
 *
 * Holds all pending (not-yet-durable) transactions indexed by slot, applies
 * late-data and duplicate-signature filtering, and builds bounded [DrainBatch]
 * instances ready for persistence.  Contains no I/O, no coroutines, and no
 * database dependencies — safe to unit-test without any infrastructure.
 *
 * **Not thread-safe.** Must be called from a single coroutine (the actor loop
 * in [com.r3.protocol.indexer.ingest.repository.db.DbIngestionRepository]).
 *
 * @param maxSlotsPerDrain  maximum number of slots included in one [DrainBatch].
 * @param maxRecordsPerDrain maximum number of transaction rows included in one [DrainBatch].
 */
class IngestionBuffer(
    private val maxSlotsPerDrain: Int = 64,
    private val maxRecordsPerDrain: Int = 20_000,
) {
    private val logger = KotlinLogging.logger {}

    private data class PendingSlot(
        val transactionsBySignature: MutableMap<String, RawTransaction> = linkedMapOf(),
    )

    private val pendingBySlot = TreeMap<Long, PendingSlot>()
    var durableRequestedUpTo: Long = Long.MIN_VALUE
        private set

    val bufferedSlotCount: Int get() = pendingBySlot.size

    /**
     * Buffer [transaction] for future persistence.
     *
     * Drops, with a warning, transactions whose slot is at or below [currentLastCommittedSlot]
     * (already durable) and warns on duplicate signatures within the same slot.
     */
    fun addTransaction(transaction: RawTransaction, currentLastCommittedSlot: Long) {
        val slot = transaction.slot
        val signature = transaction.signature

        if (slot <= currentLastCommittedSlot) {
            // WARN: the transaction is lost unless an earlier batch already persisted it.
            logger.warn {
                "buffer engine ignoring late signature at/below durable cursor. " +
                    "slot=$slot, signature=$signature, lastCommitted=$currentLastCommittedSlot"
            }
            return
        }

        val pending = pendingBySlot.getOrPut(slot) { PendingSlot() }
        if (pending.transactionsBySignature.containsKey(signature)) {
            logger.warn {
                "buffer engine duplicate signature in pending buffer. slot=$slot, signature=$signature"
            }
        } else {
            pending.transactionsBySignature[signature] = transaction
            logger.debug {
                "buffer engine buffered signature. slot=$slot, signature=$signature, " +
                    "bufferedSlots=${pendingBySlot.size}"
            }
        }
    }

    /**
     * Advance the durable watermark to [slotInclusive] (monotonic — lower values are ignored).
     */
    fun markDurableUpTo(slotInclusive: Long) {
        if (slotInclusive > durableRequestedUpTo) {
            durableRequestedUpTo = slotInclusive
        }
    }

    /**
     * Build the next [DrainBatch] that can be persisted contiguously from
     * [currentLastCommittedSlot]+1 up to [durableRequestedUpTo], respecting the
     * slot and record caps.
     *
     * Returns `null` when there is nothing to flush (watermark not advanced, or
     * already up-to-date).
     *
     * **Side-effect:** removes drained slots from the internal pending map.  If
     * persistence subsequently throws the slot data is intentionally lost from
     * memory — the process is expected to restart and replay from the last committed
     * cursor.
     */
    fun buildNextBatch(currentLastCommittedSlot: Long): DrainBatch? {
        if (durableRequestedUpTo == Long.MIN_VALUE) {
            logger.debug { "buffer engine buildNextBatch skipped — no durable watermark set" }
            return null
        }
        if (durableRequestedUpTo <= currentLastCommittedSlot) return null

        val nextSlot = currentLastCommittedSlot + 1

        var advanceTo = currentLastCommittedSlot
        var drainedSlotCount = 0
        var drainedRecordCount = 0
        val drainedTransactions = mutableListOf<RawTransaction>()

        var slot = nextSlot
        while (slot <= durableRequestedUpTo) {
            val pending = pendingBySlot[slot]
            val slotRecordCount = pending?.transactionsBySignature?.size ?: 0

            val wouldExceedSlotCap = drainedSlotCount > 0 && drainedSlotCount + 1 > maxSlotsPerDrain
            val wouldExceedRecordCap =
                drainedRecordCount > 0 && drainedRecordCount + slotRecordCount > maxRecordsPerDrain

            if (wouldExceedSlotCap || wouldExceedRecordCap) break

            if (pending != null) {
                drainedTransactions.addAll(pending.transactionsBySignature.values)
                pendingBySlot.remove(slot)
            }

            advanceTo = slot
            drainedSlotCount++
            drainedRecordCount += slotRecordCount
            slot++
        }

        if (advanceTo <= currentLastCommittedSlot) return null

        return DrainBatch(
            slotCount = drainedSlotCount,
            drainedTransactions = drainedTransactions,
            advanceCursorTo = advanceTo,
        )
    }
}
