package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.VaultEvent

/**
 * Parsed transaction context produced by the derive parser.
 * It keeps the original raw row plus parser outputs that handlers consume.
 *
 * @property row original persisted raw transaction metadata and payload.
 * @property selectedInstructionIndex selected top-level instruction index when log scoping could isolate one frame.
 * @property events typed [VaultEvent] instances decoded from transaction in source order.
 */
data class Transaction(
    val row: RawTransactionRow,
    val selectedInstructionIndex: Int?,
    val events: List<VaultEvent>,
)
