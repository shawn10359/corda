package com.r3.protocol.shared

import io.github.oshai.kotlinlogging.KLogger
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.response.respond
import kotlinx.serialization.Serializable
import java.security.SecureRandom

/**
 * Ties a generic error response back to the log line carrying the real cause. Random, so it says nothing about
 * the failure. Mirrors `bff_core::ErrorId`, which renders the same 16 hex digits.
 */
@JvmInline
value class ErrorId private constructor(private val value: Long) {
    override fun toString(): String = value.toHexString()

    companion object {
        private val random = SecureRandom()

        /** A fresh id. Cheap enough to mint on every error. */
        fun next(): ErrorId = ErrorId(random.nextLong())
    }
}

/**
 * Every error body these services send. [error] is a fixed code from a closed set; [errorId] is opaque. Nothing
 * derived from an exception belongs in either — see [respondInternalError].
 */
@Serializable
data class ApiErrorResponse(
    val error: String,
    val errorId: String,
)

/** The code every unhandled server-side failure reports. */
const val INTERNAL_ERROR = "internal_error"

/**
 * Logs [cause] against a fresh [ErrorId] and answers with that id, in one call so the two cannot drift.
 * [context] is what an operator greps alongside it — the route, typically.
 */
suspend fun ApplicationCall.respondInternalError(logger: KLogger, context: String, cause: Throwable) {
    val errorId = ErrorId.next()
    logger.warn(cause) { "$context failed (errorId=$errorId)" }
    respond(HttpStatusCode.InternalServerError, ApiErrorResponse(error = INTERNAL_ERROR, errorId = errorId.toString()))
}
