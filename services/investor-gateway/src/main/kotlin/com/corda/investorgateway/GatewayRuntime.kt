package com.corda.investorgateway

import io.github.oshai.kotlinlogging.KotlinLogging
import io.ktor.client.HttpClient
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray

private val logger = KotlinLogging.logger {}
private val hypernativeJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

internal data class AddressScreeningResult(
    val address: String,
    val recommendation: String?,
    val severity: String?,
    val allowed: Boolean,
    val rawHypernativeRequestBody: String? = null,
    val rawHypernativeStatusCode: Int? = null,
    val rawHypernativeResponseBody: String? = null,
)

internal interface AddressScreener {
    suspend fun screenAddress(address: String): AddressScreeningResult
}

internal class HypernativeAddressScreener(
    private val httpClient: HttpClient,
    private val settings: HypernativeSettings,
) : AddressScreener {
    override suspend fun screenAddress(address: String): AddressScreeningResult {
        val requestPayload = HypernativeReputationRequest(
            addresses = listOf(address),
            screenerPolicyId = settings.screenerPolicyId,
        )
        val requestPayloadJson = hypernativeJson.encodeToString(requestPayload)
        val response = try {
            httpClient.post("${settings.baseUrl.toString().trimEnd('/')}/screener/reputation") {
                header(HttpHeaders.ContentType, "application/json")
                header("x-client-id", settings.clientId)
                header("x-client-secret", settings.clientSecret.reveal())
                setBody(requestPayload)
            }
        } catch (error: Exception) {
            throw ScreeningClientException("hypernative request failed", error)
        }

        val rawResponseBody = response.bodyAsText()
        if (response.status.value !in 200..299) {
            throw ScreeningClientException(
                "hypernative request failed with status=${response.status.value} body=$rawResponseBody",
            )
        }

        val reputations = try {
            decodeHypernativeReputations(rawResponseBody)
        } catch (error: Exception) {
            throw ScreeningClientException("hypernative response decoding failed", error)
        }

        val match = reputations.firstOrNull {
            it.address.equals(
                address,
                ignoreCase = true
            )
        } ?: reputations.firstOrNull()
        if (match == null) {
            throw ScreeningClientException("hypernative returned an empty address reputation result")
        }

        val recommendation = match.recommendation?.trim()
        val allowed = recommendation.equals("Approve", ignoreCase = true)
        return AddressScreeningResult(
            address = match.address,
            recommendation = recommendation,
            severity = match.severity?.trim(),
            allowed = allowed,
            rawHypernativeRequestBody = requestPayloadJson,
            rawHypernativeStatusCode = response.status.value,
            rawHypernativeResponseBody = rawResponseBody,
        )
    }
}

internal class ScreeningClientException(
    message: String,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

internal fun logBlockedRequest(address: String, recommendation: String?, severity: String?) {
    logger.info {
        "blocked investor request due to hypernative result. address=$address recommendation=$recommendation " +
            "severity=$severity"
    }
}

private fun io.ktor.http.Headers.toSingleValueMap(): Map<String, String> {
    return entries().associate { (name, values) -> name to values.joinToString(",") }
}

internal fun decodeHypernativeReputations(rawResponseBody: String): List<HypernativeAddressReputation> {
    val parsed = hypernativeJson.parseToJsonElement(rawResponseBody)
    return when (parsed) {
        is JsonArray -> hypernativeJson.decodeFromString(parsed.toString())

        is JsonObject -> {
            val dataElement = parsed["data"]
                ?: throw IllegalStateException("hypernative response object missing `data` field")
            val dataArray = dataElement.jsonArray
            val envelope = hypernativeJson.decodeFromString<HypernativeReputationEnvelope>(parsed.toString())
            if (envelope.success == false) {
                throw IllegalStateException(
                    "hypernative returned success=false error=${envelope.error?.toString() ?: "null"}",
                )
            }
            hypernativeJson.decodeFromString(dataArray.toString())
        }

        else -> throw IllegalStateException("hypernative response must be an array or object envelope")
    }
}
