// gnomon-helper (darwin) 1.13.0 — the APP CHECK (the app key build design, section 2.5 and section 5 "Helper (2a)";
// spec §3.11 #app-link). Which program is on the other end of the app socket, and does it hold the team's signature?
//
// `gnomon-helper app-check` is a one-shot child the kernel spawns per app connection. Its stdin is the kernel's channel
// (NDJSON, as in `serve`, so the caller gate applies unchanged: only the verified kernel that spawned it is answered);
// its fd 3 is the app's accepted socket, passed down by the kernel. The helper never reads fd 3. It only asks the
// socket for the peer's audit token, with getsockopt(LOCAL_PEERTOKEN), and then checks the code that token names.
//   app.check.a  (first)  full code-signature check of the peer: process id, process version, team, identifier,
//                         profile, cdhash and the version from the signed bundle.
//   app.check.b  (second) reads the peer token AGAIN from the socket and returns process id and process version only.
//                         The kernel compares them with A's. The helper exits after B.
// The team and identifier come from the program's own signature, and the requirement is built for THAT team, never
// Gnomon's. A program with no team, or ad-hoc, is refused. A team-signed program that fails the developer-id rules
// (strict validity, hardened runtime, no get-task-allow, no library-injection entitlement) is `development`; the kernel
// applies the person's setting. A check that cannot run answers `unavailable` (a protocol error), a refusal answers
// `{check: {ok: false, why}}`: the kernel never reads a refusal as "could not check".
// What A and B do NOT show: who wrote the bytes on the socket. A program can start a genuine app with the socket as its
// stdio, and then the peer token still names what the socket says (XCTest records what macOS reports). The channel
// (section 2.3 of the design) answers that, not this.

import Darwin
import Foundation
import Security

/// The `why` of a refused check A (the closed set the kernel reads; mirror in gnomon src/kernel/identity/app-identity.ts).
enum AppCheckRefusal: String, CaseIterable, Error {
    case processGone = "process-gone"
    case adHoc = "ad-hoc"
    case noTeam = "no-team"
    case badTeam = "bad-team"
    case badIdentifier = "bad-identifier"
    case requirementFailed = "requirement-failed"
}

/// The profile of a team-signed program (the kernel applies the setting to `development`).
enum AppProfile: String {
    case developerId = "developer-id"
    case development
}

/// What a passing check A reports.
struct AppPeerIdentity: Equatable {
    let pid: Int32
    let pidVersion: Int32
    let teamId: String
    let identifier: String
    let profile: AppProfile
    let cdhash: String
    /// The version from the signed bundle's Info.plist (CFBundleShortVersionString, else CFBundleVersion); nil when absent
    /// or not a plain version string. Never taken from the app's own messages.
    let version: String?
}

/// Patterns the kernel and the helper share (ASCII classes only; the whole string must match, see fullMatch).
let appTeamPattern = "^[A-Z0-9]{10}$"
let appIdentifierPattern = "^[A-Za-z0-9.-]{1,128}$"
let appCdhashPattern = "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"
let appVersionPattern = "^[0-9A-Za-z.+-]{1,32}$"

/// The requirement for ONE program: its team and its identifier, under the Apple anchor. `developerId` adds the Developer
/// ID Application leaf (OID 1.2.840.113635.100.6.1.13), which a development build does not carry. Built only from
/// values that already matched their patterns (team and identifier are never raw text in a requirement).
func appRequirement(team: String, identifier: String, developerId: Bool) -> String {
    let leaf = developerId
        ? "certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and "
        : ""
    return "anchor apple generic and \(leaf)certificate leaf[subject.OU] = \"\(team)\" and identifier \"\(identifier)\""
}

/// What the check measured about the peer (production: SystemAppProbe; tests: literal facts).
struct AppCheckFacts {
    var pid: Int32 = 0
    var pidVersion: Int32 = 0
    /// The token named a live program whose code could be looked up.
    var codeFound = true
    /// From the program's own signing information (read before any requirement is checked).
    var teamId: String?
    var identifier: String?
    var adhoc = false
    /// The team-and-identifier requirement holds (basic validity: the signature is intact and team-signed).
    var teamValid = false
    /// The developer-id requirement holds under strict validity.
    var developerIdValid = false
    var hardenedRuntime = false
    var getTaskAllow = false
    var entitlements: [String] = []
    var cdhash = ""
    var version: String?
}

