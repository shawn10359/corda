package com.r3.protocol.indexer.query

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
/**
 * Serializes a [Long] as an unsigned decimal string.
 *
 * `proposal_id` is a Solana `u64` derived from a SHA-256 hash, so it spans
 * the full 64-bit range. Two things break if it crosses the JSON boundary as
 * a number:
 *   1. values above 2^53 lose precision when parsed by JS `JSON.parse`, and
 *   2. values above 2^63 are stored here as a negative `Long`, which kotlinx
 *      would emit as a negative decimal — the opposite sign from the chain
 *      reader's unsigned interpretation.
 */
object UnsignedLongAsStringSerializer : KSerializer<Long> {
    override val descriptor =
        PrimitiveSerialDescriptor("UnsignedLongAsString", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: Long) {
        // fully qualified name to distinguish from Kotlin Long
        encoder.encodeString(java.lang.Long.toUnsignedString(value))
    }

    override fun deserialize(decoder: Decoder): Long {
        // fully qualified name to distinguish from Kotlin Long
        return java.lang.Long.parseUnsignedLong(decoder.decodeString())
    }
}
