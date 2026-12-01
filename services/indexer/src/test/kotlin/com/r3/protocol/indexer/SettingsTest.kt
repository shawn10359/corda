package com.r3.protocol.indexer

import com.typesafe.config.ConfigFactory
import org.assertj.core.api.Assertions.assertThat
import kotlin.test.Test

class SettingsTest {
    // A data class prints every field from its generated toString, so anything logging the settings
    // object would carry the endpoints with it. Secret is what stops that, and unlike the render
    // redaction below it needs no list to be kept in step with the fields.
    @Test
    fun `settings toString redacts the endpoints`() {
        val settings = loadSettings(config())

        assertThat(settings.toString())
            .doesNotContain("deadbeef")
            .doesNotContain("shh")
        assertThat(settings.rpcUrl.reveal()).isEqualTo("https://devnet.helius-rpc.com/?api-key=deadbeef")
    }

    // The rendered config goes to the startup log, so nothing that reaches it may carry a
    // credential. Both endpoints come from the helius-credentials Secret with the provider api
    // key in their query string, which makes them as secret as the database password.
    @Test
    fun `renderConfigForLog redacts secrets`() {
        assertThat(renderConfigForLog(config()))
            .contains("***")
            .doesNotContain("deadbeef")
            .doesNotContain("shh")
    }

    private fun config() = ConfigFactory.parseString(
        """
        include classpath("application")
        indexer {
          rpcUrl = "https://devnet.helius-rpc.com/?api-key=deadbeef"
          websocketUrl = "wss://devnet.helius-rpc.com/?api-key=deadbeef"
          vaultProgramId = "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa"
          database {
            jdbcUrl = "jdbc:postgresql://db:5432/corda_indexer"
            user = "indexeradmin"
            password = "shh"
          }
        }
        """.trimIndent(),
    ).resolve()
}
