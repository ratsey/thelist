package com.ratsey.thelist.data

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.abs

/**
 * Runs `parity/domain-cases.json` — the behavioural contract every The List implementation must
 * satisfy, on any platform (see `parity/README.md`).
 *
 * Two jobs. First, it is the guard against drift: an iOS implementation asserts the same file with
 * its own test target, so the money-and-labels rules survive being written twice instead of
 * drifting quietly. Second, it stops the rules changing by accident here — a behaviour edit the
 * contract disagrees with fails the build until the contract is updated deliberately.
 *
 * The cases run against the real domain functions: no reimplementation, no mocks.
 */
class ParityFixturesTest {

    private val file: File = listOf(
        File("../parity/domain-cases.json"),
        File("parity/domain-cases.json"),
    ).firstOrNull { it.isFile } ?: error("parity/domain-cases.json not found from ${File(".").absolutePath}")

    private val root: JSONObject = JSONObject(file.readText())
    private val cases: List<JSONObject> =
        (0 until root.getJSONArray("cases").length()).map { root.getJSONArray("cases").getJSONObject(it) }

    /** Every op the contract uses must be implemented here, or a case is silently ignored. */
    private val implemented = setOf(
        "enum.vocabulary",
        "Pricing.parsePriceBasis", "Pricing.priceIn", "Pricing.unitPriceOf",
        "Pricing.splitPerField", "Pricing.composePerField",
        "Pricing.unitGroups", "Pricing.comparisonUnits", "Pricing.perFieldHint",
        "MeasureSystem.fromStored", "Pricing.historyKey", "Pricing.normaliseCurrency",
        "PriceText.formatPriceField", "PriceText.parsePriceField", "PriceText.priceWithUnit",
        "PriceMatch.compareOffers", "PriceMatch.bestPerStore",
        "ShelfTag.read",
    )

    /** Areas whose disappearance would leave a hole in the contract. */
    private val required = listOf(
        "enum.vocabulary", "Pricing.parsePriceBasis", "Pricing.priceIn", "Pricing.unitPriceOf",
        "PriceMatch.compareOffers", "PriceMatch.bestPerStore", "ShelfTag.read",
    )

    @Test
    fun `every case in the contract passes`() {
        val failures = cases.mapNotNull { case ->
            val problems = try {
                runCase(case)
            } catch (thrown: Throwable) {
                listOf("threw ${thrown.javaClass.simpleName}: ${thrown.message}")
            }
            if (problems.isEmpty()) null else "${case.optString("id")}:\n  " + problems.joinToString("\n  ")
        }
        assertTrue(
            "${failures.size} of ${cases.size} contract cases failed:\n" + failures.joinToString("\n"),
            failures.isEmpty(),
        )
    }

    @Test
    fun `every op the contract uses is implemented and none is silently dropped`() {
        val used = cases.map { it.getString("op") }.toSet()
        val unknown = used - implemented
        assertTrue("cases use unimplemented ops: $unknown", unknown.isEmpty())

        val holes = required.filterNot { it in used }
        assertTrue("no case pins required ops: $holes", holes.isEmpty())
    }

    private fun runCase(case: JSONObject): List<String> {
        val problems = mutableListOf<String>()
        fun fail(message: String) {
            problems += message
        }

        fun eq(what: String, expected: Any?, actual: Any?) {
            if (expected != actual) fail("$what: expected <$expected> but was <$actual>")
        }

        fun near(what: String, expected: Double?, actual: Double?) {
            when {
                expected == null && actual == null -> {}
                expected == null || actual == null || abs(expected - actual) > 1e-6 ->
                    fail("$what: expected <$expected> but was <$actual>")
            }
        }

        fun JSONObject.str(key: String): String? = if (has(key) && !isNull(key)) optString(key) else null
        fun JSONObject.num(key: String): Double? = if (has(key) && !isNull(key)) optDouble(key) else null
        fun JSONObject.obj(key: String): JSONObject? = optJSONObject(key)
        fun JSONObject.arr(key: String): JSONArray = getJSONArray(key)
        fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
        fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }

        fun basis(text: String?): PriceBasis? = text?.let { parsePriceBasis(it) }

        val op = case.getString("op")
        val input = case.getJSONObject("in")
        val expect: JSONObject? = case.optJSONObject("expect")

