# parity/ — The List behaviour contract

`domain-cases.json` is behavioural truth in one file: the rules about **money and measures** —
what a price is per, how two prices meet, what a shop's best price is, and what a shelf label
says — expressed as input → expected output, decodable by any language.

- **Android** asserts every case in
  `app/src/test/java/com/ratsey/thelist/data/ParityFixturesTest.kt` (runs as part of
  `./gradlew testDebugUnitTest`).
- **An iOS implementation** must satisfy the same file with its own test target — a Swift adapter
  (`ios/TheListKit/Tests/TheListKitTests/ContractRunner.swift`) that mirrors the decoders and
  dispatch below.

This is deliberately stricter than README prose: if Android changes a rule, either the contract is
updated (a deliberate, reviewable decision) or the iOS port quietly diverges (caught later, after
a phone has data on it). One file, two implementations, zero quiet divergence.

## Adding a rule

1. Add a case to `domain-cases.json`.
2. `./gradlew testDebugUnitTest` fails until it passes — then the rule is in the contract and
   enforced forever.
3. Bump `version` only when the *format* changes, not when cases are added.

## Case format

```json
{ "id": "basis.bareCount", "op": "Pricing.parsePriceBasis", "in": { "text": "60" },
  "expect": { "measure": "COUNT", "unit": "count", "factor": 1.0, "quantity": 60.0, "label": "60" } }
```

- `id` — unique, stable; referenced in failure messages.
- `op` — names the domain function. The Android runner enumerates every op and **fails if a case
  uses an op it does not implement**, so a new case cannot be silently ignored.
- `in` — decoded with the **documented defaults** (omitted field = default), then run against the
  real implementation. No mocks, no reimplementation.
- `expect` — decoded the same way and compared **in full**, so a case states the complete expected
  result. Doubles are compared with a 1e-6 absolute tolerance.

## JSON encoding of the domain types

| Type | JSON | Omitted means |
|---|---|---|
| `PriceBasis` | `{"measure":"COUNT\|WEIGHT\|VOLUME\|LENGTH\|OTHER","unit":"lb","factor":453.59237,"quantity":1.0,"label":"lb"}` | quantity 1 · label derived |
| basis input | a **string** ("lb", "30 count", "1,5 kg") run through `parsePriceBasis`; `null` = no basis | — |
| `UnitPrice` | `{"per":1.0,"label":"lb"}` | — |
| `TagLine` | `{"text":"$7.52","height":88}` | height 0 |
| `ShelfTag` | `{"productName":str\|null,"price":7.52,"pack":str\|null,"rate":<UnitPrice>\|null}` | — |
| `PricePoint` | `{"at":1,"unitPrice":3.0,"store":"Tesco","per":"lb"\|null}` | basis none |
| `StorePrice` | `{"store":"Aldi","price":6.0,"at":2,"purchases":3,"cheapest":true}` | cheapest false |

Enum vocabularies are also pinned as cases (`op: "enum.vocabulary"`) so both implementations name
values identically: `Measure`, `Cheaper`, `MeasureSystem` (with its stored strings).

## What the contract does not cover yet (tracked, not hidden)

- **The shelf-tag *scanner*** — locking a read after repeated agreeing frames is a camera/OCR
  policy, not a parsing rule. The contract pins `readShelfTag` itself; the temporal consensus that
  decides when a parsed value is stable enough to show is mirrored in unit tests per platform
  until it can be stated as data.
- **Sync payloads and the item state machine** (shelf → to buy → basket) — sequence-shaped, and
  the relay protocol already has its own tests (`server/test/*.mjs`). Pin them if/when the iOS
  port grows a sync engine.
- **UI copy, layout, dialog flow** — platform-specific by design; the contract covers behaviour,
  not pixels.
