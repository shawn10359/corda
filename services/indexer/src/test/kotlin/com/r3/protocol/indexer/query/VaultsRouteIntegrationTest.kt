package com.r3.protocol.indexer.query

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.idl.vault.Vault
import com.r3.protocol.indexer.support.VaultExtension
import com.r3.protocol.indexer.support.VaultFixture
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import java.lang.Long.toUnsignedString
import java.util.Base64

@ExtendWith(VaultExtension::class)
class VaultsRouteIntegrationTest(
    private val solanaClient: SolanaClient,
    vaultFixture: VaultFixture,
) {
    private val json = Json {
        encodeDefaults = true
    }
    private val testVault = vaultFixture.initializeNewVault(
        entryFeeBps = 250,
        exitFeeBps = 300,
        priceToleranceBps = 1_000,
    )

    @Test
    fun test() {
        testApplication {
            installQueryApi(solanaClient, Vault.DEFAULT_PROGRAM_ID, json)

            val response = client.get("/api/vaults")

            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())
            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonArray
            assertEquals(1, payload.size)
            val row = payload.first() as JsonObject
            // asserting most crucial or problematic to convert fields only
            assertEquals(testVault.vtokenMint.toBase58(), row.string("vtokenMint"))
            assertEquals(testVault.vtokenAta.toBase58(), row.string("vtokenVault"))
            assertEquals(testVault.vaultPda.toBase58(), row.string("address"))
            assertEquals(toUnsignedString(testVault.vaultId), (row["vaultId"] as JsonPrimitive).content)

            // u8: the PDA bump is the one field that exceeds the signed-byte range on-chain, so it
            // proves unsigned rendering end-to-end. The pause flags are clear because the fixture
            // opens the vault.
            assertEquals(Vault().vaultPda(testVault.vaultId).nonce(), row.int("bump"))
            assertEquals(0, row.int("depositsPaused"))
            assertEquals(0, row.int("redemptionsPaused"))
            assertEquals(0, row.int("emergencyStop"))

            // u16: the values passed to initializeNewVault above.
            assertEquals(250, row.int("entryFeeBps"))
            assertEquals(300, row.int("exitFeeBps"))
            assertEquals(1_000, row.int("priceToleranceBps"))

            assertThat(Base64.getDecoder().decode(row.string("_reservedFlags"))).isEqualTo(ByteArray(16))
        }
    }
}
