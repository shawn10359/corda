package com.r3.protocol.indexer

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import software.sava.rpc.json.http.request.Commitment

object CommitmentSerializer : KSerializer<Commitment> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("software.sava.rpc.json.http.request.Commitment", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: Commitment) = encoder.encodeString(value.value)
    override fun deserialize(decoder: Decoder): Commitment = Commitment.valueOf(decoder.decodeString().uppercase())
}
