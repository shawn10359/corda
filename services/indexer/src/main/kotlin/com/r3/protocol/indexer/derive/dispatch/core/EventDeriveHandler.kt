package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import org.jooq.DSLContext
import kotlin.reflect.KClass

/**
 * Event-level handler that dispatches a dedicated subroutine for every matching event (logs) in a transaction.
 *
 * Unlike [InstructionDeriveHandler], which fires once when any interested event is present and leaves the
 * caller responsible for iterating internally, this handler iterates the transaction's event list itself and
 * invokes the registered subroutine for **each** matching event in order (serially).
 * Use where every event occurrence must produce a result independently.
 *
 * Subclasses declare the mapping between concrete [VaultEvent] types and their handlers via [eventRoutes].
 */
abstract class EventDeriveHandler : DeriveHandler {
    protected open val eventRoutes: Map<KClass<out VaultEvent>, (Transaction, VaultEvent, DSLContext) -> Unit> =
        emptyMap()

    override fun handle(transaction: Transaction, tx: DSLContext) {
        transaction.events.forEach { event ->
            eventRoutes[event::class]?.invoke(transaction, event, tx)
        }
    }
}

/**
 * Builder for event-to-handler routing used by [EventDeriveHandler].
 *
 * Routes are keyed by concrete [VaultEvent] type and mapped to a function that receives
 * the parsed [Transaction], the matched event instance, and jOOQ [DSLContext].
 *
 * Typical usage is through the [eventRoutes] DSL function.
 */
class EventRoutesBuilder {
    @PublishedApi
    internal val routes = mutableMapOf<KClass<out VaultEvent>, (Transaction, VaultEvent, DSLContext) -> Unit>()

    /**
     * Registers a typed event handler and infers the event class from [handler].
     */
    inline fun <reified T : VaultEvent> add(
        noinline handler: (Transaction, T, DSLContext) -> Unit,
    ): EventRoutesBuilder {
        routes[T::class] = { ctx, e, tx ->
            @Suppress("UNCHECKED_CAST")
            handler(ctx, e as T, tx)
        }
        return this
    }

    /**
     * Builds an immutable snapshot of all currently registered routes.
     */
    fun build(): Map<KClass<out VaultEvent>, (Transaction, VaultEvent, DSLContext) -> Unit> = routes.toMap()
}

/**
 * DSL entrypoint for defining typed event routes.
 *
 * Example:
 * `eventRoutes { add<MyEvent> { transaction, event, tx -> ... } }`
 *
 * @param block configuration block executed against a new [EventRoutesBuilder].
 * @return immutable route map keyed by concrete event class.
 */
fun eventRoutes(
    block: EventRoutesBuilder.() -> Unit,
): Map<KClass<out VaultEvent>, (Transaction, VaultEvent, DSLContext) -> Unit> =
    EventRoutesBuilder().apply(block).build()
