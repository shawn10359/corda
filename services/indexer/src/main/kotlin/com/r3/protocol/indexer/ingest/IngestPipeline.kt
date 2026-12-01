package com.r3.protocol.indexer.ingest

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.core.Driver
import com.r3.protocol.indexer.ingest.repository.db.DbIngestionRepository
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

class IngestPipeline(
    val drivers: List<Driver>,
    val repository: DbIngestionRepository,
    private val liveSources: List<SolanaSource>,
    private val solanaClient: SolanaClient,
) {
    /**
     * Starts the ingest pipeline: initializes the repository and launches all drivers.
     * Returns a Job that completes when all drivers have completed.
     */
    fun start(scope: CoroutineScope): Job = scope.launch {
        repository.start()
        coroutineScope {
            drivers.forEach { driver -> launch { driver.run() } }
        }
    }

    suspend fun close() {
        var closeFailure: Throwable? = null

        suspend fun closeAndCapture(block: suspend () -> Unit) {
            runCatching { block() }
                .onFailure { error ->
                    val currentFailure = closeFailure
                    if (currentFailure == null) {
                        closeFailure = error
                    } else {
                        currentFailure.addSuppressed(error)
                    }
                }
        }

        liveSources.forEach { liveSource ->
            closeAndCapture { liveSource.close() }
        }
        closeAndCapture { solanaClient.close() }
        closeAndCapture { repository.close() }

        closeFailure?.let { throw it }
    }
}
