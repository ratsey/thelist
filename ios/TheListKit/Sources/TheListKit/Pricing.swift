import Foundation

/// What a price is measured against: one item, a weight, a volume, the length of the thing itself
/// (a roll of tape sold by the yard), or something unclassifiable.
public enum Measure: String, CaseIterable, Equatable {
    case count = "COUNT"
    case weight = "WEIGHT"
    case volume = "VOLUME"
    case length = "LENGTH"
    case other = "OTHER"
}

/// What a price is per: "each", "lb", "100 g", "L".
///
/// A price on its own is money without a meaning — $2.99 of what? — so every recorded price
/// carries one of these, and the only fair comparison is between two of them measuring the same
/// thing. `factor` is how many base units one `unit` is (grams, millilitres, or one item), which
/// makes $/lb and $/kg comparable and keeps a pound from ever being compared with a litre.
public struct PriceBasis: Equatable {
    public let measure: Measure
    /// The unit as written, canonicalised: "lb", "g", "ml", "each"; the raw text when unknown.
    public let unit: String
    public let factor: Double
    /// How many `unit` the price is for: 1 for "$2.99/lb", 100 for "$3.00/100 g".
    public let quantity: Double

    public init(measure: Measure, unit: String, factor: Double, quantity: Double = 1.0) {
        self.measure = measure
        self.unit = unit
        self.factor = factor
        self.quantity = quantity
    }

    /// Money per gram, per millilitre or per item — the common ground two prices can meet on.
    public func unitRate(price: Double) -> Double? {
        let scale = factor * quantity
        return scale > 0 ? price / scale : nil
    }

    /// `price` restated in `other`'s unit, or nil when they are not measuring the same thing.
    public func convert(price: Double, to other: PriceBasis) -> Double? {
        if measure != other.measure { return nil }
        // Unknown units are only comparable with themselves: "punnet" is not "each".
        if measure == .other && other.unit != unit { return nil }
        guard let rate = unitRate(price: price) else { return nil }
        return rate * other.factor * other.quantity
    }

    /// "lb", or "100 g" when the price is for more than one of them.
    ///
    /// A count says the number once: "$8.12/60", not "$8.12/60 count", because the figure is the
    /// count. A named pack keeps its noun — "$3.00/30 pods" is not "$3.00/30".
    public var label: String {
        // Every countable thing is the same thing: "each", "unit", "count", "item" and "pc"
        // are one apiece, so they all read as "each" rather than as four kinds of price.
        if measure == .count && quantity == 1.0 { return "each" }
        if quantity == 1.0 { return unit }
        if measure == .count && unit == COUNT_UNIT { return formatQuantity(quantity) }
        return "\(formatQuantity(quantity)) \(unit)"
    }
}

/// `price` restated from `from` into `to`, or nil when the two cannot honestly be compared.
public func priceIn(price: Double, from: PriceBasis?, to: PriceBasis?) -> Double? {
    if from == nil && to == nil { return price }
    if from == nil || to == nil { return nil }
    return from!.convert(price: price, to: to!)
}

