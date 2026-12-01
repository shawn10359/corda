package com.r3.protocol.shared

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import software.sava.core.accounts.PublicKey
import java.net.URI
import java.nio.file.Path
import kotlin.io.path.Path

/**
 * Wraps a sensitive string so accidental logging (or `toString` on any container holding it)
 * yields `"***"` instead of the value.
 */
@JvmInline
@Serializable(with = SecretSerializer::class)
value class Secret(private val value: String) {
    fun reveal(): String = value
    override fun toString(): String = "***"
}

object SecretSerializer : KSerializer<Secret> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("com.r3.protocol.common.Secret", PrimitiveKind.STRING)

    // serialize always writes `"***"` so a rendered settings dump can't leak the plaintext.
    override fun serialize(encoder: Encoder, value: Secret) = encoder.encodeString("***")
    override fun deserialize(decoder: Decoder): Secret = Secret(decoder.decodeString())
}

object UriSerializer : KSerializer<URI> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.net.URI", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: URI) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder): URI = URI(decoder.decodeString())
}

object PathSerializer : KSerializer<Path> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("java.nio.file.Path", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: Path) = encoder.encodeString(value.toString())
    override fun deserialize(decoder: Decoder): Path = Path(decoder.decodeString()).toAbsolutePath().normalize()
}

object PublicKeySerializer : KSerializer<PublicKey> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("software.sava.core.accounts.PublicKey", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: PublicKey) = encoder.encodeString(value.toBase58())
    override fun deserialize(decoder: Decoder): PublicKey = PublicKey.fromBase58Encoded(decoder.decodeString())
}
