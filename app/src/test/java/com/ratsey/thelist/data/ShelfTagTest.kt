package com.ratsey.thelist.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The lines are transcribed from a real Walmart digital shelf label: a Bertolli olive oil tag
 * showing $7.52 retail, $7.12 a pint, and the shelf's own modular position. Recognition tends to
 * hand back these as separate lines, with the retail figure much taller than the rest.
 */
class ShelfTagTest {

    private fun lines(vararg text: String) = text.map { TagLine(it, height = 0) }

    @Test
    fun `the retail price is the big figure, not the rate beside it`() {
        val tag = readShelfTag(
            listOf(
                TagLine("BERTOLI OO SUSTAIN", 24),
                TagLine("RETAIL PRICE", 22),
                TagLine("$7.52", 88),
                TagLine("UNIT PRICE", 20),
                TagLine("$7.12", 44),
                TagLine("PER PT", 18),
                TagLine("SNAP", 16),
                TagLine("FAC 1 CAP 8 0302", 16),
            ),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
        // No size is printed, so the size is the one the two figures imply: $7.52 at $7.12 a pint.
        assertEquals("1.056 pt", tag.pack)
        assertEquals(7.12, unitPriceOf(tag.price, tag.pack)!!.per, 0.01)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
        assertEquals("pt", tag.rate!!.label)
    }

    @Test
    fun `a pack size beside the name is kept when the app knows the unit`() {
        val tag = readShelfTag(
            lines(
                "BERTOLI OO SUSTAIN 17 OZ",
                "RETAIL PRICE",
                "$7.52",
                "UNIT PRICE",
                "$7.12",
                "PER PT",
            ),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals("17 oz", tag.pack)
    }

    @Test
    fun `a dollar sign read as an S still reads as a price`() {
        val tag = readShelfTag(lines("RETAIL PRICE", "S7.52", "UNIT PRICE", "S7.12", "PER PT"))

        assertEquals(7.52, tag?.price!!, 0.0001)
    }

    @Test
    fun `a rate printed larger than the retail price is still not the price`() {
        val tag = readShelfTag(
            listOf(
                TagLine("GREAT VALUE COFFEE", 20),
                TagLine("UNIT PRICE $7.12", 90),
                TagLine("RETAIL PRICE", 22),
                TagLine("$9.98", 30),
            ),
        )

        assertEquals(9.98, tag?.price!!, 0.0001)
    }

    @Test
    fun `bare numbers on the label are not prices`() {
        val tag = readShelfTag(
            lines("BERTOLI OO SUSTAIN", "SNAP", "FAC 1 CAP 8 0302", "35"),
        )

        assertNull(tag)
    }

    @Test
    fun `a narrow tag read as one line still separates the price from the rate`() {
        val tag = readShelfTag(
            lines("UNIT PRICE $7.12 RETAIL PRICE $7.52"),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
    }

    @Test
    fun `the rate and the price on one line are both read`() {
        val tag = readShelfTag(lines("RETAIL PRICE $7.52 UNIT PRICE $7.12 PER PT"))

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
        assertEquals("pt", tag.rate!!.label)
    }

    @Test
    fun `raised cents read with a space are still the price`() {
        // What the photographed Bertoli tag looks like to recognition: the cents are printed small
        // and high, so the decimal point comes back as a space.
        val tag = readShelfTag(
            listOf(
                TagLine("BERTOLI OO SUSTAIN", 24),
                TagLine("35", 22),
                TagLine("RETAIL PRICE", 22),
                TagLine("$7 52", 88),
                TagLine("UNIT PRICE", 20),
                TagLine("$7 12", 44),
                TagLine("PER", 18),
                TagLine("PT", 18),
                TagLine("SNAP", 16),
                TagLine("FAC 1 CAP 8 0302", 16),
            ),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
        assertEquals("pt", tag.rate!!.label)
        assertEquals("1.056 pt", tag.pack)
    }

    @Test
    fun `raised cents on one line still separate the price from the rate`() {
        val tag = readShelfTag(lines("UNIT PRICE $7 12 RETAIL PRICE $7 52 PER PT"))

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
    }

    @Test
    fun `raised cents on the next line are joined to the price above`() {
        // What the same label looks like when recognition puts the small raised cents on a line of
        // their own instead of keeping them beside the dollar figure.
        val tag = readShelfTag(
            listOf(
                TagLine("BERTOLI OO SUSTAIN", 24),
                TagLine("RETAIL PRICE", 22),
                TagLine("$7", 50),
                TagLine("52", 34),
                TagLine("UNIT PRICE", 20),
                TagLine("$7", 30),
                TagLine("12", 20),
                TagLine("PER", 18),
                TagLine("PT", 18),
            ),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
        assertEquals("pt", tag.rate!!.label)
    }

    @Test
    fun `a bare number is not joined onto the number above it`() {
        val tag = readShelfTag(lines("BERTOLI OO SUSTAIN", "FAC 1 CAP 8", "0302", "35"))

        assertNull(tag)
    }

    @Test
    fun `spaced cents are read without a mark when the line says it is the price`() {
        // The camera often loses the dollar sign on a dim shelf; the words still say what it is.
        val tag = readShelfTag(
            lines("OLIVE OIL", "RETAIL PRICE 7 52", "UNIT PRICE 7 12", "PER PT"),
        )

        assertEquals(7.52, tag?.price!!, 0.0001)
        assertEquals(7.12, tag.rate!!.per, 0.0001)
    }

    @Test
    fun `a bare pair of numbers is not a price unless the line names one`() {
        assertNull(readShelfTag(lines("PAPER TOWELS", "6 99", "SNAP")))
    }

    @Test
    fun `a printed pack size wins over the one the rate implies`() {
        val tag = readShelfTag(
            lines("OLIVE OIL 500ML", "RETAIL PRICE", "$7.52", "UNIT PRICE", "$7.12", "PER PT"),
        )

        assertEquals("500 ml", tag?.pack)
    }

    @Test
    fun `a rate counted per item states how many`() {
        // $3.00 at 50 cents each is six of them, which is the same size said the other way round.
        val tag = readShelfTag(lines("RETAIL PRICE", "$3.00", "UNIT PRICE", "$0.50", "PER CT"))

        assertEquals(3.0, tag?.price!!, 0.0001)
        assertEquals("6 each", tag.pack)
        assertEquals(0.50, unitPriceOf(tag.price, tag.pack)!!.per, 0.01)
    }

    @Test
    fun `a metric pack size is kept as the app spells it`() {
        val tag = readShelfTag(lines("OLIVE OIL 500ML", "RETAIL PRICE", "$7.52"))

        assertEquals("500 ml", tag?.pack)
        assertEquals(7.52, tag?.price!!, 0.0001)
    }

    @Test
    fun `a Walmart multi-grain tag reads the retail price and unit rate`() {
        // Transcribed from the photographed Walmart digital shelf label:
        // GV MULTI GRAIN WP | 14 | RETAIL PRICE | $2.88 | UNIT PRICE $1.92 | PER LB | SNAP | FAC 2 CAP 10 2053
        val tag = readShelfTag(
            listOf(
                TagLine("GV MULTI GRAIN WP", 20),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2.88", 88),
                TagLine("UNIT PRICE", 20),
                TagLine("$1.92", 44),
                TagLine("PER LB", 18),
                TagLine("FAC 2 CAP 10 2053", 16),
            ),
        )

        assertEquals(2.88, tag?.price!!, 0.0001)
        assertEquals(1.92, tag.rate!!.per, 0.0001)
        assertEquals("lb", tag.rate!!.label)
        assertEquals("1.5 lb", tag.pack)
        assertEquals("GV MULTI GRAIN WP", tag.productName)
    }

    @Test
    fun `rate and price on one line still separate`() {
        // OCR sometimes keeps "UNIT PRICE $1.92 PER LB" on one line instead of splitting it.
        val tag = readShelfTag(
            listOf(
                TagLine("GV MULTI GRAIN WP", 20),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2.88", 88),
                TagLine("UNIT PRICE $1.92 PER LB", 44),
                TagLine("FAC 2 CAP 10 2053", 16),
            ),
        )

        assertEquals(2.88, tag?.price!!, 0.0001)
        assertEquals(1.92, tag.rate!!.per, 0.0001)
        assertEquals("lb", tag.rate!!.label)
    }

    @Test
    fun `spaced cents from OCR still read as price`() {
        // Recognition sometimes prints raised cents with a space: "$2 88" instead of "$2.88".
        val tag = readShelfTag(
            listOf(
                TagLine("GV MULTI GRAIN WP", 20),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2 88", 88),
                TagLine("UNIT PRICE", 20),
                TagLine("$1 92", 44),
                TagLine("PER LB", 18),
            ),
        )

        assertEquals(2.88, tag?.price!!, 0.0001)
        assertEquals(1.92, tag.rate!!.per, 0.0001)
    }

    @Test
    fun `bin number and snap chip between lines do not break reading`() {
        // OCR picks up the bin number and SNAP chip as their own lines.
        val tag = readShelfTag(
            listOf(
                TagLine("GV MULTI GRAIN WP", 20),
                TagLine("14", 14),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2.88", 88),
                TagLine("UNIT PRICE", 20),
                TagLine("$1.92", 44),
                TagLine("PER LB", 18),
                TagLine("SNAP", 16),
                TagLine("FAC 2 CAP 10 2053", 16),
            ),
        )

        assertEquals(2.88, tag?.price!!, 0.0001)
        assertEquals(1.92, tag.rate!!.per, 0.0001)
        assertEquals("1.5 lb", tag.pack)
    }

    @Test
    fun `product name is extracted from the first non-price line`() {
        val tag = readShelfTag(
            listOf(
                TagLine("GV MULTI GRAIN WP", 20),
                TagLine("14", 14),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2.88", 88),
            ),
        )

        assertEquals("GV MULTI GRAIN WP", tag?.productName)
        assertEquals(2.88, tag?.price!!, 0.0001)
    }

    @Test
    fun `bare digits read from large price text still count as price`() {
        // What ML Kit actually returned from the Walmart tag: "288" — three digits,
        // no dollar sign, no decimal point. The large stylised digits are read as a bare number.
        val tag = readShelfTag(
            listOf(
                TagLine("288", 102),
            ),
        )

        assertEquals(2.88, tag?.price!!, 0.0001)
    }

    @Test
    fun `bare four-digit price reads with decimal inserted before cents`() {
        // A $12.34 tag read as "1234" — four digits, no decimal point.
        val tag = readShelfTag(
            listOf(
                TagLine("1234", 80),
            ),
        )

        assertEquals(12.34, tag?.price!!, 0.0001)
    }

    @Test
    fun `product name is null when no non-price line exists`() {
        val tag = readShelfTag(
            listOf(
                TagLine("RETAIL PRICE", 22),
                TagLine("$7.52", 88),
            ),
        )

        assertNull(tag?.productName)
        assertEquals(7.52, tag?.price!!, 0.0001)
    }

    @Test
    fun `snap chip and bin number are not treated as product name`() {
        val tag = readShelfTag(
            listOf(
                TagLine("SNAP", 16),
                TagLine("FAC 2 CAP 10 2053", 16),
                TagLine("14", 14),
                TagLine("RETAIL PRICE", 22),
                TagLine("$2.88", 88),
            ),
        )

        assertNull(tag?.productName)
        assertEquals(2.88, tag?.price!!, 0.0001)
    }
}
