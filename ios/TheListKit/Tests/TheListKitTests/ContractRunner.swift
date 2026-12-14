import Foundation
@testable import TheListKit

/// Runs one contract case against the real domain — no mocks, no reimplementation.
struct ContractRunner {

    /// Every op this port implements. A contract case using anything else must fail loudly, so a
    /// new rule cannot be added on Android and silently skipped here.
    static let implementedOps: Set<String> = [
        "enum.vocabulary",
        "Pricing.parsePriceBasis", "Pricing.priceIn", "Pricing.unitPriceOf",
        "Pricing.splitPerField", "Pricing.composePerField",
        "Pricing.unitGroups", "Pricing.comparisonUnits", "Pricing.perFieldHint",
        "MeasureSystem.fromStored", "Pricing.historyKey", "Pricing.normaliseCurrency",
        "PriceText.formatPriceField", "PriceText.parsePriceField", "PriceText.priceWithUnit",
        "PriceMatch.compareOffers", "PriceMatch.bestPerStore",
        "ShelfTag.read",
    ]

    /// Areas whose disappearance would leave a hole in the contract.
    static let requiredOps: [String] = [
        "enum.vocabulary", "Pricing.parsePriceBasis", "Pricing.priceIn", "Pricing.unitPriceOf",
        "PriceMatch.compareOffers", "PriceMatch.bestPerStore", "ShelfTag.read",
    ]

