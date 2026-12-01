package com.corda.investorgateway

import com.r3.protocol.shared.Secret
import com.typesafe.config.ConfigFactory
import org.assertj.core.api.Assertions.assertThat
import software.sava.core.accounts.PublicKey
import java.net.URI
import java.nio.file.Path
import kotlin.test.Test

class SettingsTest {
    @Test
    fun `loadSettings maps typed fields applies defaults when not specified and also overrides them`() {
        val config = ConfigFactory.parseString(
            """
            include classpath("application")
            gateway {
              hypernative {
                clientId = "client-1"
                clientSecret = "shh"
                screenerPolicyId = "policy-1"
              }
              attestation {
                signerKeypairFile = "/tmp/signer.json"
                expiresInSeconds = 100
                vaultProgramId = "11111111111111111111111111111111"
              }
            }
            """.trimIndent(),
        ).resolve()

        val settings = loadSettings(config)

        assertThat(settings.hypernative.baseUrl).isEqualTo(URI("https://api.hypernative.xyz"))
        assertThat(settings.hypernative.clientId).isEqualTo("client-1")
        assertThat(settings.hypernative.clientSecret).isEqualTo(Secret("shh"))
        assertThat(settings.hypernative.screenerPolicyId).isEqualTo("policy-1")
        assertThat(settings.attestation.signerKeypairFile).isEqualTo(Path.of("/tmp/signer.json"))
        assertThat(settings.attestation.expiresInSeconds).isEqualTo(100L)
        assertThat(settings.attestation.vaultProgramId)
            .isEqualTo(PublicKey.fromBase58Encoded("11111111111111111111111111111111"))
    }

    @Test
    fun `renderConfigForLog redacts secrets`() {
        val config = ConfigFactory.parseString(
            """
            include classpath("application")
            gateway {
              hypernative {
                clientId = "client"
                screenerPolicyId = "policy"
                clientSecret = "shh"
              }
              attestation { signerKeypairFile = "/tmp/signer.json" }
            }
            """.trimIndent(),
        ).resolve()

        assertThat(renderConfigForLog(config))
            .contains("***")
            .doesNotContain("shh")
    }
}
