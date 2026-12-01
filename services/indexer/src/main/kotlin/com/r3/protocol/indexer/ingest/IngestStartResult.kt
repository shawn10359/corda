package com.r3.protocol.indexer.ingest

import kotlinx.coroutines.Job

/**
 * Result of starting the ingest pipeline.
 *
 * @property pipeline the pipeline instance (needed for [IngestPipeline.close])
 * @property driverJob the job that completes when all drivers finish
 */
data class IngestStartResult(
    val pipeline: IngestPipeline,
    val driverJob: Job,
)