    func run(_ contractCase: [String: Any]) -> [String] {
        var problems: [String] = []

        func eq<T: Equatable>(_ what: String, _ expected: T?, _ actual: T?) {
            if expected != actual {
                problems.append("\(what): expected <\(Self.describe(expected))> but was <\(Self.describe(actual))>")
            }
        }

        func near(_ what: String, _ expected: Double?, _ actual: Double?) {
            switch (expected, actual) {
            case (nil, nil):
                return
            case let (e?, a?) where abs(e - a) <= 1e-6:
                return
            default:
                problems.append("\(what): expected <\(Self.describe(expected))> but was <\(Self.describe(actual))>")
            }
        }

        func fail(_ message: String) { problems.append(message) }

        func basis(_ text: String?) -> PriceBasis? { text.flatMap { parsePriceBasis($0) } }

        let op = contractCase["op"] as? String ?? ""
        let input = contractCase["in"] as? [String: Any] ?? [:]
        // JSON null and an absent key both mean "expect nothing" — the same nil either way.
        let expect = contractCase["expect"] as? [String: Any]

        switch op {

        case "enum.vocabulary":
            switch input.string("name") ?? "" {
            case "Measure":
                eq("values", expect?.strings("values"), Measure.allCases.map { $0.rawValue })
            case "Cheaper":
                eq("values", expect?.strings("values"), Cheaper.allCases.map { $0.rawValue })
            case "MeasureSystem":
                eq("values", expect?.strings("values"), MeasureSystem.allCases.map { $0.rawValue })
                let stored = expect?.object("stored") ?? [:]
                for key in stored.keys.sorted() {
                    let system = MeasureSystem(rawValue: key)
                    eq("stored.\(key)", stored.string(key), system?.stored)
                }
            default:
                fail("unknown enum '\(input.string("name") ?? "")'")
            }

        case "Pricing.parsePriceBasis":
            let parsed = parsePriceBasis(input.string("text"))
            guard let parsed else {
                if expect != nil { fail("basis: expected <\(String(describing: expect))> but was nil") }
                break
            }
            guard let expect else {
                fail("basis: expected nil but was <\(parsed)>")
                break
            }
            eq("measure", expect.string("measure"), parsed.measure.rawValue)
            eq("unit", expect.string("unit"), parsed.unit)
            near("factor", expect.double("factor"), parsed.factor)
            near("quantity", expect.double("quantity"), parsed.quantity)
            eq("label", expect.string("label"), parsed.label)

        case "Pricing.priceIn":
            let converted = priceIn(
                price: input.double("price") ?? 0,
                from: basis(input.string("from")),
                to: basis(input.string("to"))
            )
            if expect == nil {
                eq("price", nil, converted)
            } else {
                near("price", expect?.double("price"), converted)
            }

        case "Pricing.unitPriceOf":
            let one = unitPriceOf(price: input.double("price"), priceUnit: input.string("per"))
            if expect == nil {
                eq("unitPrice", nil, one)
            } else {
                near("per", expect?.double("per"), one?.per)
                eq("label", expect?.string("label"), one?.label)
            }

        case "Pricing.splitPerField":
            let (amount, unit) = splitPerField(input.string("text"))
            eq("amount", expect?.string("amount"), amount)
            eq("unit", expect?.string("unit"), unit)

        case "Pricing.composePerField":
            eq("text", expect?.string("text"),
               composePerField(quantity: input.string("amount") ?? "", unit: input.string("unit") ?? ""))

        case "Pricing.unitGroups":
            let system = MeasureSystem(rawValue: input.string("system") ?? "") ?? .Imperial
            let groups = unitGroups(system)
            let expected = expect?.objects("groups") ?? []
            eq("group count", expected.count, groups.count)
            for (raw, group) in zip(expected, groups) {
                eq("key", raw.string("key"), group.key)
                eq("units \(group.key)", raw.strings("units"), group.units)
            }

        case "Pricing.comparisonUnits":
            let system = MeasureSystem(rawValue: input.string("system") ?? "") ?? .Imperial
            eq("units", expect?.strings("units"), comparisonUnits(system))

        case "Pricing.perFieldHint":
            let system = MeasureSystem(rawValue: input.string("system") ?? "") ?? .Imperial
            eq("hint", expect?.string("hint"), perFieldHint(system))

        case "MeasureSystem.fromStored":
            eq("system", expect?.string("system"), MeasureSystem.fromStored(input.string("stored")).rawValue)

        case "Pricing.historyKey":
            eq("key", expect?.string("key"),
               historyKey(productKey: input.string("productKey") ?? "", variant: input.string("variant")))

        case "Pricing.normaliseCurrency":
            eq("symbol", expect?.string("symbol"), normaliseCurrency(input.string("text")))

        case "PriceText.formatPriceField":
            eq("text", expect?.string("text"), formatPriceField(input.double("value")))

        case "PriceText.parsePriceField":
            let parsed = parsePriceField(input.string("text") ?? "")
            if expect == nil {
                eq("value", nil, parsed)
            } else {
                near("value", expect?.double("value"), parsed)
            }

        case "PriceText.priceWithUnit":
            eq("text", expect?.string("text"),
               priceWithUnit(price: input.string("price") ?? "", unit: input.string("unit")))

        case "PriceMatch.compareOffers":
            let duel = compareOffers(
                herePrice: input.double("herePrice") ?? 0,
                hereBasis: basis(input.string("herePer")),
                otherPrice: input.double("otherPrice") ?? 0,
                otherBasis: basis(input.string("otherPer"))
            )
            if expect == nil {
                eq("duel", nil, duel)
            } else {
                eq("cheaper", expect?.string("cheaper"), duel?.cheaper.rawValue)
                near("difference", expect?.double("difference"), duel?.difference)
                near("herePer", expect?.double("herePer"), duel?.herePer)
                near("otherPer", expect?.double("otherPer"), duel?.otherPer)
            }

        case "PriceMatch.bestPerStore":
            let points = (input.objects("points") ?? []).map { raw in
                PricePoint(
                    purchasedAt: raw.long("at") ?? 0,
                    unitPrice: raw.double("unitPrice") ?? 0,
                    storeName: raw.string("store") ?? "",
                    basis: basis(raw.string("per"))
                )
            }
            let best = bestPerStore(points, basis(input.string("basis")))
            let expected = expect?.objects("stores") ?? []
            if expected.count != best.count {
                fail("stores: expected \(expected.count) stores but was \(best.count)")
            }
            for (raw, store) in zip(expected, best) {
                eq("store", raw.string("store"), store.store)
                near("price", raw.double("price"), store.price)
                eq("at", raw.long("at"), store.at)
                eq("purchases", raw.int("purchases") ?? 0, store.purchases)
                eq("cheapest", raw.bool("cheapest") ?? false, store.cheapest)
            }

        case "ShelfTag.read":
            let lines = (input.objects("lines") ?? []).map { raw in
                TagLine(raw.string("text") ?? "", height: raw.int("height") ?? 0)
            }
            let tag = readShelfTag(lines)
            guard let tag else {
                if expect != nil { fail("tag: expected <\(String(describing: expect))> but was nil") }
                break
            }
            guard let expect else {
                fail("tag: expected nil but was <\(tag)>")
                break
            }
            eq("productName", expect.string("productName"), tag.productName)
            near("price", expect.double("price"), tag.price)
            eq("pack", expect.string("pack"), tag.pack)
            if let rateRaw = expect.object("rate") {
                near("rate.per", rateRaw.double("per"), tag.rate?.per)
                eq("rate.label", rateRaw.string("label"), tag.rate?.label)
            } else {
                eq("rate", nil, tag.rate)
            }

        default:
            fail("unimplemented op '\(op)'")
        }

        return problems
    }

    private static func describe<T>(_ value: T?) -> String {
        switch value {
        case .none: return "nil"
        case .some(let value): return String(describing: value)
        }
    }
}
