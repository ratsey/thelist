# ios/ — the Swift domain and the app to come

Two things will live here, kept apart on purpose:

| Path | What it is | Built by |
|---|---|---|
| `TheListKit/` | the domain, mirroring `app/src/main/java/com/ratsey/thelist/data/` — no UI, no camera, no platform APIs beyond Foundation's regex | `swift build` / `swift test` |
| `TheList/` | the SwiftUI app (shelf / to buy / basket, the price prompt, the shelf-tag scanner) — **not started yet** | XcodeGen + `xcodebuild` |

The point of the domain is not the code — it is the **contract**. `parity/domain-cases.json` is
behavioural truth, and both implementations assert the same cases:

| Platform | Runner | Command |
|---|---|---|
| Android | `app/src/test/java/com/ratsey/thelist/data/ParityFixturesTest.kt` | `./gradlew testDebugUnitTest` |
| iOS | `ios/TheListKit/Tests/TheListKitTests/ContractTests.swift` | `swift test` (from `ios/TheListKit`) |

If a rule changes on either side without the contract changing deliberately, that side's build
fails. `.github/workflows/ios.yml` runs this on `macos-15` for changes under `ios/` or `parity/`,
so the Swift side is exercised on every push without a Mac or an Apple account of our own.

## What the kit ports today

The money-and-labels rules, case for case with `domain-cases.json`:

- `Pricing` — what a price is per (`parsePriceBasis`), restating one basis into another
  (`priceIn`), the one implementation of unit-rate maths (`unitPriceOf`), the per-field
  split/compose the chips use, the unit groups both measure systems offer, history keys,
  currency.
- `PriceText` — a price as typed in a field, and `$1.25/lb`.
- `PriceMatch` — two offers judged (`compareOffers`, with the half-percent "same price" band) and
  a shop's best price (`bestPerStore`).
- `ShelfTag` — the label parser: retail price vs unit price vs shelf furniture, bare stylised
  digits, raised cents, the pack a rate implies, and the name line.

## Rules this package keeps

- **Mirror, don't innovate.** Every function exists because a contract case pins it; anything
  the contract does not cover is left out rather than invented.
- **An unimplemented op fails the build.** `ContractRunner` enumerates the ops it implements, so
  a new Android rule cannot be silently skipped here.
- **Tie-breaks follow Kotlin.** `minBy`/`maxByOrNull` keep the first of equal candidates and
  Swift's `min(by:)`/`max(by:)` keep the last, so the places that matter compare by hand.
- **Regex offsets are UTF-16 on an NSString**, which is what Java's string indices are, so the
  shelf-tag parser's `at` offsets mean the same thing on both platforms.

## Not yet ported (tracked, not hidden)

The scanner's temporal consensus (three agreeing price reads within 2.5s, two for name/pack),
the item state machine (shelf → to buy → basket), sync with the relay, the price-history chart,
and the camera itself (AVFoundation + Vision on iOS). The parser the scanner feeds is ported;
the policy that decides when a read is stable enough to show is not — see
`docs/ios-parity.md` for how each is sequenced.
