import Foundation

// The documented JSON encoding of the domain types (parity/README.md). Omitted fields take the
// documented defaults, and JSON null means nil: both read the same here, which is what lets a
// case state a null expectation as `null` and an omitted field as absent.

extension Dictionary where Key == String, Value == Any {

    /// The value, or nil for a missing key and for JSON null.
    func raw(_ key: String) -> Any? {
        guard let value = self[key], !(value is NSNull) else { return nil }
        return value
    }

    func object(_ key: String) -> [String: Any]? { raw(key) as? [String: Any] }

    func array(_ key: String) -> [Any]? { raw(key) as? [Any] }

    func string(_ key: String) -> String? { raw(key) as? String }

    func int(_ key: String) -> Int? { (raw(key) as? NSNumber)?.intValue }

    func double(_ key: String) -> Double? { (raw(key) as? NSNumber)?.doubleValue }

    func bool(_ key: String) -> Bool? { (raw(key) as? NSNumber)?.boolValue }

    func long(_ key: String) -> Int64? { (raw(key) as? NSNumber)?.int64Value }

    func strings(_ key: String) -> [String]? {
        array(key)?.compactMap { $0 as? String }
    }

    func objects(_ key: String) -> [[String: Any]]? {
        array(key)?.compactMap { $0 as? [String: Any] }
    }
}
