package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import org.jooq.DSLContext
import kotlin.reflect.KClass

/**
 * Transaction-level derive handler that executes [handleInstruction] at most once per transaction.
 *
 * [handle] scans the transaction's event list and calls [handleInstruction] only when at least one event (log)
 * matches a type declared in [eventsOfInterest]; if no match is found the transaction is skipped entirely.
 * Because the callback fires once for the whole transaction, [handleInstruction] is responsible for
 * iterating (processing) over all relevant events internally.
 *
 * Use this when expensive context extraction (e.g. instruction-account parsing) should happen once per
 * transaction regardless of how many matching events are present.
 *
 * @see EventDeriveHandler for a handler that instead dispatches a separate subroutine per matching event.
 */
abstract class InstructionDeriveHandler : DeriveHandler {
    protected open val eventsOfInterest: Set<KClass<out VaultEvent>> = emptySet()

    final override fun handle(transaction: Transaction, tx: DSLContext) {
        val hasInterestedEvent = transaction.events.any { it::class in eventsOfInterest }
        if (hasInterestedEvent) {
            handleInstruction(transaction, tx)
        }
    }

    protected abstract fun handleInstruction(transaction: Transaction, tx: DSLContext)
}
