# iOS parity plan

Goal: an iOS The List with the same features and the same *behaviour* as the Android app — the
three tabs, the price you type as you shop, and the shelf-tag scanner — built with GitHub
Actions, because there is no Mac and no Apple Developer account.

> **Decisions (2026-12-14, Jens):** the iOS app targets **iPhones**. It is compiled in GitHub
> Actions and **sideloaded for testing only** — no App Store, no TestFlight, no publishing
> account exists, so nothing is built that depends on one. The process mirrors `ratsey/flashpro`
> (contract-first, XcodeGen-generated project, unsigned CI artifact for a sideloader to sign).

## The lock-in problem, solved as data

Two implementations of the same rules drift; prose READMEs do not stop it. So the deliverable
that makes "Android first, iOS for the phone in the pocket" honest is **`parity/domain-cases.json`**:

- The rules that decide money: what a price is per, how two prices meet, what a shop's best
  price is, what a shelf label says. 125 cases today.
- **Android asserts every case** (`ParityFixturesTest`, part of `./gradlew testDebugUnitTest`).
  A rule cannot change without the contract changing deliberately.
- **The iOS test target runs the same file** (`ios/TheListKit`, `swift test`) with its own Swift
  adapter. Parity is proven, not asserted in prose.
- `.github/workflows/ios.yml` runs both the contract on a macOS runner — the Swift side never
  needs a Mac of ours — and, when the app shell exists, will build an unsigned device IPA.

## Milestones

| Step | Work | Blocked by |
|---|---|---|
| O1 | Keep the contract green as Android evolves — **new rules ship in the contract in the same commit** | nothing — standing rule |
| O2 | Swift domain port, case-by-case from `parity/domain-cases.json` — **done: `ios/TheListKit`, all 125 cases pass in XCTest on `macos-15`** | nothing |
| O3 | SwiftUI app: three tabs (shelf / to buy / basket), add bar, swipe-to-move, the price prompt (when adding / at checkout / never), aisle-without-price, stores, settings | O2 |
| O4 | Camera shelf-tag scanner: AVFoundation capture + Vision text recognition feeding the ported parser, pills for recognised fields, temporal consensus locking (3 agreeing price reads within 2.5 s spanning ≥700 ms; 2 for name/pack within 250 ms), manual acceptance always available | O3, a physical iPhone |
| O5 | Sync with the relay (`server/`) — the protocol is already pinned by `server/test/*.mjs` on both sides of the wire | O3 |
| O6 | Sideloading loop: CI builds an unsigned device `.ipa`; AltStore/Sideloadly on the Windows PC re-signs it with a free Apple ID over USB (7-day provisioning, Developer Mode on). A paid account would unlock TestFlight — deliberately out of scope for now | O3 |

**No App Store, no TestFlight, no push, no IAP** is in any milestone: none of it is possible
without an Apple account, and nothing here is built to depend on it.

## What genuinely differs on iOS

- **The camera OCR engine is Vision, not ML Kit.** The parser (`readShelfTag`) is contracted, so
  the same lines in must give the same tag out; the *quality* of the lines each engine produces
  will differ and the scanner's consensus thresholds may need tuning per platform.
- **CoreBluetooth does not exist in the simulator** — and neither does a camera worth using:
  O4 needs a physical iPhone, which is also when the sideloading loop (O6) first runs for real.
- **No Room on iOS.** The persistence layer (SQLite via GRDB, or SwiftData) is an O3 decision;
  the sync payloads are already self-describing (`"v": 1` protocol from `server/`), so the wire
  format does not depend on it.
- **Self-update is an Android story.** The Android app ships APKs from GitHub Releases and
  installs them itself; an iOS sideload is re-signed by the PC, so updates mean re-sideload,
  not an in-app card.

## What the contract does not cover yet (tracked, not hidden)

- **The scanner's temporal consensus** — sequence-shaped, and per-camera; pinned per platform
  in unit tests until it can be stated as data.
- **The item state machine and sync engine** — the relay protocol has its own tests; pin them
  in the contract when the iOS port grows a sync engine.
- **UI copy, layout, dialog flow** — platform-specific by design.
