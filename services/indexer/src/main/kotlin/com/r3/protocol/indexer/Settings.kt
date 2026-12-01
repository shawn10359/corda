@file:UseSerializers(
    PathSerializer::class,
    PublicKeySerializer::class,
    CommitmentSerializer::class,
)

package com.r3.protocol.indexer

import com.r3.protocol.shared.PathSerializer
import com.r3.protocol.shared.PublicKeySerializer
import com.r3.protocol.shared.Secret
import com.r3.protocol.shared.loadSection
import com.r3.protocol.shared.renderForLog
import com.typesafe.config.Config
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import software.sava.core.accounts.PublicKey

@Serializable
data class IndexerSettings(
    // Secrets, not plain endpoints since they can contain vendor api keys.
    val rpcUrl: Secret,
    val websocketUrl: Secret,
    val vaultProgramId: PublicKey,
    val ingest: IngestIndexerSettings,
    val derive: DeriveIndexerSettings,
    val database: DatabaseSettings,
    val query: QueryIndexerSettings,
    val mode: RuntimeMode,
)

@Serializable
data class DatabaseSettings(
    val jdbcUrl: String,
    val user: String,
    val password: Secret,
    val maximumPoolSize: Int,
)

@Serializable
data class IngestIndexerSettings(
    val slotPollIntervalMs: Long,
    val slotCompletionLagMs: Long,
    val backfillBatchSizeSlots: Long = 0,
)

@Serializable
data class DeriveIndexerSettings(
    val derivePollIntervalMs: Long,
)

@Serializable
data class QueryIndexerSettings(
    val queryServerPort: Int,
)

@Serializable
enum class RuntimeMode {
    INGEST,
    QUERY,
    ALL,
    ;

    fun isIngestEnabled() = this == INGEST || this == ALL
    fun isQueryEnabled() = this == QUERY || this == ALL
}

fun loadSettings(config: Config): IndexerSettings = config.loadSection("indexer")

// rpcUrl and websocketUrl are as secret as the database password since they can contain vendor api keys
fun renderConfigForLog(config: Config): String =
    config.renderForLog("indexer", listOf("database.password", "rpcUrl", "websocketUrl"))
