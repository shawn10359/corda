package com.r3.protocol.indexer

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.corda.lib.solana.core.SolanaUtils.randomSigner
import com.r3.corda.lib.solana.testing.SolanaTestClass
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.catchThrowableOfType
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Nested
import software.sava.core.encoding.Base58
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.response.JsonRpcException
import java.util.OptionalLong
import kotlin.random.Random
import kotlin.test.Test

@SolanaTestClass
class SolanaClientHelperTest(private val client: SolanaClient) {
    @Nested
    @DisplayName("getTransactionRaw")
    inner class GetTransactionRaw {
        @Test
        fun `happy path`() {
            val signature = client.call(SolanaRpcClient::requestAirdrop, randomSigner().publicKey(), 1_000_000)
            client.asyncConfirm(signature).join()

            val tx = client.call(SolanaRpcClient::getTransaction, signature)
            val rawTx = client.getTransactionRaw(signature)!!

            assertThat(rawTx.slot).isEqualTo(tx.slot)
            assertThat(rawTx.transaction).isEqualTo(tx.data)
            assertThat(rawTx.meta?.get("logMessages")?.asArray()).isNotEmpty
            assertThat(rawTx.version).isEqualTo(tx.version.takeUnless { it < 0 })
            assertThat(rawTx.blockTime?.let(OptionalLong::of) ?: OptionalLong.empty()).isEqualTo(tx.blockTime)
        }

        @Test
        fun `non-existent transaction`() {
            assertThat(client.getTransactionRaw(Base58.encode(Random.nextBytes(64)))).isNull()
        }

        @Test
        fun `error response`() {
            val invalidSignature = randomSigner().publicKey().toBase58()
            val expectedExpectation = catchThrowableOfType(JsonRpcException::class.java) {
                client.call(SolanaRpcClient::getTransaction, invalidSignature)
            }
            val actualExpectation = catchThrowableOfType(JsonRpcException::class.java) {
                client.getTransactionRaw(invalidSignature)
            }
            assertThat(actualExpectation.message).isEqualTo(expectedExpectation.message)
            assertThat(actualExpectation.code()).isEqualTo(expectedExpectation.code())
            assertThat(actualExpectation.customError()).isEqualTo(expectedExpectation.customError())
        }
    }
}
