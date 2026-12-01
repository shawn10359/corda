package com.r3.protocol.indexer.projector.pnl

import com.r3.protocol.indexer.derive.DeriveWorker
import com.r3.protocol.indexer.projector.core.ProjectorWorker
import software.sava.core.accounts.PublicKey

/**
 * Polling projector that recomputes [investor_pnl_daily_snapshot] (one row per investor per NAV
 * date) whenever relevant derived tables change.
 */
class InvestorPnlProjector(
    private val store: InvestorPnlStore,
    private val vault: PublicKey,
    private val vTokenMint: PublicKey,
    /**
     * Per mint, because the cursor's primary key is (processor_name, source_table) while the
     * tracked sources are scoped to this mint and vault. Sharing one name across mints would
     * have them overwrite each other's high-watermark: the mint with the higher max id advances
     * the shared row, every other mint then reads "no new work" forever and never produces a
     * snapshot.
     */
    private val processorName: String = "investor-pnl-projector:${vTokenMint.toBase58()}",
    private val pollIntervalMs: Long = 1_000L,
) : DeriveWorker {
    private val runtime = ProjectorWorker(
        processorName = processorName,
        hasNewData = {
            store.hasNewWork(processorName, vault.toBase58(), vTokenMint.toBase58())
        },
        recompute = {
            store.recomputeForMint(processorName, vault.toBase58(), vTokenMint.toBase58())
        },
        readVersionFailureLogMessage = "pnl projector failed to read derived-table change version",
        recomputeFailureLogMessage = "pnl projector failed to recompute daily snapshots",
        pollIntervalMs = pollIntervalMs,
    )

    override fun start() {
        runtime.start()
    }

    override fun stop() {
        runtime.stop()
    }
}
