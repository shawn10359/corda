package com.corda.investorgateway

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import java.util.Base64

class ComplianceAttestationMessageTest {
    @Test
    fun `serialises to the exact bytes vault-core produces`() {
        // Inputs mirror the vault-core binary (packages/vault-core/src/bin/
        // compliance_attestation_message.rs). The build runs that binary — the source of
        // truth for the wire format — and passes its output in via a system property, so a
        // change to the Rust struct's borsh layout fails this test until the Kotlin
        // serializer is re-synced. No fixture is checked in.
        val message = ComplianceAttestationMessage(
            programId = PublicKey.createPubKey(ByteArray(32) { 1 }),
            vault = PublicKey.createPubKey(ByteArray(32) { 2 }),
            investor = PublicKey.createPubKey(ByteArray(32) { 3 }),
            action = AttestationAction.REDEMPTION,
            amount = 1_000_000_000_000uL,
            requestId = 42uL,
            witness = AttestationWitness(
                expiresAt = 1_700_000_000L,
                nonce = ByteArray(32) { 7 },
            ),
        )

        val expected = Base64.getDecoder().decode(
            checkNotNull(System.getProperty("test.attestation.message.b64")) {
                "test.attestation.message.b64 not set; run via Gradle so vault-core emits the vector"
            }
        )

        assertThat(message.l()).isEqualTo(ComplianceAttestationMessage.LENGTH).isEqualTo(expected.size)
        assertThat(message.write()).isEqualTo(expected)
    }
}
