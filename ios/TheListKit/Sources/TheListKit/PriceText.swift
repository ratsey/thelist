import Foundation

/// The symbol prices are written in when no setting says otherwise.
public let DEFAULT_CURRENCY = "$"

/// A price as it should appear in a text field: `3.5` rather than `3.50`, and a whole number with
/// no decimal part at all, because typing over ".00" every time is friction for nothing.
public func formatPriceField(_ value: Double?) -> String {
    guard let value else { return "" }
    if value.truncatingRemainder(dividingBy: 1) == 0 { return String(Int64(value)) }
    return String(value)
}

/// `$1.25/lb`: a formatted price and what it is per. Without a unit it is just the price.
public func priceWithUnit(price: String, unit: String?) -> String {
    let trimmed = (unit ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? price : "\(price)/\(trimmed)"
}

/// A price typed by hand, or nil when it is not one.
///
/// Blank and nonsense both come back nil so callers can tell "nothing said" from "not a number"
/// by looking at the text itself: a comma is accepted as the decimal separator because half of
/// Europe types it that way, and a negative price is not a price.
public func parsePriceField(_ text: String) -> Double? {
    let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(of: ",", with: ".")
    if cleaned.isEmpty { return nil }
    guard let value = Double(cleaned), value >= 0 else { return nil }
    return value
}
