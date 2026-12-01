package com.r3.protocol.indexer.query

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.idl.vault.accounts.Vault
import com.r3.protocol.shared.respondInternalError
import io.github.oshai.kotlinlogging.KotlinLogging
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import tools.jackson.core.JsonGenerator
import tools.jackson.databind.SerializationContext
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.module.SimpleModule
import tools.jackson.databind.ser.std.StdSerializer

private val logger = KotlinLogging.logger {}

private val vaultModule = SimpleModule()
    // u8
    .addSerializer<Byte> { value, gen, _ -> gen.writeNumber(java.lang.Byte.toUnsignedInt(value)) }
    // u16
    .addSerializer<Short> { value, gen, _ -> gen.writeNumber(java.lang.Short.toUnsignedInt(value)) }
    // u32
    .addSerializer<Int> { value, gen, _ -> gen.writeNumber(Integer.toUnsignedLong(value)) }
    // u64
    .addSerializer<Long> { value, gen, _ ->
        if (value >= 0) {
            gen.writeNumber(value)
        } else {
            gen.writeNumber(java.lang.Long.toUnsignedString(value).toBigInteger())
        }
    }
    .addSerializer<PublicKey> { value, gen, _ -> gen.writeString(value.toBase58()) }

private inline fun <reified T : Any> SimpleModule.addSerializer(
    crossinline serializer: (T, JsonGenerator, SerializationContext) -> Unit,
): SimpleModule {
    val jsonSerializer = object : StdSerializer<T>(T::class.java) {
        override fun serialize(value: T, gen: JsonGenerator, ctxt: SerializationContext) {
            serializer(value, gen, ctxt)
        }
    }
    addSerializer(T::class.java, jsonSerializer)
    // Jackson looks up property serializers by its raw class, so we have to register on the primitive types as well.
    T::class.javaPrimitiveType?.let { addSerializer(it, jsonSerializer) }
    return this
}

private val vaultJsonMapper = JsonMapper.builder()
    .addModule(vaultModule)
    .build()

fun Route.apiRoutes(queryRepository: QueryRepository, solanaClient: SolanaClient, vaultProgramId: PublicKey) {
    registerDepositsRoute(queryRepository)
    registerRedemptionsRoute(queryRepository)
    registerCuratorProposalStatesRoute(queryRepository)
    registerCuratorBatchSnapshotMembersRoute(queryRepository)
    registerInvestorSummaryRoute(queryRepository)
    registerInvestorPnlRoutes(queryRepository)
    registerVTokenPriceRoute(queryRepository)
    registerVTokenDailyNavRoute(queryRepository)
    registerVTokenInvestorBalancesRoute(queryRepository)
    registerVTokenBalanceRoute(queryRepository)
    registerVTokenTotalSupplyRoute(queryRepository)
    registerVaultEmergencyEventsRoute(queryRepository)
    registerVaultWhitelistEventsRoute(queryRepository)
    registerVaultsRoute(solanaClient, vaultProgramId)
}

private fun Route.registerDepositsRoute(queryRepository: QueryRepository) {
    get("/api/deposits") {
        try {
            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()
            val settled = call.request.settledFilter()
            val investor = call.request.queryParameters["investor"]

            val (total, items) = queryRepository.getDepositsWithPagination(limit, offset, settled, investor)
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/deposits", e)
        }
    }
}

private fun Route.registerRedemptionsRoute(queryRepository: QueryRepository) {
    get("/api/redemptions") {
        try {
            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()
            val settled = call.request.settledFilter()
            val investor = call.request.queryParameters["investor"]

            val (total, items) = queryRepository.getRedemptionsWithPagination(limit, offset, settled, investor)
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/redemptions", e)
        }
    }
}

private fun Route.registerCuratorProposalStatesRoute(queryRepository: QueryRepository) {
    get("/api/curator/proposals") {
        try {
            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()
            val status = call.request.queryParameters["status"]
            val proposalType = call.request.queryParameters["proposalType"]
            val vault = call.request.queryParameters["vault"]
            val investor = call.request.queryParameters["investor"]

            val (total, items) = queryRepository.getCuratorProposalStatesWithPagination(
                limit = limit,
                offset = offset,
                status = status,
                proposalType = proposalType,
                vault = vault,
                investor = investor,
            )
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/curator/proposals", e)
        }
    }
}

private fun Route.registerCuratorBatchSnapshotMembersRoute(queryRepository: QueryRepository) {
    get("/api/curator/batch-snapshot-members") {
        try {
            val batchSnapshotId = call.request.queryParameters["batchSnapshotId"]?.toLongOrNull()
            if (batchSnapshotId == null) {
                call.respond(HttpStatusCode.BadRequest, mapOf("error" to "batchSnapshotId query parameter is required"))
                return@get
            }

            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()

            val (total, items) = queryRepository.getCuratorBatchSnapshotMembersWithPagination(
                batchSnapshotId = batchSnapshotId,
                limit = limit,
                offset = offset,
            )
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/curator/batch-snapshot-members", e)
        }
    }
}

