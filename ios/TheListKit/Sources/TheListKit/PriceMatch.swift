import Foundation

/// A single price observation for the chart.
public struct PricePoint: Equatable {
    public let purchasedAt: Int64
    public let unitPrice: Double
    public let storeName: String
    public let basis: PriceBasis?

    public init(purchasedAt: Int64, unitPrice: Double, storeName: String, basis: PriceBasis? = nil) {
        self.purchasedAt = purchasedAt
        self.unitPrice = unitPrice
        self.storeName = storeName
        self.basis = basis
    }
}

/// One shop's best price for a product, restated in whatever unit is being compared.
public struct StorePrice: Equatable {
    public let store: String
    public let price: Double
    /// When that best price was paid, so an old price can be judged as old.
    public let at: Int64
    public let purchases: Int
    public let cheapest: Bool

    public init(store: String, price: Double, at: Int64, purchases: Int, cheapest: Bool = false) {
        self.store = store
        self.price = price
        self.at = at
        self.purchases = purchases
        self.cheapest = cheapest
    }
}

/// The lowest price seen for a product at each shop, cheapest first.
///
/// Prices that are not per the same thing cannot answer the question — a kilo that looks cheaper
/// than a pound is not cheaper — so anything that will not convert into `basis` is left out
/// rather than compared as a raw number.
public func bestPerStore(_ points: [PricePoint], _ basis: PriceBasis?) -> [StorePrice] {
    var byStore: [String: [(price: Double, at: Int64)]] = [:]
    for point in points {
        guard let price = priceIn(price: point.unitPrice, from: point.basis, to: basis) else { continue }
        byStore[point.storeName, default: []].append((price, point.purchasedAt))
    }

    var stores: [StorePrice] = byStore.map { store, seen in
        // Kotlin's minBy keeps the first of equal minima; min(by:) in Swift keeps the last,
        // so the first is found by hand to keep the ports agreeing.
        var best = seen[0]
        for candidate in seen.dropFirst() where candidate.price < best.price { best = candidate }
        return StorePrice(store: store, price: best.price, at: best.at, purchases: seen.count)
    }
    stores.sort {
        $0.price != $1.price ? $0.price < $1.price : $0.store < $1.store
    }
    return stores.enumerated().map { index, store in
        StorePrice(store: store.store, price: store.price, at: store.at,
                   purchases: store.purchases, cheapest: index == 0)
    }
}

/// Which of two offers wins, once both are money for the same amount of the same thing.
public enum Cheaper: String, CaseIterable, Equatable {
    case here = "HERE"
    case other = "OTHER"
    case same = "SAME"
}

/// The result of putting two offers side by side: `herePer` and `otherPer` are both in
/// `Cheaper`'s terms — money for the `here` offer's unit — so they can be read against each other.
public struct OfferDuel: Equatable {
    public let cheaper: Cheaper
    /// How much cheaper, as a fraction of the dearer offer: 0.13 is 13% less.
    public let difference: Double
    public let herePer: Double
    public let otherPer: Double

    public init(cheaper: Cheaper, difference: Double, herePer: Double, otherPer: Double) {
        self.cheaper = cheaper
        self.difference = difference
        self.herePer = herePer
        self.otherPer = otherPer
    }
}

/// Two prices, each with what it is for, judged against each other.
///
/// The second offer is restated into the first one's unit, which is the only way "$12.99 for 30"
/// and "$9.99 for 20" can be answered at all. Nil means the question cannot be asked: a pound and
/// an item are not the same thing, and pretending otherwise is worse than saying so.
public func compareOffers(
    herePrice: Double,
    hereBasis: PriceBasis?,
    otherPrice: Double,
    otherBasis: PriceBasis?
) -> OfferDuel? {
    if herePrice <= 0 || otherPrice <= 0 { return nil }
    guard let other = priceIn(price: otherPrice, from: otherBasis, to: hereBasis) else { return nil }
    if other <= 0 { return nil }

    // Half a percent is not a decision: two offers that far apart are the same price.
    let gap = abs(herePrice - other)
    let cheaper: Cheaper
    if gap < herePrice * 0.005 {
        cheaper = .same
    } else if herePrice < other {
        cheaper = .here
    } else {
        cheaper = .other
    }
    return OfferDuel(
        cheaper: cheaper,
        difference: cheaper == .same ? 0.0 : gap / Swift.max(herePrice, other),
        herePer: herePrice,
        otherPer: other
    )
}
