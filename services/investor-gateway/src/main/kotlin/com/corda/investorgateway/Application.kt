package com.corda.investorgateway

import com.r3.protocol.shared.Shared
import com.r3.protocol.shared.respondInternalError
import com.typesafe.config.ConfigFactory
import io.github.oshai.kotlinlogging.KotlinLogging
import io.ktor.client.HttpClient
import io.ktor.client.engine.cio.CIO
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationStopped
import io.ktor.server.application.install
import io.ktor.server.netty.EngineMain
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.plugins.statuspages.StatusPages
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import software.sava.core.accounts.PublicKey
import java.util.Base64
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation as ClientContentNegotiation

fun main(args: Array<String>) {
    logger.info { "investor-gateway starting, version=${Shared.buildVersion()}" }
    EngineMain.main(args)
}

private val logger = KotlinLogging.logger {}
private val gatewayJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

fun Application.module() {
    moduleInternal()
}

internal fun Application.moduleInternal(
    settingsOverride: GatewaySettings? = null,
    screenerOverride: AddressScreener? = null,
    attestationSignerOverride: ComplianceAttestationSigner? = null,
    policyIdCheckerOverride: PolicyIdChecker? = null,
) {
    val settings = settingsOverride ?: loadSettingsWithLogging()
    val httpClient = createHttpClient()

    runBlocking {
        val checker = policyIdCheckerOverride ?: RealPolicyIdChecker(httpClient, settings.hypernative)
        checker.check(settings.hypernative.screenerPolicyId)
    }

    val screener = screenerOverride ?: HypernativeAddressScreener(httpClient, settings.hypernative)
    val attestationSigner = attestationSignerOverride ?: createAttestationSigner(settings.attestation)

    monitor.subscribe(ApplicationStopped) {
        httpClient.close()
    }

    // Backstop under the per-route catches: Ktor's default handler renders the stack trace in development mode.
    install(StatusPages) {
        exception<Throwable> { call, cause ->
            val route = "${call.request.local.method.value} ${call.request.path()}"
            call.respondInternalError(logger, route, cause)
        }
    }
    install(ContentNegotiation) {
        json(gatewayJson)
    }

    routing {
        get("/healthz") {
            call.respond(toHealthzResponse(attestationSigner.publicKey))
        }

        post("/api/screening") {
            call.handleScreeningRequest(screener = screener)
        }

        post("/api/attestation/investment") {
            call.handleAttestationRequest(
                action = AttestationAction.INVESTMENT,
                screener = screener,
                attestationSigner = attestationSigner,
            )
        }
        post("/api/attestation/redemption") {
            call.handleAttestationRequest(
                action = AttestationAction.REDEMPTION,
                screener = screener,
                attestationSigner = attestationSigner,
            )
        }
    }
}

internal interface PolicyIdChecker {
    suspend fun check(policyId: String)
}

private class RealPolicyIdChecker(
    private val httpClient: HttpClient,
    private val settings: HypernativeSettings,
) : PolicyIdChecker {
    override suspend fun check(policyId: String) {
        val urlString = "${settings.baseUrl.toString().trimEnd('/')}/screener/policies/${settings.screenerPolicyId}"
        val response = httpClient.get(urlString) {
            header("x-client-id", settings.clientId)
            header("x-client-secret", settings.clientSecret.reveal())
        }
        val success = gatewayJson.parseToJsonElement(response.bodyAsText())
            .jsonObject["success"]
            ?.jsonPrimitive
            ?.booleanOrNull
        require(success == true) {
            "${settings.screenerPolicyId} is not a valid policy ID: ${response.bodyAsText()}"
        }
    }
}

