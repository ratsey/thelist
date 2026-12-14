import Foundation

/// What a shelf-edge label says, as far as a camera can be sure of it.
///
/// The label is the most trustworthy price in the shop and the only one that needs no network,
/// which is why reading it is worth the fuss. A misread digit is a wrong price, though, so this
/// is always something to show for confirmation — never something to save on its own.
///
/// The parser separates three things a label prints: the product name, the retail price you
/// actually pay, and the unit price printed beside it. OCR reads every line equally, so the
/// parser uses context words (`RETAIL PRICE`, `UNIT PRICE`, `PER`) to tell them apart rather
/// than trusting whichever line happens to be tallest in any one frame.
public struct ShelfTag: Equatable {
    /// The product name the label prints, e.g. "GV MULTI GRAIN WP". Nil when it can't be told
    /// from a price or rate line.
    public let productName: String?
    /// The retail price: the big figure you pay at the till, not the rate beside it.
    public let price: Double?
    /// What that price buys when the label prints it ("17 oz"); nil when it does not.
    public let pack: String?
    /// The label's own rate, shown beside the figure so the two numbers can be held against each
    /// other — and, when no pack size is printed, what states the size: see `pack`.
    public let rate: UnitPrice?

    public init(productName: String? = nil, price: Double?, pack: String? = nil, rate: UnitPrice? = nil) {
        self.productName = productName
        self.price = price
        self.pack = pack
        self.rate = rate
    }
}

/// One line of recognised text, with how tall it was: the label prints the retail price biggest.
public struct TagLine: Equatable {
    public let text: String
    public let height: Int

    public init(_ text: String, height: Int = 0) {
        self.text = text
        self.height = height
    }
}

/// One figure on the label, and where on which line it was printed.
private struct Figure {
    let line: Int
    let price: Double
    let height: Int
    let at: Int
}

