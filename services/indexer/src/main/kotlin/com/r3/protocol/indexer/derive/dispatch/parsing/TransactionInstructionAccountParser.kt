package com.r3.protocol.indexer.derive.dispatch.parsing

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import software.sava.core.accounts.PublicKey
import software.sava.core.tx.Instruction
import software.sava.core.tx.TransactionSkeleton

/**
 * Extracts the pubkeys for a top-level instruction from persisted raw transaction bytes.
 * Loaded address-table accounts are recovered from the persisted metadata JSON.
 */
object TransactionInstructionAccountParser {
    private val json = Json { ignoreUnknownKeys = true }

    fun extractInstructionAccounts(txData: ByteArray, metadataJson: String, instructionIndex: Int): List<String> {
        val root = runCatching { json.decodeFromString<ParsedMetaRoot>(metadataJson) }.getOrNull() ?: return emptyList()
        val skeleton = runCatching { TransactionSkeleton.deserializeSkeleton(txData) }.getOrNull() ?: return emptyList()
        val writableLoaded = root.loadedAddresses?.writable.orEmpty().mapNotNull(::toPubkey)
        val readonlyLoaded = root.loadedAddresses?.readonly.orEmpty().mapNotNull(::toPubkey)
        val instructions = runCatching {
            skeleton.parseInstructions(
                skeleton.parseAccounts(writableLoaded, readonlyLoaded)
            )
        }.getOrNull()
            ?: return emptyList()
        return instructions.getOrNull(instructionIndex)
            ?.accounts()
            ?.map { it.publicKey().toBase58() }
            .orEmpty()
    }

    /** Parses all top-level instructions, in execution order, or returns an empty list if they cannot be parsed. */
    fun extractInstructions(txData: ByteArray, metadataJson: String): List<Instruction> {
        val root = runCatching { json.decodeFromString<ParsedMetaRoot>(metadataJson) }.getOrNull() ?: return emptyList()
        val skeleton = runCatching { TransactionSkeleton.deserializeSkeleton(txData) }.getOrNull() ?: return emptyList()
        val writableLoaded = root.loadedAddresses?.writable.orEmpty().mapNotNull(::toPubkey)
        val readonlyLoaded = root.loadedAddresses?.readonly.orEmpty().mapNotNull(::toPubkey)
        return runCatching {
            skeleton.parseInstructions(skeleton.parseAccounts(writableLoaded, readonlyLoaded)).toList()
        }.getOrNull()
            .orEmpty()
    }

    private fun toPubkey(value: String): PublicKey? = runCatching { PublicKey.fromBase58Encoded(value) }.getOrNull()
}

@Serializable
private data class ParsedMetaRoot(
    val loadedAddresses: ParsedLoadedAddresses? = null,
)

@Serializable
private data class ParsedLoadedAddresses(
    val writable: List<String> = emptyList(),
    val readonly: List<String> = emptyList(),
)