// TODO
@Suppress("LongMethod", "ReturnCount")
private suspend fun ApplicationCall.handleAttestationRequest(
    action: AttestationAction,
    screener: AddressScreener,
    attestationSigner: ComplianceAttestationSigner,
) {
    val rawBody = receiveText()

    val parsedRequest = try {
        gatewayJson.decodeFromString<AttestationRequest>(rawBody)
    } catch (_: Exception) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "invalid attestation request payload",
            ),
        )
        return
    }

    val investor = parsedRequest.investor.nullIfBlank()
    if (investor == null) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "attestation request is missing investor address",
            ),
        )
        return
    }

    val vaultId = parsedRequest.vaultId.nullIfBlank()
    val amountAtomic = parsedRequest.amountAtomic.nullIfBlank()
    val requestId = parsedRequest.requestId.nullIfBlank()
    if (vaultId == null || amountAtomic == null || requestId == null) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "missing attestation fields: vaultId, investor, amountAtomic, requestId",
            ),
        )
        return
    }

    val parsedVaultId = try {
        parseSolanaUnsignedU64(vaultId)
    } catch (_: Exception) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "invalid vaultId",
            ),
        )
        return
    }

    val amount = try {
        parseSolanaUnsignedU64(amountAtomic)
    } catch (_: Exception) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "invalid amountAtomic",
            ),
        )
        return
    }
    val parsedRequestId = try {
        parseSolanaUnsignedU64(requestId)
    } catch (_: Exception) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "invalid requestId",
            ),
        )
        return
    }

    val screening = try {
        screener.screenAddress(investor)
    } catch (error: ScreeningClientException) {
        logger.error(error) { "hypernative screening failed for attestation request" }
        respond(
            HttpStatusCode.BadGateway,
            ErrorResponse(
                status = "error",
                message = "screening service unavailable",
            ),
        )
        return
    }

    if (!screening.allowed) {
        logBlockedRequest(investor, screening.recommendation, screening.severity)
        respond(
            HttpStatusCode.Forbidden,
            BlockedResponse(
                status = "blocked",
                action = action.name.lowercase(),
                address = investor,
                recommendation = screening.recommendation,
                severity = screening.severity,
                message = "investor address did not pass Hypernative screening",
            ),
        )
        return
    }

    val signedAttestation = try {
        attestationSigner.sign(
            ComplianceAttestationSignInput(
                action = action,
                vaultId = parsedVaultId,
                investor = investor,
                amount = amount,
                requestId = parsedRequestId,
            ),
        )
    } catch (_: IllegalArgumentException) {
        respond(
            HttpStatusCode.BadRequest,
            ErrorResponse(
                status = "error",
                message = "invalid attestation request",
            ),
        )
        return
    } catch (error: Exception) {
        logger.error(error) { "attestation signing failed" }
        respond(
            HttpStatusCode.InternalServerError,
            ErrorResponse(
                status = "error",
                message = "attestation signing failed",
            ),
        )
        return
    }

    val base64 = Base64.getEncoder()
    respond(
        HttpStatusCode.OK,
        AttestationResponse(
            status = "ok",
            action = action.name.lowercase(),
            address = investor,
            recommendation = screening.recommendation,
            severity = screening.severity,
            message = "attestation signed",
            attestation = AttestationPayload(
                message = base64.encodeToString(signedAttestation.message),
                signature = base64.encodeToString(signedAttestation.signature),
                signer = signedAttestation.signerPublicKey.toBase58(),
                expiresAt = signedAttestation.expiresAt,
                nonce = base64.encodeToString(signedAttestation.nonce),
            ),
        ),
    )
}

// TODO
@Suppress("LongMethod")
private suspend fun ApplicationCall.handleScreeningRequest(screener: AddressScreener) {
    val rawBody = receiveText()
    val address = try {
        gatewayJson.parseToJsonElement(rawBody)
            .jsonObject["address"]
            ?.jsonPrimitive
            ?.contentOrNull
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }

    if (address == null) {
        respond(
            HttpStatusCode.BadRequest,
            ScreeningErrorResponse(
                status = "error",
                message = "address is missing",
            ),
        )
        return
    }

    val screening = try {
        screener.screenAddress(address)
    } catch (error: ScreeningClientException) {
        logger.error(error) { "hypernative screening failed for screening request" }
        respond(
            HttpStatusCode.BadGateway,
            ScreeningErrorResponse(
                status = "error",
                message = "screening service unavailable",
            ),
        )
        return
    }

    respond(
        HttpStatusCode.OK,
        ScreeningResponse(
            status = "ok",
            address = screening.address,
            recommendation = screening.recommendation,
            severity = screening.severity,
            allowed = screening.allowed,
            message = if (screening.allowed) {
                "investor address passed screening"
            } else {
                "investor address did not pass screening"
            },
        ),
    )
}

private fun createHttpClient(): HttpClient {
    return HttpClient(CIO) {
        install(ClientContentNegotiation) {
            json(gatewayJson)
        }
    }
}

private fun loadSettingsWithLogging(): GatewaySettings {
    val rawConfig = ConfigFactory.load()
    logger.info { "Config:\n${renderConfigForLog(rawConfig)}" }
    return loadSettings(rawConfig)
}

private fun toHealthzResponse(attestationKey: PublicKey): HealthzResponse {
    return HealthzResponse(
        status = "ok",
        service = "investor-gateway",
        version = Shared.buildVersion(),
        attestationKey = attestationKey.toBase58(),
    )
}

private fun String?.nullIfBlank(): String? {
    return this?.trim()?.takeIf { it.isNotEmpty() }
}

@Serializable
internal data class HealthzResponse(
    val status: String,
    val service: String,
    val version: String,
    val attestationKey: String,
)

@Serializable
internal data class ErrorResponse(
    val status: String,
    val message: String,
)

@Serializable
internal data class BlockedResponse(
    val status: String,
    val action: String,
    val address: String,
    val recommendation: String?,
    val severity: String?,
    val message: String,
)

@Serializable
internal data class ScreeningResponse(
    val status: String,
    val address: String,
    val recommendation: String?,
    val severity: String?,
    val allowed: Boolean,
    val message: String,
)

@Serializable
internal data class ScreeningErrorResponse(
    val status: String,
    val message: String,
)

@Serializable
internal data class AttestationRequest(
    val vaultId: String? = null,
    val investor: String? = null,
    val amountAtomic: String? = null,
    val requestId: String? = null,
)

@Serializable
internal data class AttestationResponse(
    val status: String,
    val action: String,
    val address: String,
    val recommendation: String?,
    val severity: String?,
    val message: String,
    val attestation: AttestationPayload,
)

@Serializable
internal data class AttestationPayload(
    val message: String,
    val signature: String,
    val signer: String,
    val expiresAt: Long,
    val nonce: String,
)
