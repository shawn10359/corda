package com.r3.protocol.indexer.derive.dispatch.parsing

import tools.jackson.databind.json.JsonMapper

/**
 * Utilities for parsing Solana transaction metadata JSON.
 */
object TransactionLogParser {
    private val objectMapper = JsonMapper.builder().build()

    /**
     * Extracts the `meta.logMessages` string list from a raw transaction metadata JSON blob.
     * Returns an empty list if the field is absent or the JSON is malformed.
     */
    fun extractLogMessages(metadataJson: String): List<String> {
        val root = runCatching { objectMapper.readTree(metadataJson) }.getOrNull() ?: return emptyList()
        val logMessages = root.path("logMessages")
        if (!logMessages.isArray) return emptyList()
        return logMessages.mapNotNull { node -> node.takeIf { it.isString }?.asString() }
    }
}