private fun Route.registerInvestorSummaryRoute(queryRepository: QueryRepository) {
    get("/api/investors/summary") {
        try {
            val topN = call.request.queryParameters["limit"]?.toIntOrNull() ?: 20
            val offset = call.request.queryParameters["offset"]?.toIntOrNull() ?: 0
            val items = queryRepository.getInvestorSummaryTopN(topN, offset)
            call.respond(CountedItemsResponse(items = items, count = items.size))
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/investors/summary", e)
        }
    }
}

private val PNL_WINDOW_SPECS_BY_QUERY_VALUE = mapOf(
    "last-5-business-days" to PnlWindowSpec.LAST_5_BUSINESS_DAYS,
    "last-30-days" to PnlWindowSpec.LAST_30_CALENDAR_DAYS,
    "last-365-days" to PnlWindowSpec.LAST_365_CALENDAR_DAYS,
)

/**
 * One endpoint for every daily PnL point in a window, rather than a separate path per window —
 * `window` just narrows how far back it clamps; see [QueryRepository.getInvestorPnlDaily] for
 * the clamping itself.
 */
private fun Route.registerInvestorPnlRoutes(queryRepository: QueryRepository) {
    get("/api/investor/pnl/daily") {
        try {
            val investor = call.request.queryParameters["investor"]?.takeIf { it.isNotBlank() }
            val mint = call.request.queryParameters["mint"]?.takeIf { it.isNotBlank() }
            val windowParam = call.request.queryParameters["window"]?.takeIf { it.isNotBlank() }

            if (investor == null || mint == null || windowParam == null) {
                call.respond(
                    HttpStatusCode.BadRequest,
                    mapOf("error" to "investor, mint and window query parameters are required"),
                )
                return@get
            }

            val windowSpec = PNL_WINDOW_SPECS_BY_QUERY_VALUE[windowParam]
            if (windowSpec == null) {
                call.respond(
                    HttpStatusCode.BadRequest,
                    mapOf("error" to "window must be one of: ${PNL_WINDOW_SPECS_BY_QUERY_VALUE.keys.joinToString()}"),
                )
                return@get
            }

            val daily = queryRepository.getInvestorPnlDaily(investor, mint, windowSpec)
            if (daily != null) {
                call.respond(daily)
            } else {
                call.respond(
                    HttpStatusCode.NotFound,
                    mapOf("error" to "no pnl history for this investor/mint"),
                )
            }
        } catch (e: Exception) {
            logger.warn(e) { "GET /api/investor/pnl/daily failed" }
            call.respond(HttpStatusCode.InternalServerError, mapOf("error" to (e.message ?: "Unknown error")))
        }
    }
}

/**
 * The vToken's NAV per UTC day, for valuation (returns): unlike `/api/vtoken/prices`, which lists
 * every recorded price, one point per day, taken from the oracle when it priced the day.
 */
private fun Route.registerVTokenDailyNavRoute(queryRepository: QueryRepository) {
    get("/api/vtoken/nav") {
        try {
            val mint = call.request.queryParameters["mint"]?.takeIf { it.isNotBlank() }
            if (mint == null) {
                call.respond(HttpStatusCode.BadRequest, mapOf("error" to "mint query parameter is required"))
                return@get
            }
            call.respond(queryRepository.getVTokenDailyNav(PublicKey.fromBase58Encoded(mint)))
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vtoken/nav", e)
        }
    }
}

private fun Route.registerVTokenPriceRoute(queryRepository: QueryRepository) {
    get("/api/vtoken/prices") {
        try {
            val mint = call.request.queryParameters["mint"]?.let {
                PublicKey.fromBase58Encoded(it)
            }
            val limit = call.request.queryParameters["limit"]?.toIntOrNull() ?: 20
            val offset = call.request.queryParameters["offset"]?.toIntOrNull() ?: 0

            val (total, items) = queryRepository.getVTokenPriceEventsWithPagination(limit, offset, mint)
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vtoken/prices", e)
        }
    }
}

/**
 * Returns latest vToken balances per owner for the configured mint.
 * Query Parameters
 * - `mint` (optional): vToken mint address (defaults to configured vToken mint)
 * - `limit` (optional): max results per page (default: 20)
 * - `offset` (optional): pagination offset (default: 0)
 * - `orderBy` (optional): ordering strategy (default: id)
 *   - `id`: order by owner address alphabetically
 *   - `balance_asc`: smallest balance first
 *   - `balance_desc`: largest balance first
 *   - `updated_asc`: oldest update first
 *   - `updated_desc`: newest update first
 * Example:
 * ```
 * GET /api/vtoken/balances?orderBy=balance_asc&offset=20&limit=10
 * ```
 */
