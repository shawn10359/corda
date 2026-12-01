package com.r3.protocol.indexer.ingest.core

import kotlin.math.ceil

/**
 * Default grace period a slot must trail the RPC-reported tip by before it's treated as
 * safe/durable to complete. Kept at or above WebsocketSource's own
 * FETCH_ATTEMPTS * FETCH_RETRY_DELAY_MS confirmation-catchup budget (5 * 200ms = 1s worst case),
 * so backfill/recovery never treats a slot as safe before the live path's own retries would.
 */
const val DEFAULT_SLOT_COMPLETION_LAG_MS: Long = 1_000L

/**
 * Slot duration assumed when a live measurement isn't available (e.g. at startup, or if the
 * performance-samples RPC call fails).
 */
const val FALLBACK_SLOT_DURATION_MS: Double = 200.0

/**
 * Converts a time-based lag into a slot count using [slotDurationMs], rounding up so the lag never
 * undershoots the requested grace period.
 */
fun slotsForLagMs(lagMs: Long, slotDurationMs: Double): Long = ceil(lagMs / slotDurationMs).toLong()
