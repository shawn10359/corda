package com.r3.protocol.indexer.query

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.shared.Shared
import com.r3.protocol.shared.respondInternalError
import com.zaxxer.hikari.HikariDataSource
import io.github.oshai.kotlinlogging.KotlinLogging
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.install
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.netty.Netty
import io.ktor.server.netty.NettyApplicationEngine
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.plugins.statuspages.StatusPages
import io.ktor.server.request.path
import io.ktor.server.response.respond
import io.ktor.server.routing.get
import io.ktor.server.routing.routing
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import software.sava.core.accounts.PublicKey
import java.util.concurrent.TimeUnit

private val logger = KotlinLogging.logger {}

/**
 * REST query server module for the indexer.
 * Runs a Ktor server on a configurable port alongside the ingest/derive runtimes.
 */
fun startQueryServer(
    port: Int = 8080,
    dbDataSource: HikariDataSource,
    solanaClient: SolanaClient,
    vaultProgramId: PublicKey,
): EmbeddedServer<NettyApplicationEngine, NettyApplicationEngine.Configuration> {
    logger.info { "starting query server on port $port" }

    val server = embeddedServer(Netty, port = port) {
        installPlugins()
        val queryRepository = QueryRepository(dbDataSource)
        routing {
            get("/healthz") {
                call.respond(HealthzResponse(status = "ok", service = "indexer", version = Shared.buildVersion()))
            }
            apiRoutes(queryRepository, solanaClient, vaultProgramId)
        }
    }

    server.start(wait = false)

    // Add shutdown hook to the server
    Runtime.getRuntime().addShutdownHook(
        Thread {
            logger.info { "stopping query server" }
            server.stop(shutdownGracePeriod = 1000, shutdownTimeout = 5000, timeUnit = TimeUnit.MILLISECONDS)
        }
    )

    return server
}

@Serializable
private data class HealthzResponse(
    val status: String,
    val service: String,
    val version: String,
)

/**
 * Install default Ktor plugins for the query server.
 */
private fun Application.installPlugins() {
    // Backstop under the per-route `catch`: Ktor's default handler renders the stack trace into the body when
    // development mode is on.
    install(StatusPages) {
        exception<Throwable> { call, cause ->
            val route = "${call.request.local.method.value} ${call.request.path()}"
            call.respondInternalError(logger, route, cause)
        }
    }
    install(ContentNegotiation) {
        json(
            Json {
                prettyPrint = false
                ignoreUnknownKeys = true
                encodeDefaults = true
            }
        )
    }
}
