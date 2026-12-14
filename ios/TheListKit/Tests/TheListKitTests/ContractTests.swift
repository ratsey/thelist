import XCTest
@testable import TheListKit

/// Runs `parity/domain-cases.json` — the same behavioural contract the Android app asserts in
/// `ParityFixturesTest.kt` — against this Swift port of the domain.
///
/// One file, two implementations: a rule changed on either side either updates the contract
/// deliberately or fails here.
final class ContractTests: XCTestCase {

    // MARK: - the file

    /// The contract lives at the repo root, four directories above this test file
    /// (`ios/TheListKit/Tests/TheListKitTests/`), so it is found whatever the working directory.
    private static var contractURL: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // TheListKitTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // TheListKit
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // repository root
            .appendingPathComponent("parity/domain-cases.json")
    }

    private static func loadContract() throws -> [String: Any] {
        let url = contractURL
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            throw ContractError.missing("\(url.path): \(error)")
        }
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ContractError.malformed(url.path)
        }
        return root
    }

    private static func cases() throws -> [[String: Any]] {
        let root = try loadContract()
        guard let cases = root["cases"] as? [[String: Any]] else {
            throw ContractError.malformed("\(contractURL.path): no `cases` array")
        }
        return cases
    }

    // MARK: - the contract

    func testEveryCaseInTheContractPasses() throws {
        let cases = try Self.cases()
        let runner = ContractRunner()
        var failures: [String] = []

        for contractCase in cases {
            let id = contractCase["id"] as? String ?? "<case without an id>"
            let problems = runner.run(contractCase)
            if !problems.isEmpty {
                failures.append("\(id):\n  " + problems.joined(separator: "\n  "))
            }
        }

        XCTAssertTrue(
            failures.isEmpty,
            "\(failures.count) of \(cases.count) contract cases failed:\n" + failures.joined(separator: "\n")
        )
    }

    func testEveryOpIsImplementedAndEveryCaseIdIsUnique() throws {
        let cases = try Self.cases()
        let ops = Set(cases.compactMap { $0["op"] as? String })
        let unimplemented = ops.subtracting(ContractRunner.implementedOps)
        XCTAssertTrue(
            unimplemented.isEmpty,
            "cases using ops this runner does not implement: \(unimplemented.sorted())"
        )

        let ids = cases.compactMap { $0["id"] as? String }
        XCTAssertEqual(ids.count, Set(ids).count, "duplicate case ids in the contract")
    }

    func testTheContractStillCoversTheAreasThatMatter() throws {
        let root = try Self.loadContract()
        let cases = try Self.cases()
        let ops = Set(cases.compactMap { $0["op"] as? String })
        let missing = ContractRunner.requiredOps.filter { !ops.contains($0) }
        XCTAssertTrue(missing.isEmpty, "the contract is missing: \(missing)")

        XCTAssertEqual(
            (root["version"] as? NSNumber)?.intValue,
            1,
            "version must be bumped when the format changes"
        )
    }
}

private enum ContractError: Error, CustomStringConvertible {
    case missing(String)
    case malformed(String)

    var description: String {
        switch self {
        case .missing(let detail): return "parity/domain-cases.json not found: \(detail)"
        case .malformed(let path): return "could not read the contract at \(path)"
        }
    }
}
