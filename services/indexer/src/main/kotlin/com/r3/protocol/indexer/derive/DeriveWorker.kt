package com.r3.protocol.indexer.derive

/**
 * Lifecycle contract for derive subsystem workers that run on dedicated daemon threads.
 * Each worker manages its own thread(s) internally — callers just start/stop them.
 */
interface DeriveWorker {
    fun start()
    fun stop()
}