/// The identity of a price history: one product, one type. Whole milk and semi skimmed are two
/// histories, because their prices are two prices.
public func historyKey(productKey: String, variant: String?) -> String {
    let trimmed = (variant ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return trimmed.isEmpty ? productKey : "\(productKey)|\(trimmed)"
}

/// Base units per unit of measure: grams, millilitres, or items.
private let UNITS: [String: (Measure, Double)] = {
    var units: [String: (Measure, Double)] = [:]
    func put(_ names: [String], _ measure: Measure, _ factor: Double) {
        names.forEach { units[$0] = (measure, factor) }
    }
    // Anything sold as a countable pack: pods, tablets, sheets, washes. Each is a count of one,
    // which is what makes "$0.30/pod", "$0.30/count" and "$0.30/each" the same price.
    put(["each", "ea", "unit", "units", "item", "items", "pc", "pcs", "piece", "pieces",
         "count", "counts", "ct", "cts", "pod", "pods", "tablet", "tablets",
         "capsule", "capsules", "sheet", "sheets", "roll", "rolls", "load", "loads",
         "wash", "washes"], .count, 1.0)
    put(["g", "gram", "grams"], .weight, 1.0)
    put(["mg", "milligram", "milligrams"], .weight, 0.001)
    put(["kg", "kilo", "kilos", "kilogram", "kilograms"], .weight, 1000.0)
    put(["lb", "lbs", "pound", "pounds"], .weight, 453.59237)
    put(["oz", "ounce", "ounces"], .weight, 28.349523125)
    put(["ml", "millilitre", "millilitres", "milliliter", "milliliters"], .volume, 1.0)
    put(["cl"], .volume, 10.0)
    put(["l", "litre", "litres", "liter", "liters"], .volume, 1000.0)
    put(["fl oz", "floz", "fl. oz"], .volume, 29.5735295625)
    put(["pt", "pint", "pints"], .volume, 473.176473)
    put(["qt", "quart", "quarts"], .volume, 946.352946)
    put(["gal", "gallon", "gallons"], .volume, 3785.411784)
    // The length of the thing, in millimetres: tape by the yard, cable by the metre, ribbon by
    // the foot. A roll is bought for how long it is, which is why this is not a distance.
    put(["mm", "millimetre", "millimetres", "millimeter", "millimeters"], .length, 1.0)
    put(["cm", "centimetre", "centimetres", "centimeter", "centimeters"], .length, 10.0)
    put(["m", "metre", "metres", "meter", "meters"], .length, 1000.0)
    put(["km", "kilometre", "kilometres", "kilometer", "kilometers"], .length, 1_000_000.0)
    put(["in", "inch", "inches"], .length, 25.4)
    put(["ft", "foot", "feet"], .length, 304.8)
    put(["yd", "yard", "yards"], .length, 914.4)
    put(["mi", "mile", "miles"], .length, 1_609_344.0)
    return units
}()

private let BASIS_TEXT = Rx(#"^([0-9]+(?:[.,][0-9]+)?)?\s*(.+)$"#)

/// A number on its own, with no unit word after it: "60".
private let BARE_COUNT = Rx(#"[0-9]+(?:[.,][0-9]+)?"#)

/// The canonical unit a bare number means, and the one word worth leaving out.
let COUNT_UNIT = "count"

/// Reads what a price is per out of the free text typed in the "Per" field: "lb", "per lb",
/// "each", "100 g", "fl oz". Nil means the price is just money, which is honest: it cannot be
/// compared with anything until it says what it is for.
public func parsePriceBasis(_ text: String?) -> PriceBasis? {
    var cleaned = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if cleaned.hasPrefix("per") { cleaned = String(cleaned.dropFirst(3)) }
    cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty { return nil }

    // "60" is "per 60 of them". Without this the digits were read as a quantity followed by a
    // unit — "6" of "0" — so "$8.12/60" and "$6/6" landed in two unknown measures that could
    // never be compared, which is the one thing the number was there to make possible.
    if BARE_COUNT.fullMatch(cleaned) {
        guard let quantity = Double(cleaned.replacingOccurrences(of: ",", with: ".")),
              quantity > 0 else { return nil }
        return PriceBasis(measure: .count, unit: COUNT_UNIT, factor: 1.0, quantity: quantity)
    }

    guard let match = BASIS_TEXT.firstMatch(in: cleaned) else { return nil }
    let rawQuantity = group(cleaned, match, 1)
    let quantity: Double = {
        guard !rawQuantity.isEmpty,
              let q = Double(rawQuantity.replacingOccurrences(of: ",", with: ".")), q > 0
        else { return 1.0 }
        return q
    }()
    let unit = group(cleaned, match, 2).trimmingCharacters(in: .whitespaces)
    if unit.isEmpty { return nil }
    let singular = unit.hasSuffix("s") ? String(unit.dropLast()) : unit
    let known = UNITS[unit] ?? UNITS[singular]
    if let known {
        let canonical = singular.isEmpty ? unit : singular
        return PriceBasis(measure: known.0, unit: canonical, factor: known.1, quantity: quantity)
    }
    // Something the app has never heard of: kept, shown, and only ever compared with itself.
    return PriceBasis(measure: .other, unit: unit, factor: 1.0, quantity: quantity)
}

func formatQuantity(_ value: Double) -> String {
    value.truncatingRemainder(dividingBy: 1) == 0 ? String(Int64(value)) : String(value)
}

/// Which set of measures the app offers. It changes what is *suggested* for comparison, never
/// what was already typed: a price recorded in ounces stays an ounce price, it just stops being
/// the natural thing to switch to.
public enum MeasureSystem: String, CaseIterable, Equatable {
    case Metric
    case Imperial

    /// The value as stored in settings — lowercased, as the sync payload writes it.
    public var stored: String { rawValue.lowercased() }

    /// Unreadable or absent settings fall back to imperial, which matches "$" as the default.
    public static func fromStored(_ value: String?) -> MeasureSystem {
        allCases.first { $0.stored == value } ?? .Imperial
    }
}

/// One of what a price buys, and what that one costs: the form two offers can be compared in.
public struct UnitPrice: Equatable {
    public let per: Double
    public let label: String

    public init(per: Double, label: String) {
        self.per = per
        self.label = label
    }
}

/// `price` restated as the price of a single unit, or nil when it does not say what it is for.
///
/// "$3.00 for 3 lb" is "$1.00/lb", and "$8.12 for 60" is 14 cents each: the number you can hold
/// against the next shop's offer. Nil when the price is bare money, because money with no unit has
/// no rate to state.
public func unitPriceOf(price: Double?, priceUnit: String?) -> UnitPrice? {
    guard let price else { return nil }
    guard let basis = parsePriceBasis(priceUnit) else { return nil }
    guard let per = priceIn(
        price: price,
        from: basis,
        to: PriceBasis(measure: basis.measure, unit: basis.unit, factor: basis.factor)
    ) else { return nil }
    let label = basis.measure == .count ? "each" : basis.unit
    return UnitPrice(per: per, label: label)
}

/// A stored per-field, split into the amount and the unit, for the field and the chips.
///
/// "3 lb" is how much and of what — two things a chip row and a number box can each own — and
/// "60" is a count of sixty, which is why the unit comes back as "count" rather than nothing.
public func splitPerField(_ text: String?) -> (amount: String, unit: String) {
    let raw = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.isEmpty { return ("", "") }
    guard let basis = parsePriceBasis(raw) else { return ("", raw) }
    let quantity = basis.quantity == 1.0 ? "" : formatQuantity(basis.quantity)
    return (quantity, basis.unit)
}

/// The per-field a chip row and an amount build: "3 lb", "60" for a plain count, "punnet".
///
/// A count is stored as its number alone because that is how it is read and how it prints — the
/// word "count" would only repeat the figure.
public func composePerField(quantity: String, unit: String) -> String {
    let amount = quantity.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = unit.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty { return amount }
    if name.caseInsensitiveCompare(COUNT_UNIT) == .orderedSame && !amount.isEmpty { return amount }
    if amount.isEmpty { return name }
    return "\(amount) \(name)"
}

/// Units worth offering, grouped by the kind of thing they measure.
public struct UnitGroup: Equatable {
    public let key: String
    public let units: [String]

    public init(key: String, units: [String]) {
        self.key = key
        self.units = units
    }
}

/// Every unit, in both systems at once, grouped by what it measures.
///
/// An American shopper thinks in pounds and buys in kilos: the deli sells by the ounce while the
/// label says grams, and a foreign aisle quotes litres beside quarts. So both systems are always
/// on offer, and `system` only decides which comes first inside a group — the order you reach
/// for, not a limit on what exists.
public func unitGroups(_ system: MeasureSystem) -> [UnitGroup] {
    let metricFirst = system == .Metric
    return [
        UnitGroup(key: "each", units: ["each", "count"]),
        UnitGroup(key: "weight", units: metricFirst ? ["g", "kg", "oz", "lb"] : ["oz", "lb", "g", "kg"]),
        // The gallon sits with the fl oz — a jug of milk is bought by either.
        UnitGroup(key: "volume", units: metricFirst ? ["ml", "L", "fl oz", "gal"] : ["fl oz", "gal", "ml", "L"]),
        UnitGroup(key: "length", units: metricFirst ? ["cm", "m", "in", "ft", "yd"] : ["in", "ft", "yd", "cm", "m"]),
    ]
}

/// The units offered for comparison in a measurement system, counting always included — both
/// systems flattened, since a price quoted in kilograms has to meet one quoted in pounds.
public func comparisonUnits(_ system: MeasureSystem) -> [String] {
    unitGroups(system).flatMap { $0.units }
}

/// The hint in the "Per" field, in the units the app is set to speak.
public func perFieldHint(_ system: MeasureSystem) -> String {
    switch system {
    case .Metric: return "kg, 100 g, ml, count, m"
    case .Imperial: return "lb, 10 oz, fl oz, count, yd"
    }
}

/// A currency symbol as typed: trimmed, at most three characters, "$" when nothing is left.
public func normaliseCurrency(_ text: String?) -> String {
    let trimmed = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let taken = String(trimmed.prefix(3))
    return taken.isEmpty ? "$" : taken
}
