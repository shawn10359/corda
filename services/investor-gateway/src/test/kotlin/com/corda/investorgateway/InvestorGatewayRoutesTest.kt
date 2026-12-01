package com.corda.investorgateway

import com.r3.corda.lib.solana.core.FileSigner
import com.r3.corda.lib.solana.core.SolanaUtils
import com.r3.protocol.shared.Secret
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.io.TempDir
import software.sava.core.accounts.PublicKey
import java.net.URI
import java.nio.file.Path
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull

class InvestorGatewayRoutesTest {
    @TempDir
    private lateinit var tempDir: Path

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `screening api returns screening result for wallet address`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "0xabc",
                recommendation = "Approve",
                severity = "Low",
                allowed = true,
                rawHypernativeRequestBody = """{"addresses":["0xabc"],"screenerPolicyId":"policy-123"}""",
                rawHypernativeStatusCode = 200,
                rawHypernativeResponseBody = """[{"address":"0xabc","recommendation":"Approve","severity":"Low"}]""",
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/screening") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody("""{"address":"0xabc"}""")
        }

        assertEquals(HttpStatusCode.OK, response.status)
        val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
        assertEquals("ok", payload["status"]?.jsonPrimitive?.content)
        assertEquals("0xabc", payload["address"]?.jsonPrimitive?.content)
        assertEquals("Approve", payload["recommendation"]?.jsonPrimitive?.content)
        assertEquals("true", payload["allowed"]?.jsonPrimitive?.content)
        assertEquals("0xabc", screener.lastAddress)
    }

    @Test
    fun `screening api reports a denied address as not allowed`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "0xbad",
                recommendation = "Deny",
                severity = "High",
                allowed = false,
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/screening") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody("""{"address":"0xbad"}""")
        }

        assertEquals(HttpStatusCode.OK, response.status)
        val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
        assertEquals("false", payload["allowed"]?.jsonPrimitive?.content)
        assertEquals("Deny", payload["recommendation"]?.jsonPrimitive?.content)
        assertEquals("0xbad", screener.lastAddress)
    }

    @Test
    fun `screening api rejects missing address`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "unused",
                recommendation = "Approve",
                severity = "Low",
                allowed = true,
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/screening") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody("""{}""")
        }

        assertEquals(HttpStatusCode.BadRequest, response.status)
        val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
        assertEquals("error", payload["status"]?.jsonPrimitive?.content)
        assertEquals("address is missing", payload["message"]?.jsonPrimitive?.content)
        assertEquals(null, screener.lastAddress)
    }

    // TODO
    @Suppress("LongMethod")
    @Test
    fun `attestation investment request returns signed payload when screening is approved`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "11111111111111111111111111111111",
                recommendation = "Approve",
                severity = "Low",
                allowed = true,
            ),
        )
        val signer = FakeAttestationSigner(
            response = SignedComplianceAttestation(
                expiresAt = 1_700_000_123L,
                nonce = ByteArray(32) { index -> index.toByte() },
                message = byteArrayOf(1, 2, 3, 4),
                signature = byteArrayOf(5, 6, 7, 8),
                signerPublicKey = SolanaUtils.randomSigner().publicKey(),
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                attestationSignerOverride = signer,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/attestation/investment") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody(
                """
                {
                  "vaultId":"9",
                  "investor":"11111111111111111111111111111111",
                  "amountAtomic":"125000000",
                  "requestId":"9"
                }
                """.trimIndent(),
            )
        }

        assertEquals(HttpStatusCode.OK, response.status)
        val payload = json.parseToJsonElement(response.bodyAsText()).jsonObject
        assertEquals("ok", payload["status"]?.jsonPrimitive?.content)
        assertEquals("investment", payload["action"]?.jsonPrimitive?.content)
        assertEquals("11111111111111111111111111111111", payload["address"]?.jsonPrimitive?.content)
        val attestation = payload["attestation"]?.jsonObject
        assertEquals("1700000123", attestation?.get("expiresAt")?.jsonPrimitive?.content)
        assertNotNull(signer.lastInput)
        assertEquals(AttestationAction.INVESTMENT, signer.lastInput?.action)
        assertEquals("9", signer.lastInput?.vaultId?.toString())
        assertEquals("125000000", signer.lastInput?.amount?.toString())
        assertEquals("9", signer.lastInput?.requestId?.toString())

        val signedMessage = attestation?.get("message")?.jsonPrimitive?.content
        val signature = attestation?.get("signature")?.jsonPrimitive?.content
        assertEquals(byteArrayOf(1, 2, 3, 4).toList(), Base64.getDecoder().decode(signedMessage).toList())
        assertEquals(byteArrayOf(5, 6, 7, 8).toList(), Base64.getDecoder().decode(signature).toList())
    }

    @Test
    fun `attestation request is blocked when screening denies`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "11111111111111111111111111111111",
                recommendation = "Deny",
                severity = "High",
                allowed = false,
            ),
        )
        val signer = FakeAttestationSigner(
            response = SignedComplianceAttestation(
                expiresAt = 1L,
                nonce = ByteArray(32) { 1 },
                message = byteArrayOf(1),
                signature = byteArrayOf(2),
                signerPublicKey = SolanaUtils.randomSigner().publicKey(),
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                attestationSignerOverride = signer,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/attestation/redemption") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody(
                """
                {
                  "vaultId":"9",
                  "investor":"11111111111111111111111111111111",
                  "amountAtomic":"5000000",
                  "requestId":"42"
                }
                """.trimIndent(),
            )
        }

        assertEquals(HttpStatusCode.Forbidden, response.status)
        assertEquals(null, signer.lastInput)
    }

    @Test
    fun `attestation request returns bad request for missing fields`() = testApplication {
        val screener = FakeScreener(
            AddressScreeningResult(
                address = "11111111111111111111111111111111",
                recommendation = "Approve",
                severity = "Low",
                allowed = true,
            ),
        )
        val signer = FakeAttestationSigner(
            response = SignedComplianceAttestation(
                expiresAt = 1L,
                nonce = ByteArray(32) { 1 },
                message = byteArrayOf(1),
                signature = byteArrayOf(2),
                signerPublicKey = SolanaUtils.randomSigner().publicKey(),
            ),
        )

        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = screener,
                attestationSignerOverride = signer,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/attestation/investment") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody("""{"investor":"11111111111111111111111111111111"}""")
        }

        assertEquals(HttpStatusCode.BadRequest, response.status)
        assertEquals(null, signer.lastInput)
    }

    @Test
    fun `an unhandled failure answers a generic body, not the cause`() = testApplication {
        application {
            moduleInternal(
                settingsOverride = testSettings(),
                screenerOverride = ThrowingScreener,
                policyIdCheckerOverride = FakePolicyIdChecker,
            )
        }

        val response = client.post("/api/screening") {
            header(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            setBody("""{"address":"0xabc"}""")
        }

        assertEquals(HttpStatusCode.InternalServerError, response.status)
        val body = response.bodyAsText()
        val payload = json.parseToJsonElement(body).jsonObject
        assertEquals("internal_error", payload["error"]?.jsonPrimitive?.content)
        assertNotNull(payload["errorId"]?.jsonPrimitive?.content)
        assertFalse(body.contains("hypernative"), "the cause must not reach the caller")
    }

    private fun testSettings(): GatewaySettings {
        return GatewaySettings(
            hypernative = HypernativeSettings(
                baseUrl = URI("https://api.hypernative.xyz"),
                clientId = "id",
                clientSecret = Secret("secret"),
                screenerPolicyId = "policy-123",
            ),
            attestation = AttestationSettings(
                signerKeypairFile = FileSigner.random(tempDir).file,
                expiresInSeconds = 300,
                vaultProgramId = PublicKey.fromBase58Encoded("11111111111111111111111111111111"),
            ),
        )
    }

    private object FakePolicyIdChecker : PolicyIdChecker {
        override suspend fun check(policyId: String) = Unit
    }
}

/** Throws what the handler does not catch, so the StatusPages backstop is what answers. */
private object ThrowingScreener : AddressScreener {
    override suspend fun screenAddress(address: String): AddressScreeningResult =
        error("hypernative internals: token=super-secret")
}

private class FakeScreener(
    private val result: AddressScreeningResult,
) : AddressScreener {
    var lastAddress: String? = null

    override suspend fun screenAddress(address: String): AddressScreeningResult {
        lastAddress = address
        return result.copy(address = address)
    }
}

private class FakeAttestationSigner(
    private val response: SignedComplianceAttestation,
) : ComplianceAttestationSigner {
    override val publicKey: PublicKey
        get() = PublicKey.NONE

    var lastInput: ComplianceAttestationSignInput? = null

    override fun sign(input: ComplianceAttestationSignInput): SignedComplianceAttestation {
        lastInput = input
        return response
    }
}
