// swift-tools-version:5.9
import PackageDescription

// The iOS domain, ported from app/src/main/java/com/ratsey/thelist/data and held to the same
// contract (parity/domain-cases.json) the Android app asserts. No UI, no camera, no platform
// APIs beyond Foundation's regex: this target is the money-and-labels rules, so it can be built
// and tested on a macOS runner with no Mac, Apple account or device of our own.
let package = Package(
    name: "TheListKit",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "TheListKit", targets: ["TheListKit"]),
    ],
    targets: [
        .target(name: "TheListKit"),
        .testTarget(name: "TheListKitTests", dependencies: ["TheListKit"]),
    ]
)