private fun Route.registerVTokenInvestorBalancesRoute(queryRepository: QueryRepository) {
    get("/api/vtoken/balances") {
        try {
            val mint = call.request.queryParameters["mint"]?.takeIf { it.isNotBlank() }
            if (mint == null) {
                call.respond(HttpStatusCode.BadRequest, mapOf("error" to "mint query parameter is required"))
                return@get
            }
            val limit = call.request.queryParameters["limit"]?.toIntOrNull() ?: 20
            val offset = call.request.queryParameters["offset"]?.toIntOrNull() ?: 0
            val orderByParam = call.request.queryParameters["orderBy"]?.takeIf { it.isNotBlank() } ?: "id"
            val orderBy = runCatching {
                VTokenBalanceOrderBy.valueOf(orderByParam.uppercase())
            }.getOrDefault(VTokenBalanceOrderBy.ID)

            val (total, items) = queryRepository.getVTokenOwnerFinalBalancesWithPagination(
                limit = limit,
                offset = offset,
                mint = mint,
                orderBy = orderBy,
            )
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vtoken/balances", e)
        }
    }
}

/**
 * Returns latest vToken balance for a single investor and mint.
 *
 * Query Parameters:
 * - `mint` (required): vToken mint address
 * - `owner` (required): investor address
 */
private fun Route.registerVTokenBalanceRoute(queryRepository: QueryRepository) {
    get("/api/vtoken/balance") {
        try {
            val mint = call.request.queryParameters["mint"]?.takeIf { it.isNotBlank() }
            val owner = call.request.queryParameters["owner"]?.takeIf { it.isNotBlank() }

            if (mint == null || owner == null) {
                call.respond(
                    HttpStatusCode.BadRequest,
                    mapOf("error" to "mint and owner query parameters are required"),
                )
                return@get
            }

            val balance = queryRepository.getVTokenOwnerBalance(mint, owner)
            if (balance != null) {
                call.respond(balance)
            } else {
                call.respond(HttpStatusCode.NotFound, mapOf("error" to "owner balance not found"))
            }
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vtoken/balance", e)
        }
    }
}

/**
 * Returns total vToken supply for a given mint as a sum of latest owner balances.
 *
 * Query Parameters:
 * - `mint` (required): vToken mint address
 */
private fun Route.registerVTokenTotalSupplyRoute(queryRepository: QueryRepository) {
    get("/api/vtoken/total-supply") {
        try {
            val mint = call.request.queryParameters["mint"]?.takeIf { it.isNotBlank() }
            if (mint == null) {
                call.respond(HttpStatusCode.BadRequest, mapOf("error" to "mint query parameter is required"))
                return@get
            }

            call.respond(queryRepository.getVTokenTotalBalance(mint))
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vtoken/total-supply", e)
        }
    }
}

private fun io.ktor.server.request.ApplicationRequest.paginationLimit(): Int =
    queryParameters["limit"]?.toIntOrNull() ?: 20

private fun io.ktor.server.request.ApplicationRequest.paginationOffset(): Int =
    queryParameters["offset"]?.toIntOrNull() ?: 0

private fun io.ktor.server.request.ApplicationRequest.settledFilter(): Boolean? = queryParameters["settled"]?.let {
    when (it.lowercase()) {
        "true" -> true
        "false" -> false
        else -> null
    }
}

private fun Route.registerVaultEmergencyEventsRoute(queryRepository: QueryRepository) {
    get("/api/vault/emergency-events") {
        try {
            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()
            val vault = call.request.queryParameters["vault"]
            val eventType = call.request.queryParameters["eventType"]

            val (total, items) = queryRepository.getVaultEmergencyEventsWithPagination(
                limit = limit,
                offset = offset,
                vault = vault,
                eventType = eventType,
            )
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vault/emergency-events", e)
        }
    }
}

private fun Route.registerVaultWhitelistEventsRoute(queryRepository: QueryRepository) {
    get("/api/vault/whitelist-events") {
        try {
            val limit = call.request.paginationLimit()
            val offset = call.request.paginationOffset()
            val vault = call.request.queryParameters["vault"]
            val owner = call.request.queryParameters["owner"]
            val eventType = call.request.queryParameters["eventType"]

            val (total, items) = queryRepository.getVaultWhitelistEventsWithPagination(
                limit = limit,
                offset = offset,
                vault = vault,
                owner = owner,
                eventType = eventType,
            )
            call.respond(
                PaginatedResponse(
                    total = total,
                    limit = limit,
                    offset = offset,
                    items = items,
                )
            )
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vault/whitelist-events", e)
        }
    }
}

private fun Route.registerVaultsRoute(solanaClient: SolanaClient, vaultProgramId: PublicKey) {
    get("/api/vaults") {
        logger.info { "GET /api/vaults: calling getProgramAccounts on vaultProgramId=$vaultProgramId" }
        try {
            val vaults = solanaClient
                .call(
                    SolanaRpcClient::getProgramAccounts,
                    vaultProgramId,
                    listOf(Vault.DISCRIMINATOR_FILTER),
                    Vault.FACTORY
                )
                .map { it.data }
            logger.info {
                "GET /api/vaults: getProgramAccounts on vaultProgramId=$vaultProgramId returned ${vaults.size} vault(s)"
            }
            call.respondText(vaultJsonMapper.writeValueAsString(vaults), ContentType.Application.Json)
        } catch (e: Exception) {
            call.respondInternalError(logger, "GET /api/vaults (vaultProgramId=$vaultProgramId)", e)
        }
    }
}
