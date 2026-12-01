package com.r3.protocol.indexer.ingest

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.IngestIndexerSettings
import com.r3.protocol.indexer.ingest.core.Driver
import com.r3.protocol.indexer.ingest.core.FailFastCoordinator
import com.r3.protocol.indexer.ingest.core.SlotWatermarkTracker
import com.r3.protocol.indexer.ingest.core.Stream
import com.r3.protocol.indexer.ingest.repository.db.DbIngestionRepository
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import com.r3.protocol.indexer.ingest.sources.decorator.FailFastStartupLiveSource
import com.r3.protocol.indexer.ingest.sources.decorator.IdleProgressWatchdogSource
import com.r3.protocol.indexer.ingest.sources.decorator.ReplayingLiveSource
import com.r3.protocol.indexer.ingest.sources.rpc.HolderEnumerationBackfillSource
import com.r3.protocol.indexer.ingest.sources.rpc.RpcBackfillSource
import com.r3.protocol.indexer.ingest.sources.rpc.RpcSlotDiscoverer
import com.r3.protocol.indexer.ingest.sources.rpc.WebsocketSource
import com.r3.protocol.indexer.ingest.sources.rpc.vtokenMintLiveSource
import com.r3.protocol.indexer.measuredSlotDurationMs
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import software.sava.core.accounts.PublicKey
import javax.sql.DataSource

/**
 * Sava pings after 15s of server silence and closes the websocket 15s later, checking every 2s, so a
 * silently dead connection is noticed within ~34s. Every transaction is persisted this much later.
 */
private const val RECONNECT_DETECTION_LAG_MS = 45_000L

private val logger = KotlinLogging.logger {}

/** Logs whatever Sava reports to websocket exception subscribers; connection errors go to its error handler instead. */
private fun SolanaClient.logWebsocketExceptions(client: String) {
    websocket.exceptionSubscribe { error -> logger.warn(error) { "websocket error. client=$client" } }
}

/**
 * Encapsulates ingest pipeline setup and startup.
 *
 * @param settings ingest configuration
 * @param dataSource shared application data source
 * @param appScope application coroutine scope for repository lifecycle and driver launching
 * @return result containing the pipeline and driver job
 */
fun startIngestionPipeline(
    vaultProgramId: PublicKey,
    settings: IngestIndexerSettings,
    dataSource: DataSource,
    solanaClient: SolanaClient,
    vtokenMints: List<PublicKey>,
    vtokenPriceFeeds: List<PublicKey>,
    appScope: CoroutineScope,
): IngestStartResult {
    val repository = DbIngestionRepository(dataSource, parentScope = appScope)

    val streams = (listOf(vaultProgramId) + vtokenMints + vtokenPriceFeeds).map(::Stream).toSet()

    val coordinator = FailFastCoordinator(
        streams = streams,
        slotStore = repository,
        progressTracker = SlotWatermarkTracker(streams),
        bootstrapSlotDiscoverer = RpcSlotDiscoverer(solanaClient, vaultProgramId),
    )

    solanaClient.logWebsocketExceptions("shared")
    val liveSources = mutableListOf<SolanaSource>()
    val vtokenMintSet = vtokenMints.toSet()

    fun buildDriver(stream: Stream): Driver {
        val address = stream.subscribedAddress
        val liveSourceDelegate: SolanaSource
        val subscriptionStatus: SubscriptionStatus
        val backfillSource: SolanaBackfillSource
        val streamClient: SolanaClient
        if (address in vtokenMintSet) {
            // Own dedicated client for TokenAccountChangeSource's programSubscribe — see
            // vtokenMintLiveSource's doc for why it can't share solanaClient's connection.
            val dedicatedClient = SolanaClient(solanaClient.rpcUrl, solanaClient.websocketUrl, solanaClient.commitment)
            dedicatedClient.start()
            dedicatedClient.logWebsocketExceptions("tokenAccounts:$address")
            streamClient = dedicatedClient
            val mintLiveSource = vtokenMintLiveSource(solanaClient, dedicatedClient, address)
            liveSourceDelegate = mintLiveSource
            subscriptionStatus = mintLiveSource
            backfillSource = HolderEnumerationBackfillSource(solanaClient, address)
        } else {
            streamClient = solanaClient
            val websocketSource = WebsocketSource(solanaClient, address)
            liveSourceDelegate = websocketSource
            subscriptionStatus = websocketSource
            backfillSource = RpcBackfillSource(solanaClient, address)
        }
        val measureSlotDurationMs: suspend () -> Double? = {
            withContext(Dispatchers.IO) { streamClient.measuredSlotDurationMs() }
        }

        // Watchdog goes inside ReplayingLiveSource, so its synthetic completions can't get ahead of the backfill.
        // Its lag also covers reconnect detection, so the durable cursor can't pass a gap not yet reported.
        val liveSource = FailFastStartupLiveSource(
            delegate = ReplayingLiveSource(
                live = IdleProgressWatchdogSource(
                    delegate = liveSourceDelegate,
                    slotPollIntervalMs = settings.slotPollIntervalMs,
                    slotCompletionLagMs = maxOf(settings.slotCompletionLagMs, RECONNECT_DETECTION_LAG_MS),
                    measureSlotDurationMs = measureSlotDurationMs,
                ),
                subscriptionStatus = subscriptionStatus,
                backfillSource = backfillSource,
                slotPollIntervalMs = settings.slotPollIntervalMs,
                slotCompletionLagMs = settings.slotCompletionLagMs,
                measureSlotDurationMs = measureSlotDurationMs,
            ),
            slotCompletionLagMs = settings.slotCompletionLagMs,
            measureSlotDurationMs = measureSlotDurationMs,
        )
        liveSources += liveSource
        return Driver(
            stream = stream,
            liveSource = liveSource,
            backfillSource = backfillSource,
            coordinator = coordinator,
            slotPollIntervalMs = settings.slotPollIntervalMs,
            slotCompletionLagMs = settings.slotCompletionLagMs,
            backfillBatchSizeSlots = settings.backfillBatchSizeSlots,
            measureSlotDurationMs = measureSlotDurationMs,
        )
    }

    val pipeline = IngestPipeline(
        drivers = streams.map(::buildDriver),
        repository = repository,
        liveSources = liveSources,
        solanaClient = solanaClient,
    )
    val driverJob = pipeline.start(appScope)
    return IngestStartResult(pipeline, driverJob)
}
