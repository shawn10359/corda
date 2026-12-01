package com.r3.protocol.indexer

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.derive.CompositeDeriveWorker
import com.r3.protocol.indexer.derive.startDerivationPipeline
import com.r3.protocol.indexer.idl.vault.accounts.Vault
import com.r3.protocol.indexer.ingest.IngestStartResult
import com.r3.protocol.indexer.ingest.startIngestionPipeline
import com.r3.protocol.indexer.query.startQueryServer
import com.r3.protocol.shared.Shared
import com.typesafe.config.ConfigFactory
import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.github.oshai.kotlinlogging.KotlinLogging
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.netty.NettyApplicationEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.flywaydb.core.Flyway
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.request.Commitment
import software.sava.rpc.json.http.response.AccountInfo
import java.net.URI
import java.util.concurrent.TimeUnit
import javax.sql.DataSource
import kotlin.system.exitProcess

private val logger = KotlinLogging.logger {}

private const val DRIVER_STOP_TIMEOUT_MS = 10_000L

fun main() {
    try {
        runBlocking { runIndexer() }
    } catch (e: Exception) {
        // Threads started before the failure (database pool, Solana client) keep the JVM alive, so
        // without an explicit exit the container stays up doing nothing and is never restarted.
        logger.error(e) { "indexer failed, exiting" }
        exitProcess(1)
    }
}

private suspend fun runIndexer() {
    logger.info { "indexer starting, version=${Shared.buildVersion()}" }

    val rawConfig = ConfigFactory.load()
    logger.info { "Config:\n${renderConfigForLog(rawConfig)}" }
    val settings = loadSettings(rawConfig)

    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val dataSource = createDataSource(settings.database)
    migrateSchema(dataSource)

    val solanaClient = createSolanaClient(settings)
    val vtokenMints = loadVtokenMints(solanaClient, settings)
    val vtokenPriceOracles = loadVtokenPriceOracles(solanaClient, settings)

    val ingestRuntime = if (settings.mode.isIngestEnabled()) {
        startIngestionPipeline(
            settings.vaultProgramId,
            settings.ingest,
            dataSource,
            solanaClient,
            vtokenMints.map { it.vtokenMint },
            vtokenPriceOracles.map { it.priceFeed }.distinct(),
            appScope
        )
    } else {
        null
    }

    val deriveProcessor = if (settings.mode.isIngestEnabled()) {
        startDerivationPipeline(dataSource, settings.vaultProgramId, vtokenMints, vtokenPriceOracles)
    } else {
        null
    }

    val queryServer = if (settings.mode.isQueryEnabled()) {
        startQueryServer(settings.query.queryServerPort, dataSource, solanaClient, settings.vaultProgramId)
    } else {
        null
    }

    registerShutdownHook(appScope, dataSource, deriveProcessor, queryServer, ingestRuntime)

    if (ingestRuntime != null) {
        // join() returns whether the driver completed normally or died, so observe the cause and
        // exit non-zero on failure. Without this the JVM lingers alive on non-daemon threads (query
        // server, pool, websocket) while ingestion is dead, and Kubernetes never restarts it.
        ingestRuntime.driverJob.invokeOnCompletion { cause ->
            if (cause != null && cause !is CancellationException) {
                logger.error(cause) { "ingestion driver failed, exiting" }
                exitProcess(1)
            }
        }
        ingestRuntime.driverJob.join()
    } else {
        // Keep the process alive for query only runtime.
        awaitCancellation()
    }
}

private fun createSolanaClient(settings: IndexerSettings): SolanaClient {
    val solanaClient = SolanaClient(
        URI(settings.rpcUrl.reveal()),
        URI(settings.websocketUrl.reveal()),
        // Confirmed gives us better event latency than finalized, and there have been no rollbacks of confirmed blocks.
        // If this is changed to FINALIZED after deployment then make sure there is code that ensures the last processed
        // (confirmed) slot has reached finalized status.
        Commitment.CONFIRMED
    )
    solanaClient.start()
    return solanaClient
}

private fun loadVtokenMints(solanaClient: SolanaClient, settings: IndexerSettings): List<VaultVtoken> {
    val vaultAccounts = solanaClient.call(
        SolanaRpcClient::getProgramAccounts,
        settings.vaultProgramId,
        listOf(Vault.DISCRIMINATOR_FILTER),
        Vault.FACTORY
    )

    // TODO Ingestion doesn't currently support new vaults being created whilst the indexer is running.
    // The vault address is kept, not just the mint: derived data that is per vault (deposits,
    // redemptions, netting) cannot be attributed from the mint alone.
    val vaults = vaultAccounts.map { VaultVtoken(it.pubKey(), it.data.vtokenMint()) }
    logger.info { "vTokens: ${vaults.map { it.vtokenMint }}" }
    return vaults
}