        when (op) {
            "enum.vocabulary" -> when (input.str("name")) {
                "Measure" -> eq("values", expect!!.arr("values").strings(), Measure.entries.map { it.name })
                "Cheaper" -> eq("values", expect!!.arr("values").strings(), Cheaper.entries.map { it.name })
                "MeasureSystem" -> {
                    eq("values", expect!!.arr("values").strings(), MeasureSystem.entries.map { it.name })
                    val stored = expect.getJSONObject("stored")
                    stored.keys().forEach { key -> eq("stored.$key", stored.getString(key), MeasureSystem.valueOf(key).stored) }
                }
                else -> fail("unknown enum '${input.str("name")}'")
            }

            "Pricing.parsePriceBasis" -> {
                val parsed = parsePriceBasis(input.str("text"))
                if (parsed == null) {
                    if (expect != null) fail("basis: expected <$expect> but was null")
                } else if (expect == null) {
                    fail("basis: expected null but was <$parsed>")
                } else {
                    eq("measure", expect.str("measure"), parsed.measure.name)
                    eq("unit", expect.str("unit"), parsed.unit)
                    near("factor", expect.num("factor"), parsed.factor)
                    near("quantity", expect.num("quantity"), parsed.quantity)
                    eq("label", expect.str("label"), parsed.label)
                }
            }

            "Pricing.priceIn" -> {
                val converted = priceIn(input.getDouble("price"), basis(input.str("from")), basis(input.str("to")))
                if (expect == null) {
                    eq("price", null, converted)
                } else {
                    near("price", expect.num("price"), converted)
                }
            }

            "Pricing.unitPriceOf" -> {
                val one = unitPriceOf(input.num("price"), input.str("per"))
                if (expect == null) {
                    eq("unitPrice", null, one)
                } else {
                    near("per", expect.num("per"), one?.per)
                    eq("label", expect.str("label"), one?.label)
                }
            }

            "Pricing.splitPerField" -> {
                val (amount, unit) = splitPerField(input.str("text"))
                eq("amount", expect!!.str("amount"), amount)
                eq("unit", expect.str("unit"), unit)
            }

            "Pricing.composePerField" -> {
                eq("text", expect!!.str("text"), composePerField(input.str("amount") ?: "", input.str("unit") ?: ""))
            }

            "Pricing.unitGroups" -> {
                val groups = unitGroups(MeasureSystem.valueOf(input.getString("system")))
                val expected = expect!!.arr("groups").objects()
                eq("group count", expected.size, groups.size)
                expected.zip(groups).forEach { (raw, group) ->
                    eq("key", raw.getString("key"), group.key)
                    eq("units ${group.key}", raw.arr("units").strings(), group.units)
                }
            }

            "Pricing.comparisonUnits" -> {
                val units = comparisonUnits(MeasureSystem.valueOf(input.getString("system")))
                eq("units", expect!!.arr("units").strings(), units)
            }

            "Pricing.perFieldHint" -> {
                eq("hint", expect!!.str("hint"), perFieldHint(MeasureSystem.valueOf(input.getString("system"))))
            }

            "MeasureSystem.fromStored" -> {
                eq("system", expect!!.str("system"), MeasureSystem.fromStored(input.str("stored")).name)
            }

            "Pricing.historyKey" -> {
                eq("key", expect!!.str("key"), historyKey(input.getString("productKey"), input.str("variant")))
            }

            "Pricing.normaliseCurrency" -> {
                eq("symbol", expect!!.str("symbol"), normaliseCurrency(input.str("text")))
            }

            "PriceText.formatPriceField" -> {
                eq("text", expect!!.str("text"), formatPriceField(input.num("value")))
            }

            "PriceText.parsePriceField" -> {
                val parsed = parsePriceField(input.str("text") ?: "")
                if (expect == null) {
                    eq("value", null, parsed)
                } else {
                    near("value", expect.num("value"), parsed)
                }
            }

            "PriceText.priceWithUnit" -> {
                eq("text", expect!!.str("text"), priceWithUnit(input.getString("price"), input.str("unit")))
            }

            "PriceMatch.compareOffers" -> {
                val duel = compareOffers(
                    herePrice = input.getDouble("herePrice"),
                    hereBasis = basis(input.str("herePer")),
                    otherPrice = input.getDouble("otherPrice"),
                    otherBasis = basis(input.str("otherPer")),
                )
                if (expect == null) {
                    eq("duel", null, duel)
                } else {
                    eq("cheaper", expect.str("cheaper"), duel?.cheaper?.name)
                    near("difference", expect.num("difference"), duel?.difference)
                    near("herePer", expect.num("herePer"), duel?.herePer)
                    near("otherPer", expect.num("otherPer"), duel?.otherPer)
                }
            }

            "PriceMatch.bestPerStore" -> {
                val points = input.arr("points").objects().map { raw ->
                    PricePoint(
                        purchasedAt = raw.getLong("at"),
                        unitPrice = raw.getDouble("unitPrice"),
                        storeName = raw.getString("store"),
                        basis = basis(raw.str("per")),
                    )
                }
                val best = bestPerStore(points, basis(input.str("basis")))
                val expected = expect!!.arr("stores").objects()
                if (expected.size != best.size) {
                    fail("stores: expected ${expected.size} stores but was ${best.size}")
                }
                expected.zip(best).forEach { (raw, store) ->
                    eq("store", raw.getString("store"), store.store)
                    near("price", if (raw.has("price")) raw.getDouble("price") else null, store.price)
                    eq("at", if (raw.has("at")) raw.getLong("at") else null, store.at)
                    eq("purchases", raw.optInt("purchases"), store.purchases)
                    eq("cheapest", raw.optBoolean("cheapest"), store.cheapest)
                }
            }

            "ShelfTag.read" -> {
                val lines = input.arr("lines").objects().map { raw ->
                    TagLine(
                        text = raw.getString("text"),
                        height = if (raw.has("height") && !raw.isNull("height")) raw.getInt("height") else 0,
                    )
                }
                val tag = readShelfTag(lines)
                if (expect == null) {
                    eq("tag", null, tag)
                } else if (tag == null) {
                    fail("tag: expected <$expect> but was null")
                } else {
                    eq("productName", expect.str("productName"), tag.productName)
                    near("price", expect.num("price"), tag.price)
                    eq("pack", expect.str("pack"), tag.pack)
                    val rate = expect.obj("rate")
                    if (rate == null) {
                        eq("rate", null, tag.rate)
                    } else {
                        near("rate.per", rate.num("per"), tag.rate?.per)
                        eq("rate.label", rate.str("label"), tag.rate?.label)
                    }
                }
            }

            else -> fail("unimplemented op '$op'")
        }

        return problems
    }
}
