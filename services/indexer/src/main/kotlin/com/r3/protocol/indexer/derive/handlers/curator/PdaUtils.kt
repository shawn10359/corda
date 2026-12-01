package com.r3.protocol.indexer.derive.handlers.curator

import software.sava.core.accounts.PublicKey
import software.sava.core.encoding.ByteUtil

object PdaUtils {
    fun deriveProposalPda(
        seedPrefix: String,
        vault: PublicKey,
        investor: PublicKey,
        proposalId: Long,
        programId: PublicKey,
    ): PublicKey {
        val idSeed = ByteArray(Long.SIZE_BYTES)
        ByteUtil.putInt64LE(idSeed, 0, proposalId)
        return PublicKey.findProgramAddress(
            listOf(
                seedPrefix.toByteArray(),
                vault.toByteArray(),
                investor.toByteArray(),
                idSeed,
            ),
            programId,
        ).publicKey()
    }
}