/// THE rule (pure, driven by facts in XCTest). A refusal names its `why`; a pass names the identity and profile.
func appCheckVerdict(_ f: AppCheckFacts) -> Result<AppPeerIdentity, AppCheckRefusal> {
    guard f.codeFound else { return .failure(.processGone) }
    guard !f.adhoc else { return .failure(.adHoc) }
    guard let team = f.teamId else { return .failure(.noTeam) }
    guard fullMatch(team, appTeamPattern) else { return .failure(.badTeam) }
    guard let id = f.identifier, fullMatch(id, appIdentifierPattern) else { return .failure(.badIdentifier) }
    guard f.teamValid else { return .failure(.requirementFailed) }
    let forbidden = f.entitlements.contains { wrapperForbiddenEntitlements.contains($0) }
    let developerId = f.developerIdValid && f.hardenedRuntime && !f.getTaskAllow && !forbidden
    let version = f.version.flatMap { fullMatch($0, appVersionPattern) ? $0 : nil }
    return .success(AppPeerIdentity(pid: f.pid, pidVersion: f.pidVersion, teamId: team, identifier: id,
                                    profile: developerId ? .developerId : .development, cdhash: f.cdhash, version: version))
}

/// What check A answers: the identity (pass) or a refusal. The peer's token is in both, so the kernel can compare with B.
struct AppCheckAnswer {
    let pid: Int32
    let pidVersion: Int32
    let result: Result<AppPeerIdentity, AppCheckRefusal>
}

/// The two reads a session makes. Production reads fd 3; a failed read throws `unavailable` (a HelperError).
protocol AppProbe {
    /// Check A: the full measurement of the peer named by the socket's token right now.
    func checkA() throws -> AppCheckAnswer
    /// Check B: the peer token read again, from the same socket; only process id and process version.
    func checkB() throws -> (pid: Int32, pidVersion: Int32)
}

/// One `app-check` process's conversation: A once, then B once, then done. Both are answered only through the caller
/// gate (Server.handle), so this type never sees an unverified caller.
final class AppCheckSession {
    enum Phase: Equatable { case awaitingA, awaitingB, done }
    private(set) var phase: Phase = .awaitingA
    private let probe: AppProbe

    init(probe: AppProbe) {
        self.probe = probe
    }

    var finished: Bool { phase == .done }

    func answer(_ op: String) throws -> Json {
        switch (op, phase) {
        case ("app.check.a", .awaitingA):
            // one attempt: a read that cannot run ends the session (the kernel answers UNAVAILABLE and closes)
            phase = .awaitingB
            let a: AppCheckAnswer
            do {
                a = try probe.checkA()
            } catch {
                phase = .done
                throw error
            }
            switch a.result {
            case .success(let id):
                var check: Json = ["ok": true, "pid": Int(a.pid), "pidVersion": Int(a.pidVersion), "teamId": id.teamId,
                                   "identifier": id.identifier, "profile": id.profile.rawValue, "cdhash": id.cdhash]
                check["version"] = id.version.map { $0 as Any } ?? NSNull()
                return ["check": check]
            case .failure(let why):
                return ["check": ["ok": false, "why": why.rawValue, "pid": Int(a.pid), "pidVersion": Int(a.pidVersion)]]
            }
        case ("app.check.b", .awaitingB):
            phase = .done
            let b = try probe.checkB()
            return ["check": ["ok": true, "pid": Int(b.pid), "pidVersion": Int(b.pidVersion)]]
        case ("app.check.a", _), ("app.check.b", _):
            throw bad("app checks run once each, A then B")
        default:
            throw bad("unknown op")
        }
    }
}

// MARK: production probe (fd 3)

/// The app's socket is fd 3 in the `app-check` child. The probe never reads it: fstat and LOCAL_PEERTOKEN only.
final class SystemAppProbe: AppProbe {
    private let fd: Int32 = 3

