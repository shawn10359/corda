package com.r3.protocol.indexer.derive.utils

import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset

/**
 * Converts a Unix timestamp into UTC [OffsetDateTime].
 */
fun epochSecondsToUtc(timestampSeconds: Long): OffsetDateTime =
    OffsetDateTime.ofInstant(Instant.ofEpochSecond(timestampSeconds), ZoneOffset.UTC)
