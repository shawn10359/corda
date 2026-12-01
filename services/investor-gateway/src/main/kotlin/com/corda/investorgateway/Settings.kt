@file:UseSerializers(
    UriSerializer::class,
    PathSerializer::class,
    PublicKeySerializer::class,
)

package com.corda.investorgateway

import com.r3.protocol.shared.PathSerializer
import com.r3.protocol.shared.PublicKeySerializer
import com.r3.protocol.shared.Secret
import com.r3.protocol.shared.UriSerializer
import com.r3.protocol.shared.loadSection
import com.r3.protocol.shared.renderForLog
import com.typesafe.config.Config
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import software.sava.core.accounts.PublicKey
import java.net.URI
import java.nio.file.Path

@Serializable
internal data class GatewaySettings(
    val hypernative: HypernativeSettings,
    val attestation: AttestationSettings,
)

@Serializable
internal data class HypernativeSettings(
    val baseUrl: URI,
    val clientId: String,
    val clientSecret: Secret,
    val screenerPolicyId: String,
)

@Serializable
internal data class AttestationSettings(
    val signerKeypairFile: Path,
    val expiresInSeconds: Long,
    // The vault program the gateway signs compliance attestations for.
    val vaultProgramId: PublicKey,
) {
    init {
        require(expiresInSeconds >= MIN_ATTESTATION_TTL_SECS) {
            "Attestation expiry must be at least $MIN_ATTESTATION_TTL_SECS second"
        }
    }

    companion object {
        private const val MIN_ATTESTATION_TTL_SECS = 1L
    }
}

internal fun loadSettings(config: Config): GatewaySettings = config.loadSection("gateway")

fun renderConfigForLog(config: Config): String {
    return config.renderForLog("gateway", listOf("hypernative.clientSecret"))
}