    private func peer() throws -> audit_token_t {
        var st = stat()
        guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFSOCK else { throw HelperError("unavailable", "no app socket on fd 3") }
        guard let tok = peerAuditToken(fd) else { throw HelperError("unavailable", "the app socket gave no peer token") }
        return tok
    }

    func checkB() throws -> (pid: Int32, pidVersion: Int32) {
        let tok = try peer()
        return (Int32(bitPattern: tok.val.5), Int32(bitPattern: tok.val.7))
    }

    func checkA() throws -> AppCheckAnswer {
        var tok = try peer()
        var f = AppCheckFacts()
        f.pid = Int32(bitPattern: tok.val.5)
        f.pidVersion = Int32(bitPattern: tok.val.7)
        let tokData = withUnsafeBytes(of: &tok) { Data($0) }
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokData] as CFDictionary, [], &code) == errSecSuccess, let c = code else {
            f.codeFound = false
            return AppCheckAnswer(pid: f.pid, pidVersion: f.pidVersion, result: appCheckVerdict(f))
        }
        let staticCode = unsafeBitCast(c, to: SecStaticCode.self)
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation)
        guard SecCodeCopySigningInformation(staticCode, flags, &info) == errSecSuccess, let d = info as? Json else {
            throw HelperError("unavailable", "the peer's signing information could not be read")
        }
        let sigFlags = (d[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        f.adhoc = sigFlags & 0x2 != 0                  // kSecCodeSignatureAdhoc
        f.hardenedRuntime = sigFlags & 0x10000 != 0    // kSecCodeSignatureRuntime
        f.teamId = d[kSecCodeInfoTeamIdentifier as String] as? String
        f.identifier = d[kSecCodeInfoIdentifier as String] as? String
        let ents = d[kSecCodeInfoEntitlementsDict as String] as? Json ?? [:]
        f.getTaskAllow = (ents["com.apple.security.get-task-allow"] as? Bool) == true
        f.entitlements = ents.compactMap { k, v in (v as? Bool) == true ? k : nil }.sorted()
        f.cdhash = hex(d[kSecCodeInfoUnique as String] as? Data ?? Data())
        // the version the SIGNED bundle declares (its Info.plist is sealed by the signature)
        let plist = d[kSecCodeInfoPList as String] as? Json ?? [:]
        f.version = (plist["CFBundleShortVersionString"] as? String) ?? (plist["CFBundleVersion"] as? String)
        // the signature checks run only for a program that names a team and an identifier that match their patterns
        if !f.adhoc, let team = f.teamId, fullMatch(team, appTeamPattern), let id = f.identifier, fullMatch(id, appIdentifierPattern) {
            // strict: a modified app (a broken resource seal) is requirement-failed, never development
            f.teamValid = requirementHolds(c, appRequirement(team: team, identifier: id, developerId: false), strict: true)
            f.developerIdValid = requirementHolds(c, appRequirement(team: team, identifier: id, developerId: true), strict: true)
        }
        // a cdhash that cannot be read is "could not check", never a refusal (the kernel answers UNAVAILABLE)
        guard fullMatch(f.cdhash, appCdhashPattern) else { throw HelperError("unavailable", "the peer's cdhash could not be read") }
        return AppCheckAnswer(pid: f.pid, pidVersion: f.pidVersion, result: appCheckVerdict(f))
    }
}

/// Does the running code pass this requirement? `strict` = kSecCSStrictValidate (every resource and nested code).
private func requirementHolds(_ code: SecCode, _ text: String, strict: Bool) -> Bool {
    var req: SecRequirement?
    guard SecRequirementCreateWithString(text as CFString, [], &req) == errSecSuccess, let r = req else { return false }
    let flags = SecCSFlags(rawValue: strict ? kSecCSStrictValidate : 0)
    return SecCodeCheckValidity(code, flags, r) == errSecSuccess
}

// MARK: the app grant row (gnomon-app-grant:v1, signed by the root key in an app-pair card; design section 1.3)

