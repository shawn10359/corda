package com.corda.investorgateway

import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class GatewayRuntimeTest {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
    }

    @Test
    fun `hypernative docs payload deserializes into nested model classes`() {
        val payload = """
            [
              {
                "address":"0x31c05d73f2333b5a176cfdbb7c5ef96ec7bb04ac",
                "recommendation":"Deny",
                "severity":"High",
                "flags":[
                  {
                    "title":"Related to OFAC-sanctioned",
                    "flagId":"RF1010",
                    "events":[
                      {
                        "eventId":"4E35P50UYWYV",
                        "direction":"RECEIVE",
                        "counterpartyAddress":"0x910cbd523d972eb0a6f4cae4618ad62622b39dbf"
                      }
                    ],
                    "exposures":[
                      {
                        "exposurePortion":0.8854216982295322,
                        "flaggedInteractions":[
                          {
                            "address":"0x910cbd523d972eb0a6f4cae4618ad62622b39dbf",
                            "alias":"Tornado.Cash: 10 ETH",
                            "minHop":1
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            ]
        """.trimIndent()

        val decoded = json.decodeFromString<List<HypernativeAddressReputation>>(payload)

        assertEquals(1, decoded.size)
        assertEquals("Deny", decoded.first().recommendation)
        assertEquals("RECEIVE", decoded.first().flags.first().events.first().direction)
        assertEquals(
            "Tornado.Cash: 10 ETH",
            decoded.first().flags.first().exposures.first().flaggedInteractions.first().alias,
        )
    }

    @Test
    fun `decoder supports envelope response shape with data array`() {
        val payload = """
            {
              "success": true,
              "data": [
                {
                  "address": "0xe8cb9e92adc6c61acbd317edff140d484366e512",
                  "recommendation": "Deny",
                  "severity": "High",
                  "policyId": "ac938c22-4a3b-4f6c-9c1a-e9e7c7e9113d"
                }
              ],
              "error": null,
              "version": "2.40.0",
              "service": "@hypernative/server"
            }
        """.trimIndent()

        val decoded = decodeHypernativeReputations(payload)
        assertEquals(1, decoded.size)
        assertEquals("0xe8cb9e92adc6c61acbd317edff140d484366e512", decoded.first().address)
        assertEquals("Deny", decoded.first().recommendation)
    }

    @Test
    fun `decoder fails when envelope indicates success false`() {
        val payload = """
            {
              "success": false,
              "data": [],
              "error": { "message": "payment required" }
            }
        """.trimIndent()

        assertFailsWith<IllegalStateException> {
            decodeHypernativeReputations(payload)
        }
    }
}
