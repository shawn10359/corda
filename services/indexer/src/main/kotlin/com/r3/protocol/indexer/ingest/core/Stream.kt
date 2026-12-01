package com.r3.protocol.indexer.ingest.core

import software.sava.core.accounts.PublicKey

@JvmInline
value class Stream(val subscribedAddress: PublicKey)
