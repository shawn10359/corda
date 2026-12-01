package com.r3.protocol.indexer.projector.core

import com.r3.protocol.indexer.derive.DeriveWorker
import io.github.oshai.kotlinlogging.KotlinLogging

/**
 * Generic polling projector runtime to perform computation over arbitrary set of data (tables)..
 *
 * Periodically asks [hasNewData] whether any tracked source advanced. When it has, invokes
 * [recompute], which is expected to recompute the projection AND advance its persisted source
 * cursors atomically (so a crash mid-recompute leaves the cursor un-advanced and retries).
 * Runs on a single daemon thread — no coroutines needed because all I/O is blocking JDBC.
 */
class ProjectorWorker(
    private val processorName: String,
    private val hasNewData: () -> Boolean,
    private val recompute: () -> Unit,
    private val readVersionFailureLogMessage: String,
    private val recomputeFailureLogMessage: String,
    private val pollIntervalMs: Long = 1_000L,
) : DeriveWorker {
    private val logger = KotlinLogging.logger {}

    @Volatile private var running = false
    private var worker: Thread? = null

    override fun start() {
        if (running) return
        running = true
        worker = Thread({
            while (running) {
                val due = try {
                    hasNewData()
                } catch (e: Exception) {
                    logger.error(e) { readVersionFailureLogMessage }
                    sleepUnlessInterrupted(pollIntervalMs)
                    continue
                }

                if (due) {
                    try {
                        recompute()
                    } catch (e: Exception) {
                        logger.error(e) { recomputeFailureLogMessage }
                    }
                }

                sleepUnlessInterrupted(pollIntervalMs)
            }
        }, "projector-$processorName")
        worker!!.isDaemon = true
        worker!!.start()
    }

    override fun stop() {
        running = false
        worker?.interrupt()
        worker?.join()
        worker = null
    }

    private fun sleepUnlessInterrupted(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }
}
