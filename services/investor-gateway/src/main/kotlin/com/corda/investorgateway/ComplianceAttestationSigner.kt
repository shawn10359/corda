package com.corda.investorgateway

import com.r3.corda.lib.solana.core.FileSigner
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.Signer
import software.sava.core.borsh.Borsh
import java.security.SecureRandom
import java.time.Clock

private val vaultSeedPrefix = "vault".toByteArray(Charsets.US_ASCII)
private const val NONCE_LENGTH = 32

// Borsh encodes an enum as a single-byte variant index in declaration order, so
// these bytes mirror vault-core's `AttestationAction` (Investment = 0, Redemption = 1).
internal enum class AttestationAction(val actionByte: Byte) {
    INVESTMENT(0),
    REDEMPTION(1),
}

internal data class ComplianceAttestationSignInput(
    val action: AttestationAction,
    val vaultId: ULong,
    val investor: String,
    val amount: ULong,
    val requestId: ULong,
)

internal class SignedComplianceAttestation(
    val expiresAt: Long,
    val nonce: ByteArray,
    val message: ByteArray,
    val signature: ByteArray,
    val signerPublicKey: PublicKey,
)

internal interface ComplianceAttestationSigner {
    val publicKey: PublicKey
    fun sign(input: ComplianceAttestationSignInput): SignedComplianceAttestation
}

internal class Ed25519ComplianceAttestationSigner(
    private val signer: Signer,
    private val expiresInSeconds: Long,
    private val programId: PublicKey,
    private val clock: Clock = Clock.systemUTC(),
    private val secureRandom: SecureRandom = SecureRandom(),
) : ComplianceAttestationSigner {
    override val publicKey: PublicKey
        get() = signer.publicKey()

    override fun sign(input: ComplianceAttestationSignInput): SignedComplianceAttestation {
        val nowUnix = clock.instant().epochSecond
        val expiresAt = nowUnix + expiresInSeconds
        val nonce = ByteArray(NONCE_LENGTH).also { secureRandom.nextBytes(it) }
        val message = ComplianceAttestationMessage(
            programId = programId,
            vault = deriveVaultPda(programId, input.vaultId),
            investor = PublicKey.fromBase58Encoded(input.investor),
            action = input.action,
            amount = input.amount,
            requestId = input.requestId,
            witness = AttestationWitness(expiresAt = expiresAt, nonce = nonce),
        ).write()
        return SignedComplianceAttestation(
            expiresAt = expiresAt,
            nonce = nonce,
            message = message,
            signature = signer.sign(message),
            signerPublicKey = signer.publicKey(),
        )
    }
}

internal fun createAttestationSigner(settings: AttestationSettings): ComplianceAttestationSigner {
    val signer = try {
        FileSigner.read(settings.signerKeypairFile)
    } catch (e: Exception) {
        throw IllegalArgumentException(
            "Unable to read attestation signer keypair file: ${settings.signerKeypairFile}",
            e
        )
    }
    return Ed25519ComplianceAttestationSigner(signer, settings.expiresInSeconds, settings.vaultProgramId)
}

/**
 * The message a compliance authority signs to authorise a per-investor vault action. The on-wire
 * payload is the Borsh serialization of the fields in declaration order, mirroring vault-core's
 * `ComplianceAttestationMessage` byte-for-byte (see `packages/vault-core/src/attestation.rs`). The
 * leading [DOMAIN] separator makes "this is a Corda compliance attestation" identifiable up front.
 */
internal class ComplianceAttestationMessage(
    val programId: PublicKey,
    val vault: PublicKey,
    val investor: PublicKey,
    val action: AttestationAction,
    val amount: ULong,
    val requestId: ULong,
    val witness: AttestationWitness,
) : Borsh {
    override fun l(): Int = LENGTH

    override fun write(data: ByteArray, offset: Int): Int {
        var i = offset
        DOMAIN.copyInto(data, i)
        i += DOMAIN.size
        i += programId.write(data, i)
        i += vault.write(data, i)
        i += investor.write(data, i)
        data[i++] = action.actionByte
        i += writeU64Le(amount, data, i)
        i += writeU64Le(requestId, data, i)
        i += witness.write(data, i)
        return i - offset
    }

    companion object {
        // Fixed-size Borsh byte array, no length prefix; 31 ASCII bytes.
        val DOMAIN: ByteArray = "CORDA_COMPLIANCE_ATTESTATION_V1".toByteArray(Charsets.US_ASCII)
        const val LENGTH = 31 + PublicKey.PUBLIC_KEY_LENGTH * 3 + 1 + 8 + 8 + AttestationWitness.LENGTH
    }
}

/**
 * The subset of [ComplianceAttestationMessage] fields that the on-chain verifier can't reconstruct
 * from its own context, so the caller hands them over as instruction args. Mirrors vault-core's
 * `AttestationWitness`.
 */
internal class AttestationWitness(
    val expiresAt: Long,
    val nonce: ByteArray,
) : Borsh {
    init {
        require(nonce.size == NONCE_LENGTH) { "nonce must be $NONCE_LENGTH bytes" }
    }

    override fun l(): Int = LENGTH

    override fun write(data: ByteArray, offset: Int): Int {
        var i = offset
        i += writeI64Le(expiresAt, data, i)
        nonce.copyInto(data, i)
        i += nonce.size
        return i - offset
    }

    companion object {
        const val LENGTH = 8 + NONCE_LENGTH
    }
}

/**
 * Derive the vault PDA from `vaultId`, mirroring the on-chain seeds
 * `[b"vault", vault_id_le_u64]` (`Vault::SEED_PREFIX`). The gateway
 * derives it so clients only pass the numeric `vaultId`.
 */
internal fun deriveVaultPda(programId: PublicKey, vaultId: ULong): PublicKey {
    return PublicKey.findProgramAddress(
        listOf(vaultSeedPrefix, u64ToLeBytes(vaultId)),
        programId,
    ).publicKey()
}

internal fun parseSolanaUnsignedU64(value: String): ULong {
    val trimmed = value.trim()
    require(trimmed.isNotEmpty()) { "value is required" }
    return trimmed.toULong()
}

private fun writeU64Le(value: ULong, data: ByteArray, offset: Int): Int {
    var cursor = value
    repeat(8) { index ->
        data[offset + index] = (cursor and 0xffu).toByte()
        cursor = cursor shr 8
    }
    return 8
}

private fun u64ToLeBytes(value: ULong): ByteArray = ByteArray(8).also { writeU64Le(value, it, 0) }

private fun writeI64Le(value: Long, data: ByteArray, offset: Int): Int {
    var cursor = value
    repeat(8) { index ->
        data[offset + index] = (cursor and 0xffL).toByte()
        cursor = cursor shr 8
    }
    return 8
}
