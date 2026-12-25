// gnomon-helper (darwin) 1.13.0 — the APP CHECK (the app key build design, section 2.5 and section 5 "Helper (2a)";
// spec §3.11 #app-link). Which program is on the other end of the app socket, and does it hold the team's signature?
//
// `gnomon-helper app-check` is a one-shot child the kernel spawns per app connection. Its stdin is the kernel's channel
// (NDJSON). Its fd 3 is the app's accepted socket, passed down by the kernel. The helper never reads fd 3: it only asks
// the socket for the peer's audit token (getsockopt LOCAL_PEERTOKEN) and checks the code that token names.
// Only two ops exist in this mode: Server.handle refuses every other op before anything runs (H1).
//   app.check.a  (first)  the full check of the peer: process id, process version, team, identifier, profile, cdhash, and
//                         the version from the signed bundle. The kernel's caller gate runs in full here.
//   app.check.b  (second) reads the peer token AGAIN, and checks only that the kernel is still the one A checked (H5,
//                         KernelWitness: the parent pid and the stdin peer's pid and pidversion). Returns process id and
//                         process version. The kernel compares them with A's. The helper exits after B.
// The team and identifier come from the program's own signature, and the requirement is built for THAT team, never
// Gnomon's. Ad-hoc and no-team programs are refused.
//
// REFUSED (a fact about the program's signature; `why` names it): ad-hoc, no-team, bad-team, bad-identifier,
//   requirement-failed. requirement-failed means the strict team requirement failed with one of the OSStatus values in
//   appSignatureRefusalStatuses (H6): -67030 Info.plist modified, -67045 bad signature, -67050 requirement failed,
//   -67054 a sealed resource missing or invalid, -67055 sealed resources invalid, -67057 resources not sealed, -67058 malformed
//   plist, -67061 signature failed, -67062 unsigned, -67063 code identity invalidated.
// UNAVAILABLE (the protocol error `unavailable`; the kernel answers UNAVAILABLE and never AUTH refused): any other status,
//   so: the peer's code cannot be found (-67065 no such code, the process is gone), the signing information cannot be read,
//   a requirement the helper cannot build (-67052), any other status from Security. Also no app socket, no peer token,
//   and a cdhash that cannot be read. A move while running was not seen to cause a signature refusal
//   (testAPeerMovedAwayWhileRunningIsNeverARefusal, an ad-hoc stand-in below the verdict). An app changed while it runs,
//   during an update for example, may be refused or unavailable; it never passes as different code. So the kernel must
//   not end a pairing because of requirement-failed: the app tries again.
// The developer-id profile: strict validity, Developer ID leaf, hardened runtime, no get-task-allow and none of the
//   injection entitlements (appForbiddenEntitlements). A team-signed program that is strictly valid and fails only those
//   rules is `development`; the kernel applies the person's setting. allow-jit stays allowed (Electron needs it).
//
// WHAT CHECK A CATCHES, AND WHAT IT DOES NOT (measured on copies of GnomonHelper.app, AppIdentityTests
//   testMeasureWhatCheckACatchesOnAlteredCopies, run as the peer of the socket):
//   - Check A validates the running program as it was LAUNCHED, through SecCodeCheckValidity on the running code. A change
//     to a sealed file made BEFORE launch (the embedded provisioning profile, which codesign --verify --strict rejects) is
//     NOT caught: check A passes, with the same cdhash as the original. A change to Info.plist before launch stops the copy
//     from starting. So check A does not prove that the files on disk are intact. A strict static check of the bundle on
//     disk (codesign-equivalent, a few ms on the helper, 146 to 188 ms on Gnomon.app over separate runs) would catch it; it is not run here.
//   - A change made while the program runs cannot be made in place (macOS refuses the write). Moving the running app away
//     is tested with a tiny unsigned peer (testAPeerMovedAwayWhileRunningIsNeverARefusal, no window server, no bundle):
//     it is ad-hoc, so the verdict refuses it before the move, and after the move the lookup steps are checked below the
//     verdict: found, or no-such-code (unavailable), never a requirement status. The team copy is not moved in any test:
//     a copy of the 1.12.0 build cannot run app-check, and its serve mode crashed in the window-server connection after
//     a move in an earlier measurement, so that measurement says nothing about check A.
//   - An executable with one byte changed does not run correctly (it hangs instead of starting).
// WHAT IT DOES NOT CATCH: a change to a sealed file made before launch (above). Electron's app.asar lives in
//   Contents/Resources, which the seal covers (Aegis's reading; codesign --verify --strict rejects a changed copy). Check A
//   does not run that check, so it does not see the change. An app must therefore protect itself: turn asar integrity on, load
//   only from app.asar, turn off RunAsNode, EnableNodeOptionsEnvironmentVariable and EnableNodeCliInspectArguments, keep
//   library validation on, and run no script from a file it has not checked. A program that passed check A and then loads
//   an unchecked file is not caught by this check.
// A and B do NOT show who wrote the bytes on the socket. A program can hand its socket to a genuine child, and the peer
//   token then names that child (AppIdentityTests.testABorrowedConnection...). The channel (design section 2.3) answers that.

