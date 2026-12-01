package com.corda.investorgateway

import com.r3.corda.lib.solana.core.FileSigner
import com.r3.corda.lib.solana.core.SolanaUtils
import net.javacrumbs.jsonunit.assertj.assertThatJson
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.within
import org.awaitility.Awaitility.await
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.EnumSource
import software.sava.core.accounts.PublicKey
import java.io.IOException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpRequest.BodyPublishers
import java.net.http.HttpResponse
import java.net.http.HttpResponse.BodyHandlers
import java.nio.file.Path
import java.time.Duration
import java.time.Duration.ofSeconds
import java.time.Instant
import java.time.temporal.ChronoUnit.MINUTES
import java.util.Base64
import java.util.UUID
import kotlin.io.path.absolutePathString
import kotlin.random.Random

@EnabledIfEnvironmentVariable(named = "HYPERNATIVE_CLIENT_ID", matches = ".+")
@EnabledIfEnvironmentVariable(named = "HYPERNATIVE_CLIENT_SECRET", matches = ".+")
class HypernativeIntegrationTest {
    companion object {
        // For local testing use the value in .ci/Jenkinsfile
        private val TEST_POLICY_ID: UUID = UUID.fromString(System.getenv("HYPERNATIVE_SCREENER_POLICY_ID"))
        private val KNOWN_BAD_ADDRESS = PublicKey.fromBase58Encoded("AffzFDKZbyMiU11zmVBoAqD25ugpr7xoWWyRyGigBEaU")
        private const val ATTESTATION_AMOUNT = 1_000_000_000_000uL
    }

    private val httpClient = HttpClient.newHttpClient()
    private val programId = SolanaUtils.randomSigner().publicKey()
    private val vaultId = "9"

    // Mirror the vault PDA the gateway derives from vaultId + the configured
    // vaultProgramId, so the expected attestation message matches byte-for-byte.
    private val vaultPda = deriveVaultPda(programId, vaultId.toULong())

    private lateinit var attestationSigner: FileSigner
    private var gatewayProcess: Process? = null

    @BeforeEach
    fun setup(@TempDir tempDir: Path) {
        attestationSigner = FileSigner.random(tempDir)
    }

    @AfterEach
    fun shutdown() {
        gatewayProcess?.destroy()
        gatewayProcess?.close()
        httpClient.close()
    }

    @ParameterizedTest
    @EnumSource
    fun `approved attestation`(action: AttestationAction) {
        val attestationExpiry = Duration.ofMinutes(30)
        val expectedExpiryTime = Instant.now() + attestationExpiry

        startGatewayForValidPolicy(attestationExpiry)

        val investor = SolanaUtils.randomSigner().publicKey()
        val requestId = Random.nextLong()
        val response = attestationRequest(action, investor, requestId).assertOk()

        assertThatJson(response)
            .isObject
            .containsEntry("status", "ok")
            .containsEntry("action", action.name.lowercase())
            .containsEntry("address", investor.toBase58())
        assertThatJson(response).node("recommendation").isString
        assertThatJson(response).node("severity").isString
        assertThatJson(response).node("message").isString
        assertThatJson(response)
            .node("attestation")
            .isObject
            .containsEntry("signer", attestationSigner.publicKey().toBase58())
            .satisfies({
                val signedMessage = Base64.getDecoder().decode(it.getValue("message") as String)
                val signature = Base64.getDecoder().decode(it.getValue("signature") as String)
                check(attestationSigner.publicKey().verifySignature(signedMessage, signature)) {
                    "Attestation message does not verify against public key"
                }

                // The signed bytes must be exactly the ComplianceAttestationMessage the gateway
                // claims: rebuild it from the request inputs plus the returned expiresAt/nonce and
                // assert byte equality. This also proves the expiresAt and nonce reported in the
                // response are the ones actually embedded in (and signed over) the message.
                val expiresAt = (it.getValue("expiresAt") as Number).toLong()
                val nonce = Base64.getDecoder().decode(it.getValue("nonce") as String)
                val expectedMessage = ComplianceAttestationMessage(
                    programId = programId,
                    vault = vaultPda,
                    investor = investor,
                    action = com.corda.investorgateway.AttestationAction.valueOf(action.name),
                    amount = ATTESTATION_AMOUNT,
                    requestId = requestId.toULong(),
                    witness = AttestationWitness(expiresAt = expiresAt, nonce = nonce),
                ).write()
                assertThat(signedMessage).isEqualTo(expectedMessage)
            })
        assertThatJson(response)
            .node("attestation.expiresAt")
            .isNumber
            .satisfies({
                val expiresAt = Instant.ofEpochSecond(it.longValueExact())
                assertThat(expiresAt).isCloseTo(expectedExpiryTime, within(1, MINUTES))
            })
        assertThatJson(response)
            .node("attestation.nonce").isString.satisfies(Base64.getDecoder()::decode)
    }