/**
 * Resolves each vault's vToken oracle wiring. A vault with no
 * oracle wired, or whose price feed account doesn't exist, has nothing to index and is skipped.
 */
private fun loadVtokenPriceOracles(solanaClient: SolanaClient, settings: IndexerSettings): List<VtokenPriceOracle> {
    val vaultAccounts = solanaClient.call(
        SolanaRpcClient::getProgramAccounts,
        settings.vaultProgramId,
        listOf(Vault.DISCRIMINATOR_FILTER),
        Vault.FACTORY
    )

    val oracles = vaultAccounts.mapNotNull { account ->
        val vault = account.data
        val priceFeed = vault.vtokenPriceFeed()
        if (priceFeed == PublicKey.NONE) return@mapNotNull null
        val priceFeedAccount: AccountInfo<ByteArray>? = solanaClient.call(SolanaRpcClient::getAccountInfo, priceFeed)
        if (priceFeedAccount?.data == null) {
            logger.warn {
                "vToken price feed $priceFeed of vault ${account.pubKey()} not found, not indexing its prices"
            }
            return@mapNotNull null
        }
        VtokenPriceOracle(
            vtokenMint = vault.vtokenMint(),
            oracleProgramId = priceFeedAccount.owner(),
            wrapperConfig = vault.vtokenOracleWrapperConfig(),
            priceFeed = priceFeed,
        ).also { oracle ->
            logger.info {
                "vault ${account.pubKey()} prices vToken ${oracle.vtokenMint} from price feed ${oracle.priceFeed} " +
                    "(wrapper config ${oracle.wrapperConfig}, oracle program ${oracle.oracleProgramId})"
            }
        }
    }
    return oracles
}

private fun registerShutdownHook(
    appScope: CoroutineScope,
    dataSource: HikariDataSource,
    deriveProcessor: CompositeDeriveWorker?,
    queryServer: EmbeddedServer<NettyApplicationEngine, NettyApplicationEngine.Configuration>?,
    ingestRuntime: IngestStartResult?,
) {
    Runtime.getRuntime().addShutdownHook(
        Thread {
            runBlocking {
                logger.info { "indexer runtime shutdown requested" }
                runCatching { deriveProcessor?.stop() }
                    .onFailure { error -> logger.warn(error) { "failed to stop derive processor" } }
                runCatching {
                    queryServer?.stop(
                        shutdownGracePeriod = 1000,
                        shutdownTimeout = 5000,
                        timeUnit = TimeUnit.MILLISECONDS,
                    )
                }.onFailure { error -> logger.warn(error) { "failed to stop query server" } }
                // Stop the drivers before closing the (HTTP) clients they use.
                runCatching { withTimeoutOrNull(DRIVER_STOP_TIMEOUT_MS) { ingestRuntime?.driverJob?.cancelAndJoin() } }
                    .onFailure { error -> logger.warn(error) { "failed to stop ingest driver job" } }
                runCatching { ingestRuntime?.pipeline?.close() }
                    .onFailure { error -> logger.warn(error) { "failed to close ingest pipeline" } }
                appScope.cancel()
                runCatching { dataSource.close() }
                    .onFailure { error -> logger.warn(error) { "failed to close dataSource" } }
            }
        }
    )
}

private fun createDataSource(settings: DatabaseSettings): HikariDataSource {
    val hikariConfig = HikariConfig().apply {
        jdbcUrl = settings.jdbcUrl
        username = settings.user
        password = settings.password.reveal()
        maximumPoolSize = settings.maximumPoolSize
        driverClassName = "org.postgresql.Driver"
        poolName = "indexer-hikari"
    }
    return HikariDataSource(hikariConfig)
}

/**
 * Applies the indexer's Flyway migrations to [dataSource]. Single source of truth for migration
 * policy: called from production startup and from the integration test fixture so tests exercise
 * the same schema setup as production.
 */
fun migrateSchema(dataSource: DataSource) {
    Flyway.configure()
        .dataSource(dataSource)
        .locations("classpath:db/migration")
        .validateMigrationNaming(true)
        .load()
        .migrate()
}