import Darwin
import Foundation
import Security

/// The `why` of a refused check A: signature or requirement facts only (the closed set the kernel reads; mirror in
/// gnomon src/kernel/identity/app-identity.ts APP_CHECK_REFUSAL_WHYS). Anything that cannot be checked is `unavailable`.
enum AppCheckRefusal: String, CaseIterable, Error {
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

/// H2: the entitlements that let code into or out of the program's protection. Any of them and a build is `development`.
/// The wrapper's list (disable-library-validation, allow-dyld-environment-variables) plus disable-executable-page-protection.
/// allow-jit is deliberately NOT here: Electron apps need it.
let appForbiddenEntitlements = wrapperForbiddenEntitlements + ["com.apple.security.cs.disable-executable-page-protection"]

/// H6: the OSStatus values that mean the program failed its signature or its requirement. These are refusals. Every other
/// status from a check is "could not check" (unavailable). Values from Security's CSCommon.h.
let appSignatureRefusalStatuses: Set<OSStatus> = [
    -67030, // errSecCSInfoPlistFailed (Info.plist modified or its signature broken)
    -67045, // errSecCSSignatureInvalid
    -67050, // errSecCSReqFailed
    -67054, // errSecCSBadResource (a sealed resource is missing or invalid)
    -67055, // errSecCSResourcesInvalid
    -67057, // errSecCSResourcesNotSealed
    -67058, // errSecCSBadDictionaryFormat (a required plist is malformed)
    -67061, // errSecCSSignatureFailed (a sealed file or the executable was modified)
    -67062, // errSecCSUnsigned
    -67063, // errSecCSGuestInvalid (the code identity has been invalidated)
]

/// The requirement for ONE program: its team and its identifier, under the Apple anchor. `developerId` adds the Developer
/// ID Application leaf (OID 1.2.840.113635.100.6.1.13), which a development build does not carry. Built only from values
/// that already matched their patterns (team and identifier are never raw text in a requirement).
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
    /// From the program's own signing information (read before any requirement is checked).
    var teamId: String?
    var identifier: String?
    var adhoc = false
    /// The team-and-identifier requirement holds under strict validity.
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
/// Unreadable facts never reach this function: the probe throws `unavailable` for them first.
func appCheckVerdict(_ f: AppCheckFacts) -> Result<AppPeerIdentity, AppCheckRefusal> {
    guard !f.adhoc else { return .failure(.adHoc) }
    guard let team = f.teamId else { return .failure(.noTeam) }
    guard fullMatch(team, appTeamPattern) else { return .failure(.badTeam) }
    guard let id = f.identifier, fullMatch(id, appIdentifierPattern) else { return .failure(.badIdentifier) }
    guard f.teamValid else { return .failure(.requirementFailed) }
    let forbidden = f.entitlements.contains { appForbiddenEntitlements.contains($0) }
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

/// The two reads a session makes. Production reads fd 3; a read that cannot be made throws `unavailable` (a HelperError).
protocol AppProbe {
    /// Check A: the full measurement of the peer named by the socket's token right now.
    func checkA() throws -> AppCheckAnswer
    /// Check B: the peer token read again, from the same socket; only process id and process version.
    func checkB() throws -> (pid: Int32, pidVersion: Int32)
}

/// H5: what the kernel looked like when check A ran: its parent pid, and the pid and pidversion of the peer on stdin (the
/// kernel's own socket). Check B compares these, and nothing else. A swapped or re-executed kernel changes the stdin peer's
/// pidversion; a kernel that is merely re-signed on disk does not change its running process, so re-checking the whole
/// kernel at B adds no protection that A's full check did not give.
struct KernelWitness: Equatable {
    let parent: Int32
    let pid: Int32
    let pidVersion: Int32

    static func read() -> KernelWitness? {
        var st = stat()
        guard fstat(0, &st) == 0, (st.st_mode & S_IFMT) == S_IFSOCK, let tok = peerAuditToken(0) else { return nil }
        return KernelWitness(parent: getppid(), pid: Int32(bitPattern: tok.val.5), pidVersion: Int32(bitPattern: tok.val.7))
    }
}

/// One `app-check` process's conversation: A once, then B once, then done. Server.handle admits only the two ops here.
final class AppCheckSession {
    enum Phase: Equatable { case awaitingA, awaitingB, done }
    private(set) var phase: Phase = .awaitingA
    private let probe: AppProbe
    private let witness: () -> KernelWitness?
    private var checkedBy: KernelWitness?

    init(probe: AppProbe, witness: @escaping () -> KernelWitness? = KernelWitness.read) {
        self.probe = probe
        self.witness = witness
    }

    var finished: Bool { phase == .done }

    /// `checkedKernel` is what A records as the kernel it checked: Server passes the pid and pidversion that the caller gate
    /// (`caller.require()`) returned, so the witness is the verified kernel's, not a fresh read. Tests may leave it nil.
    func answer(_ op: String, checkedKernel: KernelWitness? = nil) throws -> Json {
        switch (op, phase) {
        case ("app.check.a", .awaitingA):
            // one attempt: a read that cannot run ends the session (the kernel answers UNAVAILABLE and closes)
            phase = .awaitingB
            let a: AppCheckAnswer
            do {
                a = try probe.checkA()
                checkedBy = checkedKernel ?? witness()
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
            // H5: the kernel is still the one check A saw (parent and stdin peer unchanged), else nothing is answered
            guard let then = checkedBy, witness() == then else {
                throw HelperError("caller-refused", "the kernel changed since check A")
            }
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
    /// The statuses of the last requirement checks (tests read them; the verdict never does).
    private(set) var lastTeamStatus: OSStatus = errSecSuccess
    private(set) var lastDeveloperIdStatus: OSStatus = errSecSuccess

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
        // a peer whose code cannot be looked up (the process is gone, or its token is stale): the check could not run
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokData] as CFDictionary, [], &code) == errSecSuccess, let c = code else {
            throw HelperError("unavailable", "the peer's code could not be found (it is gone)")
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
        // the requirement checks run only for a program that names a team and an identifier that match their patterns;
        // a status that is not a signature refusal means the check could not run: unavailable, never requirement-failed
        if !f.adhoc, let team = f.teamId, fullMatch(team, appTeamPattern), let id = f.identifier, fullMatch(id, appIdentifierPattern) {
            lastTeamStatus = requirementStatus(c, appRequirement(team: team, identifier: id, developerId: false))
            lastDeveloperIdStatus = requirementStatus(c, appRequirement(team: team, identifier: id, developerId: true))
            f.teamValid = try passesOrRefuses(lastTeamStatus)
            f.developerIdValid = try passesOrRefuses(lastDeveloperIdStatus)
        }
        // a cdhash that cannot be read is "could not check", never a refusal
        guard fullMatch(f.cdhash, appCdhashPattern) else { throw HelperError("unavailable", "the peer's cdhash could not be read") }

        return AppCheckAnswer(pid: f.pid, pidVersion: f.pidVersion, result: appCheckVerdict(f))
    }
}

/// H6: a status from a requirement check, as a verdict input. Success = true; a signature refusal = false; anything else
/// throws unavailable (the check could not run: any status that is not a signature or requirement refusal).
func passesOrRefuses(_ status: OSStatus) throws -> Bool {
    if status == errSecSuccess { return true }
    if appSignatureRefusalStatuses.contains(status) { return false }
    throw HelperError("unavailable", "the requirement could not be checked (OSStatus \(status))")
}

/// The status of the running code against one requirement, strict (kSecCSStrictValidate). A requirement that will not
/// compile returns its own status (-67052 errSecCSReqInvalid, which is unavailable).
func requirementStatus(_ code: SecCode, _ text: String) -> OSStatus {
    var req: SecRequirement?
    let made = SecRequirementCreateWithString(text as CFString, [], &req)
    guard made == errSecSuccess, let r = req else { return made }
    return SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), r)
}

// MARK: the app grant row (gnomon-app-grant:v1, signed by the root key in an app-pair card; design section 1.3)

let appGrantSchema = "gnomon-app-grant:v1"
let appGrantFields: Set<String> = ["schemaVersion", "appId", "publicKey", "binding", "transport", "scopes", "names", "until", "cardId", "createdAt", "logId"]
let appGrantBindingFields: Set<String> = ["kind", "teamId", "identifier", "profile"]
let appGrantNames = ["branch", "project", "title"]
let appGrantPrefix = "^app:[0-7][0-9A-HJKMNP-TV-Z]{25}$"
// the log id is a ULID: its first character is 0 to 7 (packages/gnomon-contracts/src/ids.ts, the ULID pattern)
let appGrantLogPattern = "^log:[0-7][0-9A-HJKMNP-TV-Z]{25}$"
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
/// A development build says so first: other programs can control it. Mirror of appGrantRowShown in decision-batch.ts.
func appGrantRowShown(_ r: Json) -> String? {
    guard let b = r["binding"] as? Json, let id = b["identifier"] as? String, let team = b["teamId"] as? String,
          let names = r["names"] as? [String], let scopes = r["scopes"] as? [String] else { return nil }
    let seeing: String
    if names.isEmpty { seeing = "without names" } else if Set(names) == Set(appGrantNames) { seeing = "with names" } else { seeing = "with names (\(names.joined(separator: ", ")))" }
    let show = scopes.contains("show") ? "ask to show" : "cannot ask to show"
    let until = (r["until"] as? String).map { "until \($0)" } ?? "until revoked"
    let kind = (b["profile"] as? String) == "development" ? "development app" : "app"
    return "connect \(kind) \(id) (team \(team)): see sessions \(seeing), \(show), \(until)"
}
