package com.r3.protocol.indexer.ingest.core.support

import com.r3.protocol.indexer.ingest.core.Stream
import software.sava.core.accounts.PublicKey

// Tests only need two distinct stream identities; the wrapped address is arbitrary.
val FIRST_STREAM: Stream
    get() = Stream(PublicKey.fromBase58Encoded("11111111111111111111111111111111"))
val SECOND_STREAM: Stream
    get() = Stream(PublicKey.fromBase58Encoded("11111111111111111111111111111112"))
