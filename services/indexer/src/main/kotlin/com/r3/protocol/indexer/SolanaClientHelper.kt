package com.r3.protocol.indexer

import com.r3.corda.lib.solana.core.SolanaClient
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.JsonRpcException
import systems.comodal.jsoniter.JsonIterator
import tools.jackson.databind.DeserializationFeature
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.node.ObjectNode
import java.net.http.HttpRequest
import java.net.http.HttpRequest.BodyPublishers
import java.net.http.HttpResponse.BodyHandlers

private val jsonMapper = JsonMapper
    .builder()
    .disable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES)
    .build()

/**
 * Mirror of [software.sava.rpc.json.http.client.SolanaRpcClient.getTransaction] but doesn't parse the meta and
 * leaves it as raw JSON.
 */
fun SolanaClient.getTransactionRaw(signature: String): RawConfirmedTransaction? {
    val requestBody = """
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "getTransaction",
                "params": [
                    "$signature",
                    {
                        "commitment": "${commitment.name.lowercase()}",
                        "maxSupportedTransactionVersion": 1,
                        "encoding": "base64"
                    }
                ]
            }
    """.trimIndent()
    val response = rpc.httpClient().send(
        HttpRequest.newBuilder(rpcUrl)
            .header("Content-Type", "application/json")
            .POST(BodyPublishers.ofString(requestBody))
            .build(),
        BodyHandlers.ofString(),
    )
    val json = jsonMapper.readTree(response.body())
    val result = json.field("result")
    if (result == null) {
        if (json.has("error")) {
            val ji = JsonIterator.parse(response.body()).skipUntil("error")
            throw JsonRpcException.parseException(ji, response.headers().firstValueAsLong("retry-after"))
        }
        return null
    }
    return RawConfirmedTransaction(
        result.required("slot").longValue(),
        result.required("transaction").required(0).binaryValue(),
        result.field("meta")?.asObject(),
        result.field("version")?.let {
            if (it.stringValueOpt().orElse(null) == "legacy") null else it.intValue()
        },
        result.field("blockTime")?.longValue()
    )
}

/**
 * Recent measured slot duration in milliseconds, from the network's own performance sample, so
 * callers sizing a time-based setting in slots track the network's actual slot cadence instead of a
 * hardcoded per-slot constant that goes stale when that cadence changes (e.g. Agave 4.2 roughly
 * halving it). Null if the node hasn't reported a sample yet (e.g. a just-started localnet).
 */
fun SolanaClient.measuredSlotDurationMs(): Double? {
    val sample = call(SolanaRpcClient::getRecentPerformanceSamples, 1).firstOrNull() ?: return null
    return sample.numSlots().takeIf { it > 0 }?.let { sample.samplePeriodSecs() * 1_000.0 / it }
}

private fun JsonNode.field(name: String): JsonNode? {
    val child = this[name]
    return if (child == null || child.isNull) null else child
}

/**
 * Mirror of [software.sava.rpc.json.http.response.Tx] with more accurate types and the meta is left as raw JSON.
 * See [here](https://solana.com/docs/rpc/json-structures#confirmed-transaction-responses) for schema.
 */
class RawConfirmedTransaction(
    val slot: Long,
    val transaction: ByteArray,
    val meta: ObjectNode?,
    val version: Int?,
    val blockTime: Long?,
)
