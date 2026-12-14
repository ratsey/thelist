import Foundation

/// NSRegularExpression wrapped in the small surface the Kotlin port uses, so the shelf-tag
/// patterns translate one-for-one: find / findAll / full-match / template replace.
///
/// Offsets are UTF-16 units on an NSString, which is what Java's string indices are too — the
/// port relies on that to keep `Figure.at` meaningful on the same line it was found in.
struct Rx {
    private let re: NSRegularExpression

    init(_ pattern: String) {
        re = try! NSRegularExpression(pattern: pattern, options: [])
    }

    func containsMatch(in s: String) -> Bool { firstMatch(in: s) != nil }

    func firstMatch(in s: String) -> NSTextCheckingResult? {
        re.firstMatch(in: s, options: [], range: NSRange(location: 0, length: (s as NSString).length))
    }

    /// True when the pattern matches the whole string — Java's `Regex.matches`.
    func fullMatch(_ s: String) -> Bool {
        guard let m = firstMatch(in: s) else { return false }
        return m.range.location == 0 && m.range.length == (s as NSString).length
    }

    func allMatches(in s: String) -> [NSTextCheckingResult] {
        re.matches(in: s, options: [], range: NSRange(location: 0, length: (s as NSString).length))
    }

    func replace(in s: String, with template: String) -> String {
        re.stringByReplacingMatches(
            in: s, options: [], range: NSRange(location: 0, length: (s as NSString).length),
            withTemplate: template
        )
    }
}

/// The captured group as text, `""` when the group did not participate — Kotlin's
/// `match.groupValues` semantics, which the parser leans on.
func group(_ s: String, _ m: NSTextCheckingResult, _ i: Int) -> String {
    let r = m.range(at: i)
    guard r.location != NSNotFound else { return "" }
    return (s as NSString).substring(with: r)
}

/// True when the group matched at least one character (Kotlin's `groupValues[i].isNotEmpty()`).
func groupParticipated(_ m: NSTextCheckingResult, _ i: Int) -> Bool {
    let r = m.range(at: i)
    return r.location != NSNotFound && r.length > 0
}

/// Kotlin's `trimEnd`, which removes from the end only — Foundation's trimming cuts both ends.
func trimEnd(_ s: String, _ chars: String) -> String {
    var t = s
    while let last = t.last, chars.contains(last) { t.removeLast() }
    return t
}

func trimEndWhitespace(_ s: String) -> String {
    var t = s
    while let last = t.last, last.isWhitespace { t.removeLast() }
    return t
}
