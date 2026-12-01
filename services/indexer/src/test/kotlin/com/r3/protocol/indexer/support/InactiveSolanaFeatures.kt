package com.r3.protocol.indexer.support

import com.r3.corda.lib.solana.testing.SolanaTestValidator
import software.sava.core.accounts.PublicKey
import java.nio.file.Path
import kotlin.io.path.readLines

/**
 * The feature gates the target cluster has not activated, as recorded by
 * `scripts/inactive-solana-features.sh` into the file named by the `test.inactive.solana.features`
 * system property.
 *
 * A test validator activates every gate its own build knows, which leaves it ahead of every
 * cluster, behaving in ways none of them do and rejecting what they still permit. Leaving these
 * gates off in genesis is what lines it up with the cluster the programs run on.
 */
internal object InactiveSolanaFeatures {
    /** Deactivates on [builder] every gate the cluster has yet to activate. */
    fun deactivateOn(builder: SolanaTestValidator.Builder) {
        ids.forEach(builder::deactivateFeature)
    }

    // Read once per JVM rather than per test class. The generating script lists what it found, so
    // there is nothing to repeat here.
    private val ids: List<PublicKey> by lazy {
        Path.of(System.getProperty("test.inactive.solana.features"))
            .readLines()
            .filterNot { it.startsWith("#") || it.isBlank() }
            .map { PublicKey.fromBase58Encoded(it.substringBefore(" ")) }
    }
}