    @ParameterizedTest
    @EnumSource
    fun `denied attestation`(action: AttestationAction) {
        startGatewayForValidPolicy()
        val response = attestationRequest(action, KNOWN_BAD_ADDRESS, Random.nextLong()).assertStatusCode(403)
        assertThatJson(response)
            .isObject
            .containsEntry("status", "blocked")
            .containsEntry("action", action.name.lowercase())
            .containsEntry("address", KNOWN_BAD_ADDRESS.toBase58())
            .doesNotContainKey("attestation")
        assertThatJson(response).node("recommendation").isString
        assertThatJson(response).node("severity").isString
        assertThatJson(response).node("message").isString
    }

    @Test
    fun `screening reports allowed and blocked addresses`() {
        startGatewayForValidPolicy()

        val cleanAddress = SolanaUtils.randomSigner().publicKey()
        val allowed = screeningRequest(cleanAddress).assertOk()
        assertThatJson(allowed)
            .isObject
            .containsEntry("status", "ok")
            .containsEntry("address", cleanAddress.toBase58())
            .containsEntry("allowed", true)
        assertThatJson(allowed).node("recommendation").isString
        assertThatJson(allowed).node("message").isString

        // A blocked address is still a 200 but with allowed = false
        val blocked = screeningRequest(KNOWN_BAD_ADDRESS).assertOk()
        assertThatJson(blocked)
            .isObject
            .containsEntry("status", "ok")
            .containsEntry("address", KNOWN_BAD_ADDRESS.toBase58())
            .containsEntry("allowed", false)
    }

    @Test
    fun `rejects invalid policy ID`() {
        val invalidPolicyId = UUID.randomUUID()
        startGateway(invalidPolicyId, inheritIO = false)
        assertThat(gatewayProcess!!.waitFor(ofSeconds(30)))
            .withFailMessage("Gateway should have terminated")
            .isTrue
        val output = gatewayProcess!!.errorReader().readText()
        assertThat(output).contains("$invalidPolicyId is not a valid policy ID")
    }

    @Suppress("unused")
    enum class AttestationAction {
        INVESTMENT,
        REDEMPTION,
    }

    private fun startGatewayForValidPolicy(attestationExpiry: Duration = ofSeconds(30)) {
        startGateway(TEST_POLICY_ID, attestationExpiry)
        await()
            .atMost(ofSeconds(60))
            .ignoreExceptionsInstanceOf(IOException::class.java)
            .untilAsserted(::validHealthResponse)
    }

    private fun attestationRequest(
        action: AttestationAction,
        investor: PublicKey,
        requestId: Long,
    ): HttpResponse<String> {
        return httpClient.send(
            HttpRequest.newBuilder(URI("http://localhost:8280/api/attestation/${action.name.lowercase()}"))
                .header("Content-Type", "application/json")
                .POST(
                    BodyPublishers.ofString(
                        """
                            {
                                "vaultId": "$vaultId",
                                "investor": "$investor",
                                "amountAtomic": "$ATTESTATION_AMOUNT",
                                "requestId": "${java.lang.Long.toUnsignedString(requestId)}"
                            }
                        """.trimIndent()
                    )
                )
                .build(),
            BodyHandlers.ofString()
        )
    }

    private fun screeningRequest(address: PublicKey): HttpResponse<String> {
        return httpClient.send(
            HttpRequest.newBuilder(URI("http://localhost:8280/api/screening"))
                .header("Content-Type", "application/json")
                .POST(BodyPublishers.ofString("""{ "address": "$address" }"""))
                .build(),
            BodyHandlers.ofString()
        )
    }

    private fun startGateway(
        screenerPolicyId: UUID,
        attestationExpiry: Duration = ofSeconds(30),
        inheritIO: Boolean = true,
    ) {
        val processBuilder = ProcessBuilder()
            // The gateway config for the client secret is also the same HYPERNATIVE_CLIENT_SECRET env variable, so we
            // don't need to do anything as it will be inherited by the forked process.
            .command(
                "${System.getProperty("java.home")}/bin/java",
                "-Dgateway.hypernative.clientId=${System.getenv("HYPERNATIVE_CLIENT_ID")}",
                "-Dgateway.hypernative.screenerPolicyId=$screenerPolicyId",
                "-Dgateway.attestation.signerKeypairFile=${attestationSigner.file.absolutePathString()}",
                "-Dgateway.attestation.expiresInSeconds=${attestationExpiry.toSeconds()}",
                "-Dgateway.attestation.vaultProgramId=$programId",
                "-jar",
                System.getProperty("test.gateway.jar")
            )
        if (inheritIO) {
            processBuilder.inheritIO()
        }
        gatewayProcess = processBuilder.start()
    }

    private fun validHealthResponse() {
        val response = httpClient.send(
            HttpRequest.newBuilder(URI("http://localhost:8280/healthz")).build(),
            BodyHandlers.ofString()
        )
        assertThatJson(response.assertOk())
            .isObject
            .containsEntry("status", "ok")
            .containsEntry("attestationKey", attestationSigner.publicKey().toBase58())
    }

    private fun HttpResponse<String>.assertStatusCode(expectedCode: Int): String {
        assertThat(statusCode())
            .withFailMessage { "Response: $this ${body()}" }
            .isEqualTo(expectedCode)
        return body()
    }

    private fun HttpResponse<String>.assertOk(): String = assertStatusCode(200)
}