/// The cents are what make a number a price. A shelf label also carries bare numbers — the
/// modular position ("35"), the facility code ("0302"), the capacity ("CAP 8") — and none of them
/// is money.
private let MONEY = Rx(#"([0-9]{1,4}[.,][0-9]{2})(?![0-9])"#)

/// A price read as bare digits with the decimal point dropped: Walmart digital tags print "$2.88"
/// in very large stylised digits, and ML Kit reads them as "288" — three digits with no point and
/// no mark. Only 3-4 digit numbers count (the last two are the cents), the first digit is not a
/// zero (a facility code like "0302" never starts with a price digit), and the line carries no
/// other words that would make it a capacity or code.
private let BARE_PRICE = Rx(#"^([1-9][0-9]{2,3})$"#)

/// A currency mark, or what recognition hands back in its place: `S` and `§` for `$`.
private let MONEY_MARK = Rx(#"[$S§](?=\s?[0-9])"#)

/// The same price when the cents are printed small and raised (`$7⁵²`): recognition hands that
/// back with a space where the decimal point is, as `$7 52`, and often drops the mark as well.
///
/// Two numbers side by side are ordinary on a shelf label — `FAC 1 CAP 8 0302` — so a pair is
/// money only when the mark is in front of it, or when the words on the line name a price
/// (`RETAIL PRICE 7 52`). The mark is the first group, so the caller can tell which it was.
private let SPACED_MONEY = Rx(#"(?<![A-Z0-9])([$S§]?)\s?([0-9]{1,4})\s+([0-9]{2})(?![0-9])"#)

/// A price whose cents sit so far above the line that recognition put them on their own line:
/// `RETAIL PRICE $7` and then `52`. Only a marked figure may be joined, so a modular position or a
/// facility code under a bare number is never stitched onto it.
private let OPEN_PRICE = Rx(#"(?<![A-Z0-9])[$S§]\s?[0-9]{1,4}[.,]?$"#)

/// The line under an `OPEN_PRICE`: nothing but the two cents digits, and sometimes the point.
private let CENTS_ONLY = Rx(#"[.,]?[0-9]{2}"#)

/// A space where the decimal point was: `7. 52`.
private let SPLIT_POINT = Rx(#"([0-9])\.\s+(?=[0-9]{2}(?![0-9]))"#)

/// `UNIT PRICE`, and the `PER PT` that follows the rate on the line under it.
private let RATE_LINE = Rx(#"\b(UNIT|PER)\b"#)

/// The words immediately before a figure on the same line: `UNIT PRICE $7.12`.
private let RATE_BEFORE = Rx(#"(UNIT|PER)(\s*PRICE)?\b[\s$S§]*$"#)

/// `RETAIL PRICE`, `ROLLBACK`, `NOW`: the words that name the figure you actually pay.
private let PRICE_LINE = Rx(#"\b(PRICE|RETAIL|ROLLBACK|NOW)\b"#)

/// The unit a rate is quoted in: `PER PT`, or `7.12/PT` where the label prints them on one line.
private let UNIT_WORD = Rx(#"(?:PER\s+|/\s?)(FL\.?\s?OZ|[A-Z]{1,3})(?![A-Z])"#)

/// Chips and shelf furniture that are never the product name: SNAP, FAC, CAP, bin numbers.
private let NOT_NAME = Rx(#"\b(SNAP|FAC|CAP)\b"#)

/// A pack size printed beside the product name: `17 OZ`, `500 ML`, `1.5 L`. Longest unit first, so
/// `1 GAL` is a gallon rather than a gram followed by nonsense.
private let PACK = Rx(#"(?<![\d.])([0-9]{1,4}(?:[.,][0-9]+)?)\s?(FL\.?\s?OZ|GAL|LBS?|KG|MG|ML|QT|PT|CT|OZ|G|L)(?![A-Z])"#)

private let WHITESPACE_RUN = Rx(#"\s+"#)

/// Reads a price tag from the lines a camera made of it.
///
/// Three decisions, each with a reason a shopper would recognise:
/// - the **product name** is the first line that isn't a price label, money figure, bare number,
///   SNAP chip, or FAC/CAP shelf furniture;
/// - the **price** is the biggest figure that is not part of the rate block, because that is the
///   number printed largest on the shelf edge;
/// - the **pack** is only taken when the label spells out a unit the app knows, because a size it
///   misreads would quietly change the rate on every screen;
/// - the **rate** is read and used: most tags print the price and the rate for it but never the
///   size, and dividing one by the other states the size, so the rate survives the save instead of
///   being shown once and lost.
///
/// Nil when there is no price at all: "nothing readable" is better than a guess.
public func readShelfTag(_ lines: [TagLine]) -> ShelfTag? {
    if lines.isEmpty { return nil }
    let tagLines = joinSplitPrices(lines)
    let upper = tagLines.map { $0.text.uppercased() }
    // Marks are stripped from `bare` one for one, so an offset found on `upper` is the same
    // offset here; the spaced form is read from the line that still has the marks.
    let bare = upper.map { MONEY_MARK.replace(in: $0, with: " ") }

    // Every figure on the label, and where it sits: a narrow tag can come back as one line
    // holding the price and the rate, so the words in front of a figure are what tell them apart.
    var figures: [Figure] = []
    for i in bare.indices {
        var lineFigures: [Figure] = []
        for match in MONEY.allMatches(in: bare[i]) {
            if let value = Double(group(bare[i], match, 1).replacingOccurrences(of: ",", with: ".")) {
                lineFigures.append(Figure(line: i, price: value, height: tagLines[i].height, at: match.range.location))
            }
        }
        for match in spacedCents(in: upper[i]) {
            let value = Double("\(group(upper[i], match, 2)).\(group(upper[i], match, 3))")
            if let value {
                lineFigures.append(Figure(line: i, price: value, height: tagLines[i].height, at: match.range.location))
            }
        }
        // A bare number read from the Walmart tag's large stylised price digits: "288" is $2.88.
        // Only a 3-4 digit number alone on its line counts — "FAC 2 CAP 10 2053" has words.
        let trimmedBare = bare[i].trimmingCharacters(in: .whitespacesAndNewlines)
        if BARE_PRICE.fullMatch(trimmedBare) {
            let digits = group(trimmedBare, BARE_PRICE.firstMatch(in: trimmedBare)!, 1)
            if let value = Double("\(digits.dropLast(2)).\(digits.suffix(2))") {
                lineFigures.append(Figure(line: i, price: value, height: tagLines[i].height, at: 0))
            }
        }
        figures.append(contentsOf: lineFigures.sorted { $0.at < $1.at })
    }
    if figures.isEmpty { return nil }

    func isRate(_ figure: Figure) -> Bool {
        let line = upper[figure.line]
        // The offset belongs to the line the currency marks were stripped from, so the words in
        // front of the figure are read from that same line, not the raw one.
        let before = (bare[figure.line] as NSString).substring(to: figure.at)
        if RATE_BEFORE.containsMatch(in: before) { return true }
        // The label often prints the words in the block and the number under them, so a lone figure
        // beneath "UNIT PRICE" is the rate as well. Every figure counts here, decimal point or
        // not: counting only the ones with a point let a spaced `$7 12` through as a retail price.
        let above = figure.line > 0 ? upper[figure.line - 1] : ""
        return !PRICE_LINE.containsMatch(in: line)
            && RATE_LINE.containsMatch(in: above)
            && figures.filter { $0.line == figure.line }.count == 1
    }

    // "UNIT PRICE $7.12 PER PT" prices a pint, not the bottle on the shelf: a rate is never the
    // price someone pays. If the only figure on the tag is a rate — the camera caught the unit
    // price but not the retail price — there is no retail price to offer, not a fallback to
    // the rate.
    let nonRateFigures = figures.filter { !isRate($0) }
    let named = nonRateFigures.filter { figure in
        PRICE_LINE.containsMatch(in: upper[figure.line])
            || (figure.line > 0 && PRICE_LINE.containsMatch(in: upper[figure.line - 1]))
    }
    let candidates = named.isEmpty ? nonRateFigures : named
    // Kotlin's maxByOrNull keeps the first of equal maxima; max(by:) in Swift keeps the last, so
    // the first is found by hand to keep the ports agreeing.
    var best: Figure? = candidates.first
    for candidate in candidates.dropFirst() where candidate.height > best!.height { best = candidate }
    guard let best else { return nil }

    let ratePrice = figures.first(where: isRate)
    let joinedUpper = upper.joined(separator: " ")
    let unit = UNIT_WORD.firstMatch(in: joinedUpper).map { group(joinedUpper, $0, 1) }
    let rate: UnitPrice?
    if let ratePrice, let unit {
        rate = unitPriceOf(price: ratePrice.price, priceUnit: unit.lowercased())
    } else {
        rate = nil
    }

    // A pack size lives beside the name, not on a price or rate line, and only counts when the
    // app can parse it: "CAP 8" is a shelf capacity, not eight of anything.
    var printedPack: String? = nil
    packLoop: for i in bare.indices {
        if MONEY.containsMatch(in: bare[i])
            || !spacedCents(in: upper[i]).isEmpty
            || RATE_LINE.containsMatch(in: upper[i]) {
            continue
        }
        guard let found = PACK.firstMatch(in: bare[i]) else { continue }
        let amount = group(bare[i], found, 1).replacingOccurrences(of: ",", with: ".")
        let rawName = group(bare[i], found, 2).lowercased()
            .replacingOccurrences(of: ".", with: " ")
        let name = WHITESPACE_RUN.replace(in: rawName, with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate = "\(amount) \(name)"
        if parsePriceBasis(candidate) != nil {
            printedPack = candidate
            break packLoop
        }
    }

    // A tag that prints no size still states one: the photograph this parser was written from
    // says "$7.52" and "$7.12 PER PT" and nothing about the bottle, and those two figures divide
    // to 1.056 pt. Keeping it is what lets the row carry the label's unit price rather than only
    // the figure on the shelf edge.
    let pack = printedPack ?? packFromRate(price: best.price, rate: rate)

    // The product name: the first line that isn't a price label, money figure, bare number,
    // SNAP chip, or FAC/CAP shelf furniture.
    var productName: String? = nil
    nameLoop: for i in tagLines.indices {
        let text = tagLines[i].text.trimmingCharacters(in: .whitespacesAndNewlines)
        let upperText = upper[i]
        if text.isEmpty { continue }
        if MONEY.containsMatch(in: bare[i]) || !spacedCents(in: upper[i]).isEmpty { continue }
        if PRICE_LINE.containsMatch(in: upperText) || RATE_LINE.containsMatch(in: upperText) { continue }
        if NOT_NAME.containsMatch(in: upperText) { continue }
        if (upperText as NSString).length <= 2 { continue }
        if upperText.allSatisfy({ $0.isNumber || $0.isWhitespace }) { continue }
        productName = text
        break nameLoop
    }

    return ShelfTag(productName: productName, price: best.price, pack: pack, rate: rate)
}

/// The size a tag's two figures imply: $7.52 at $7.12 a pint is 1.056 pt of olive oil.
///
/// Three decimals because that is what it takes for the rate the app derives from the pack to
/// land back on the cents the label printed; a size that would not is a misread, and none is
/// offered.
private func packFromRate(price: Double, rate: UnitPrice?) -> String? {
    guard let per = rate?.per else { return nil }
    if price <= 0 || per <= 0 { return nil }
    let size = (price / per * 1000).rounded() / 1000
    if size < 0.05 || size > 1000 { return nil }
    let back = (price / size * 100).rounded() / 100
    if back != (per * 100).rounded() / 100 { return nil }
    let amount: String
    if size.truncatingRemainder(dividingBy: 1) == 0 {
        amount = String(Int64(size))
    } else {
        let formatted = String(format: "%.3f", locale: Locale(identifier: "en_US_POSIX"), size)
        amount = trimEnd(trimEnd(formatted, "0"), ".")
    }
    return "\(amount) \(rate!.label)"
}

/// The spaced-out price on one line, when something on that line says the pair is money: either
/// the mark in front of it, or the words (`RETAIL PRICE 7 52`) when the camera dropped the mark.
private func spacedCents(in line: String) -> [NSTextCheckingResult] {
    SPACED_MONEY.allMatches(in: line).filter { match in
        groupParticipated(match, 1) || PRICE_LINE.containsMatch(in: line)
    }
}

/// The label joined back up where recognition split it along the price's own printing: raised
/// cents come back as their own line (`$7`, then `52`), or with a space after the point (`7. 52`).
///
/// Only a marked figure is joined, so `FAC 1 CAP 8` and the `0302` under it stay two numbers.
private func joinSplitPrices(_ lines: [TagLine]) -> [TagLine] {
    var joined: [TagLine] = []
    var i = 0
    while i < lines.count {
        let text = lines[i].text.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let cents: String? = i + 1 < lines.count
            ? lines[i + 1].text.trimmingCharacters(in: .whitespacesAndNewlines)
            : nil
        if OPEN_PRICE.containsMatch(in: text), let cents, CENTS_ONLY.fullMatch(cents) {
            let glue = cents.hasPrefix(".") || cents.hasPrefix(",") ? "" : " "
            joined.append(TagLine(
                trimEndWhitespace(lines[i].text) + glue + cents,
                height: Swift.max(lines[i].height, lines[i + 1].height)
            ))
            i += 2
        } else {
            joined.append(lines[i])
            i += 1
        }
    }
    return joined.map { line in
        TagLine(SPLIT_POINT.replace(in: line.text, with: "$1."), height: line.height)
    }
}
