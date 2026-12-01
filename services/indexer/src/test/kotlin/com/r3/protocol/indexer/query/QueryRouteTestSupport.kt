package com.r3.protocol.indexer.query

import com.r3.corda.lib.solana.core.SolanaClient
import com.zaxxer.hikari.HikariDataSource
import io.ktor.http.ContentType
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.install
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.routing.routing
import io.ktor.server.testing.ApplicationTestBuilder
import io.mockk.mockk
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import software.sava.core.accounts.PublicKey

internal fun ApplicationTestBuilder.installQueryApi(dataSource: HikariDataSource, json: Json) {
    application {
        install(ContentNegotiation) {
            json(json)
        }
        routing {
            val dummyVaultProgramId = PublicKey.NONE
            apiRoutes(QueryRepository(dataSource), mockk(), dummyVaultProgramId)
        }
    }
}

internal fun ApplicationTestBuilder.installQueryApi(solanaClient: SolanaClient, vaultProgramId: PublicKey, json: Json) {
    application {
        install(ContentNegotiation) {
            json(json)
        }
        routing {
            apiRoutes(mockk(), solanaClient, vaultProgramId)
        }
    }
}

internal fun assertJsonResponseContentType(responseContentType: ContentType?) {
    assertNotNull(responseContentType)
    assertTrue(ContentType.Application.Json.match(responseContentType!!))
}

internal fun JsonObject.array(name: String): JsonArray = this[name] as JsonArray
internal fun kotlinx.serialization.json.JsonElement.obj(): JsonObject = this as JsonObject
internal fun JsonObject.int(name: String): Int = (this[name] as JsonPrimitive).content.toInt()
internal fun JsonObject.long(name: String): Long = (this[name] as JsonPrimitive).content.toLong()
internal fun JsonObject.bool(name: String): Boolean = (this[name] as JsonPrimitive).content.toBoolean()
internal fun JsonObject.string(name: String): String = (this[name] as JsonPrimitive).content
