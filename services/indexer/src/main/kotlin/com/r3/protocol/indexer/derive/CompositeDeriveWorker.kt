package com.r3.protocol.indexer.derive

import com.r3.protocol.indexer.derive.dispatch.core.DeriveDispatcher

/**
 * Composite [DeriveWorker] that starts/stops a list of workers in order.
 * Workers are stopped in reverse order to drain the dispatcher before projectors.
 */
class CompositeDeriveWorker(private val workers: List<Any>) : DeriveWorker {
    override fun start() {
        // Workers are already started by startDerivationPipeline
    }

    override fun stop() {
        // Stop in reverse order: projectors first, then dispatcher
        workers.reversed().forEach { worker ->
            when (worker) {
                is DeriveWorker -> worker.stop()
                is DeriveDispatcher -> worker.stop()
            }
        }
    }
}