let appGrantSchema = "gnomon-app-grant:v1"
let appGrantFields: Set<String> = ["schemaVersion", "appId", "publicKey", "binding", "transport", "scopes", "names", "until", "cardId", "createdAt", "logId"]
let appGrantBindingFields: Set<String> = ["kind", "teamId", "identifier", "profile"]
let appGrantNames = ["branch", "project", "title"]
let appGrantPrefix = "^app:[0-7][0-9A-HJKMNP-TV-Z]{25}$"
let appGrantLogPattern = "^log:[0-9A-HJKMNP-TV-Z]{26}$"
let appGrantUntilPattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{3})?Z$"

/// The grant row's closed check (mirror of appGrantRowRefusal in decision-batch.ts). nil = allowed.
func appGrantRowRefusal(_ r: Json) -> String? {
    for k in r.keys.sorted() where !appGrantFields.contains(k) { return "an app grant row never carries \(String(k.prefix(40)))" }
    guard r["schemaVersion"] as? String == appGrantSchema else { return "an app grant row is gnomon-app-grant:v1" }
    guard let app = r["appId"] as? String, fullMatch(app, appGrantPrefix) else { return "an app grant row names its app id app:<ULID>" }
    guard let pk = r["publicKey"] as? String, pk.count == 88, let raw = Data(base64Encoded: pk), raw.count == 65, raw.first == 0x04,
          raw.base64EncodedString() == pk else { return "an app grant row names a P-256 X9.63 public key" }
    guard let b = r["binding"] as? Json else { return "an app grant row names its code-signature binding" }
    for k in b.keys.sorted() where !appGrantBindingFields.contains(k) { return "an app grant binding never carries \(String(k.prefix(40)))" }
    guard b["kind"] as? String == "code-signature", let team = b["teamId"] as? String, fullMatch(team, appTeamPattern),
          let id = b["identifier"] as? String, fullMatch(id, appIdentifierPattern),
          let prof = b["profile"] as? String, prof == "developer-id" || prof == "development" else { return "an app grant binds a code signature: team, identifier and profile" }
    guard r["transport"] as? String == "local" else { return "an app grant row's transport is local" }
    let scopes = r["scopes"] as? [String]
    guard scopes == ["view"] || scopes == ["show", "view"] else { return "an app grant row's scopes are view, or show and view" }
    guard let names = r["names"] as? [String], names.allSatisfy({ appGrantNames.contains($0) }), names == names.sorted(), Set(names).count == names.count else {
        return "an app grant row's names are a sorted subset of branch, project and title"
    }
    let until = r["until"]
    guard until is NSNull || ((until as? String).map { fullMatch($0, appGrantUntilPattern) } ?? false) else { return "an app grant row's until is an ISO time or null" }
    guard let c = r["cardId"] as? String, !c.isEmpty, c.utf16.count <= 128 else { return "an app grant row names its card" }
    guard let ca = r["createdAt"] as? String, !ca.isEmpty, ca.utf16.count <= 64 else { return "an app grant row names when it was made" }
    guard let log = r["logId"] as? String, fullMatch(log, appGrantLogPattern) else { return "an app grant row names its log" }
    return nil
}

/// The dialog line for a grant row: the app's verified identifier and team, what it may see and do, and when it ends.
/// Mirror of appGrantRowShown in decision-batch.ts. nil = a field the dialog cannot show.
func appGrantRowShown(_ r: Json) -> String? {
    guard let b = r["binding"] as? Json, let id = b["identifier"] as? String, let team = b["teamId"] as? String,
          let names = r["names"] as? [String], let scopes = r["scopes"] as? [String] else { return nil }
    let seeing: String
    if names.isEmpty { seeing = "without names" } else if Set(names) == Set(appGrantNames) { seeing = "with names" } else { seeing = "with names (\(names.joined(separator: ", ")))" }
    let show = scopes.contains("show") ? "ask to show" : "cannot ask to show"
    let until = (r["until"] as? String).map { "until \($0)" } ?? "until revoked"
    // a development build: other programs can control it, so the dialog says so before anything else
    let kind = (b["profile"] as? String) == "development" ? "development app" : "app"
    return "connect \(kind) \(id) (team \(team)): see sessions \(seeing), \(show), \(until)"
}
