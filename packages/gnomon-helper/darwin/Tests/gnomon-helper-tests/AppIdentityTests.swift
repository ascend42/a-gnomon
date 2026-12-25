// gnomon-helper 1.13.0 unit tests (app key build design, section 5 "Helper (2a)"): `app-check` (check A and check B,
// AppIdentity.swift) and the `app-pair` row table (one gnomon-app-grant:v1 row, signed by the root key after one fresh
// presence). The verdict is pure and driven by facts; the grant rows and their dialog text are compared byte-exact with
// the shared vectors (packages/gnomon-helper/test-vectors/app-grant-vectors.json, generated from the TS mirror). Real
// processes: only the peer-token reads (a live connection, and a connector that hands its socket to a child).

import Foundation
import LocalAuthentication
import XCTest
@testable import gnomon_helper

private func appVectors() throws -> Json {
    // Tests/gnomon-helper-tests/ → Tests → darwin → gnomon-helper
    let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("test-vectors/app-grant-vectors.json")
    return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Json)
}

/// A program the verdict should pass: a team-signed, hardened build with no injection entitlement (a developer-id profile).
func appFacts() -> AppCheckFacts {
    var f = AppCheckFacts()
    f.pid = 5150
    f.pidVersion = 9
    f.teamId = "ABCDE12345"
    f.identifier = "com.example.app"
    f.teamValid = true
    f.developerIdValid = true
    f.hardenedRuntime = true
    f.cdhash = String(repeating: "ab", count: 20)
    f.version = "2.4.1"
    return f
}

/// A fake probe: check A and check B are fixed answers; a nil answer throws `unavailable` (the read cannot run).
final class FakeAppProbe: AppProbe {
    var a: AppCheckAnswer?
    var b: (pid: Int32, pidVersion: Int32)?
    var asked: [String] = []
    init(a: AppCheckAnswer?, b: (pid: Int32, pidVersion: Int32)?) {
        self.a = a
        self.b = b
    }
    func checkA() throws -> AppCheckAnswer {
        asked.append("a")
        guard let a = a else { throw HelperError("unavailable", "no peer") }
        return a
    }
    func checkB() throws -> (pid: Int32, pidVersion: Int32) {
        asked.append("b")
        guard let b = b else { throw HelperError("unavailable", "no peer") }
        return b
    }
}

final class AppIdentityTests: XCTestCase {
    // MARK: the verdict (check A)

    func why(_ f: AppCheckFacts) -> String? {
        if case .failure(let e) = appCheckVerdict(f) { return e.rawValue }
        return nil
    }

    func testADeveloperIdProgramPassesWithItsOwnTeamAndProfile() throws {
        let id = try appCheckVerdict(appFacts()).get()
        XCTAssertEqual(id, AppPeerIdentity(pid: 5150, pidVersion: 9, teamId: "ABCDE12345", identifier: "com.example.app",
                                            profile: .developerId, cdhash: String(repeating: "ab", count: 20), version: "2.4.1"))
    }

    func testTheRequirementIsBuiltForTheAppsTeamNeverGnomons() {
        let req = appRequirement(team: "ABCDE12345", identifier: "com.example.app", developerId: true)
        XCTAssertTrue(req.contains("subject.OU] = \"ABCDE12345\""))
        XCTAssertFalse(req.contains("SW4BMQ8PNL"), "never Gnomon's team")
        XCTAssertTrue(req.hasPrefix("anchor apple generic"), "never the identifier alone")
        XCTAssertTrue(req.contains("1.2.840.113635.100.6.1.13"), "developer-id: the Developer ID Application leaf")
        XCTAssertFalse(appRequirement(team: "ABCDE12345", identifier: "com.example.app", developerId: false).contains("100.6.1.13"))
    }

    func testAdHocAndNoTeamAreRefused() {
        var f = appFacts(); f.adhoc = true
        XCTAssertEqual(why(f), "ad-hoc")
        f = appFacts(); f.teamId = nil
        XCTAssertEqual(why(f), "no-team")
        f = appFacts(); f.teamId = "abcde12345"
        XCTAssertEqual(why(f), "bad-team")
        f = appFacts(); f.identifier = nil
        XCTAssertEqual(why(f), "bad-identifier")
        f = appFacts(); f.identifier = "com.example app"
        XCTAssertEqual(why(f), "bad-identifier")
    }

    func testAProgramThatDoesNotPassTheTeamRequirementIsRefused() {
        var f = appFacts(); f.teamValid = false
        XCTAssertEqual(why(f), "requirement-failed")
    }

    func testAFileNotSignedOrAModifiedSealIsARefusalButAnUnreadableOneIsNot() {
        // H6: the refusal set is signature facts only; the status mapping is in testTheStatusesSplitRefusalsFromUnavailable
        XCTAssertEqual(why({ var f = appFacts(); f.teamValid = false; return f }()), "requirement-failed")
    }

    func testTheStatusesSplitRefusalsFromUnavailable() throws {
        // signature and requirement failures are refusals
        for st: OSStatus in [-67030, -67045, -67050, -67054, -67055, -67057, -67058, -67061, -67062, -67063] {
            XCTAssertEqual(try passesOrRefuses(st), false, "\(st) is a refusal")
        }
        XCTAssertEqual(try passesOrRefuses(errSecSuccess), true)
        // everything else is "could not check": a dead peer (-67065), an app changed on disk while it runs (-67034),
        // a requirement the helper cannot build (-67052), a missing file (-67068)
        for st: OSStatus in [-67034, -67065, -67052, -67068] {
            XCTAssertThrowsError(try passesOrRefuses(st), "\(st) is unavailable") { e in
                XCTAssertEqual((e as? HelperError)?.code, "unavailable")
            }
        }
    }

    func testTheInjectionEntitlementsAreTheWrapperRulePlusPageProtection() {
        XCTAssertTrue(appForbiddenEntitlements.contains("com.apple.security.cs.disable-executable-page-protection"))
        XCTAssertTrue(appForbiddenEntitlements.contains("com.apple.security.cs.disable-library-validation"))
        XCTAssertFalse(appForbiddenEntitlements.contains("com.apple.security.cs.allow-jit"), "Electron needs allow-jit")
    }

    func testDisableExecutablePageProtectionReportsDevelopment() throws {
        var f = appFacts(); f.entitlements = ["com.apple.security.cs.disable-executable-page-protection"]
        XCTAssertEqual(try appCheckVerdict(f).get().profile, .development)
        f = appFacts(); f.entitlements = ["com.apple.security.cs.allow-jit"]
        XCTAssertEqual(try appCheckVerdict(f).get().profile, .developerId, "allow-jit stays allowed")
    }

    func testATeamSignedBuildFailingOnlyTheDeveloperIdRulesIsDevelopment() throws {
        var f = appFacts(); f.developerIdValid = false
        XCTAssertEqual(try appCheckVerdict(f).get().profile, .development, "strict validity fails")
        f = appFacts(); f.hardenedRuntime = false
        XCTAssertEqual(try appCheckVerdict(f).get().profile, .development, "no hardened runtime")
        f = appFacts(); f.getTaskAllow = true
        XCTAssertEqual(try appCheckVerdict(f).get().profile, .development, "get-task-allow is a debug build")
        for e in wrapperForbiddenEntitlements {
            f = appFacts(); f.entitlements = [e]
            XCTAssertEqual(try appCheckVerdict(f).get().profile, .development, e)
        }
    }

    func testTheVersionIsTakenOnlyWhenItIsAPlainVersion() throws {
        var f = appFacts(); f.version = nil
        XCTAssertNil(try appCheckVerdict(f).get().version, "absent is not an error")
        f = appFacts(); f.version = "2.4.1; rm -rf"
        XCTAssertNil(try appCheckVerdict(f).get().version)
        f = appFacts(); f.version = String(repeating: "1", count: 33)
        XCTAssertNil(try appCheckVerdict(f).get().version)
    }

    func testAModifiedDevelopmentBuildIsRequirementFailedNotDevelopment() {
        // strict team validity: a broken resource seal fails the team requirement, so it is refused (never `development`)
        var f = appFacts(); f.teamValid = false; f.developerIdValid = false
        XCTAssertEqual(why(f), "requirement-failed")
    }

    func testAnUnreadableCdhashIsNotARefusal() {
        // the probe throws unavailable before the verdict; the verdict never names a cdhash problem as a refusal
        let s = AppCheckSession(probe: FakeAppProbe(a: nil, b: nil))
        XCTAssertThrowsError(try s.answer("app.check.a")) { XCTAssertEqual(($0 as? HelperError)?.code, "unavailable") }
    }

    func testARefusalCarriesTheWhyNamesOfTheContractSet() {
        // mirror of APP_CHECK_REFUSAL_WHYS (gnomon-helper AppIdentity.swift; kernel app-identity.ts)
        XCTAssertEqual(Set(AppCheckRefusal.allCases.map(\.rawValue)),
                       ["ad-hoc", "no-team", "bad-team", "bad-identifier", "requirement-failed"])
    }

    // MARK: the session (A once, then B once)

    let kernelWitness = KernelWitness(parent: 4242, pid: 4243, pidVersion: 11)

    /// The witness the caller gate yields for kernelFacts (pid 4242, pidVersion 7) with this process as the parent.
    func callerWitness() -> KernelWitness { KernelWitness(parent: getppid(), pid: 4242, pidVersion: 7) }

    func session(a: AppCheckAnswer?, b: (pid: Int32, pidVersion: Int32)?) -> (AppCheckSession, FakeAppProbe) {
        let p = FakeAppProbe(a: a, b: b)
        let w = kernelWitness
        return (AppCheckSession(probe: p, witness: { w }), p)
    }

    func testCheckAThenBAnswersAndTheSessionEnds() throws {
        let (s, p) = session(a: AppCheckAnswer(pid: 5150, pidVersion: 9, result: .success(try appCheckVerdict(appFacts()).get())), b: (5150, 9))
        let a = try s.answer("app.check.a")
        let ca = try XCTUnwrap(a["check"] as? Json)
        XCTAssertEqual(ca["ok"] as? Bool, true)
        XCTAssertEqual(ca["teamId"] as? String, "ABCDE12345")
        XCTAssertEqual(ca["profile"] as? String, "developer-id")
        XCTAssertEqual(ca["version"] as? String, "2.4.1")
        XCTAssertFalse(s.finished)
        let b = try s.answer("app.check.b")
        XCTAssertEqual((b["check"] as? Json)?["pid"] as? Int, 5150)
        XCTAssertEqual((b["check"] as? Json)?["pidVersion"] as? Int, 9)
        XCTAssertTrue(s.finished)
        XCTAssertEqual(p.asked, ["a", "b"])
    }

    func testARefusedCheckAStillNamesThePeerAndBIsStillAnswered() throws {
        let (s, _) = session(a: AppCheckAnswer(pid: 77, pidVersion: 3, result: .failure(.adHoc)), b: (77, 3))
        let a = try XCTUnwrap(try s.answer("app.check.a")["check"] as? Json)
        XCTAssertEqual(a["ok"] as? Bool, false)
        XCTAssertEqual(a["why"] as? String, "ad-hoc")
        XCTAssertEqual(a["pid"] as? Int, 77)
        XCTAssertNoThrow(try s.answer("app.check.b"))
    }

    func testOrderAndRepetitionAreRefused() throws {
        let (s, _) = session(a: AppCheckAnswer(pid: 1, pidVersion: 1, result: .failure(.requirementFailed)), b: (1, 1))
        XCTAssertThrowsError(try s.answer("app.check.b"), "B before A")
        _ = try s.answer("app.check.a")
        XCTAssertThrowsError(try s.answer("app.check.a"), "A twice")
        _ = try s.answer("app.check.b")
        XCTAssertThrowsError(try s.answer("app.check.b"), "B twice")
    }

    func testAnUnreadableSocketIsUnavailableNotARefusal() {
        let (s, _) = session(a: nil, b: nil)
        XCTAssertThrowsError(try s.answer("app.check.a")) { e in
            XCTAssertEqual((e as? HelperError)?.code, "unavailable")
        }
    }

    // MARK: the op through the caller gate

    func server(caller: CallerFacts = kernelFacts(), appCheck: AppCheckSession?) -> Server {
        Server(presence: { _ in SpyContext() }, signer: { _, _, _, m in m.map { _ in "c2ln" } }, session: FakeProbe(true),
               caller: CallerGate(probe: FixedCaller(caller), acceptDev: false), items: MemoryItemStore(), certKey: SoftCertKey(),
               appCheck: appCheck)
    }

    func testTheOpsAnswerOnlyTheVerifiedKernelInTheAppCheckChild() throws {
        let fake = FakeAppProbe(a: AppCheckAnswer(pid: 5150, pidVersion: 9, result: .success(try appCheckVerdict(appFacts()).get())), b: (5150, 9))
        let s = server(appCheck: AppCheckSession(probe: fake, witness: { self.callerWitness() }))
        XCTAssertEqual((try s.handle(["op": "app.check.a"])["check"] as? Json)?["ok"] as? Bool, true)
        XCTAssertEqual((try s.handle(["op": "app.check.b"])["check"] as? Json)?["ok"] as? Bool, true)
        // a caller that is not the kernel is refused before any check runs
        var stranger = kernelFacts(); stranger.matchedIdentifier = nil
        let fake2 = FakeAppProbe(a: AppCheckAnswer(pid: 1, pidVersion: 1, result: .failure(.adHoc)), b: (1, 1))
        let s2 = server(caller: stranger, appCheck: AppCheckSession(probe: fake2, witness: { self.callerWitness() }))
        XCTAssertThrowsError(try s2.handle(["op": "app.check.a"]))
        XCTAssertEqual(fake2.asked, [], "a refused caller never reaches the probe")
    }

    func testCheckBThroughTheServerRefusesAKernelWhoseTokenChanged() throws {
        // A records the caller gate's pid and pidversion; B reads the stdin token again. A different token refuses B.
        let fake = FakeAppProbe(a: AppCheckAnswer(pid: 5150, pidVersion: 9, result: .success(try appCheckVerdict(appFacts()).get())), b: (5150, 9))
        var live = callerWitness()
        let s = server(appCheck: AppCheckSession(probe: fake, witness: { live }))
        _ = try s.handle(["op": "app.check.a"])
        live = KernelWitness(parent: live.parent, pid: live.pid, pidVersion: live.pidVersion + 1)
        XCTAssertThrowsError(try s.handle(["op": "app.check.b"])) { e in XCTAssertEqual((e as? HelperError)?.code, "caller-refused") }
        XCTAssertEqual(fake.asked, ["a"])
    }

    func testOtherModesDoNotHaveTheAppChecks() {
        let s = server(appCheck: nil)
        XCTAssertThrowsError(try s.handle(["op": "app.check.a"])) { e in
            XCTAssertEqual((e as? HelperError)?.code, "bad-request")
        }
    }

    // MARK: the grant row (shared vectors)

    /// The log id is a ULID, so its first character is 0 to 7 (ids.ts). AppIdentity.swift allowed any first character before.
    func testTheGrantLogIdFirstCharacterIsZeroToSeven() throws {
        let cases = try XCTUnwrap(try appVectors()["rowCases"] as? [Json])
        var row = try XCTUnwrap(cases.first?["row"] as? Json)
        XCTAssertNil(appGrantRowRefusal(row))
        for first in ["0", "7"] {
            row["logId"] = "log:" + first + String(repeating: "0", count: 24) + "A"
            XCTAssertNil(appGrantRowRefusal(row), first)
        }
        for first in ["8", "9", "A", "Z"] {
            row["logId"] = "log:" + first + String(repeating: "0", count: 24) + "A"
            XCTAssertEqual(appGrantRowRefusal(row), "an app grant row names its log", first)
        }
    }

    func testTheSharedGrantRowsAreCheckedTheSameWay() throws {
        for c in try XCTUnwrap(try appVectors()["rowCases"] as? [Json]) {
            let name = c["name"] as? String ?? "?"
            let got = appGrantRowRefusal(try XCTUnwrap(c["row"] as? Json))
            XCTAssertEqual(got, c["why"] as? String, name)
        }
    }

    func testADevelopmentGrantSaysSoInItsDialogLine() throws {
        let row = try XCTUnwrap(try appVectors()["shownCases"] as? [Json]).first { ($0["name"] as? String) == "development build" }!
        let line = try XCTUnwrap(appGrantRowShown(try XCTUnwrap(row["row"] as? Json)))
        XCTAssertTrue(line.hasPrefix("connect development app com.example.app (team ABCDE12345): "), line)
    }

    func testTheSharedGrantDialogTextIsByteExact() throws {
        for c in try XCTUnwrap(try appVectors()["shownCases"] as? [Json]) {
            XCTAssertEqual(appGrantRowShown(try XCTUnwrap(c["row"] as? Json)), c["line"] as? String, c["name"] as? String ?? "?")
        }
    }

    func testTheSharedAppPairBatchesMatchTheMirror() throws {
        for c in try XCTUnwrap(try appVectors()["batchCases"] as? [Json]) {
            let name = c["name"] as? String ?? "?"
            var req: Json = ["op": "decision.sign", "gen": "test0001", "reason": "Gnomon: pair an app", "connId": "conn:01HZZZZZZZZZZZZZZZZZZZZZZA",
                             "approvals": (c["approvals"] as? [String] ?? []), "root": (c["root"] as? [String] ?? [])]
            req["intent"] = c["intent"] as? String
            let expect = try XCTUnwrap(c["expect"] as? Json, name)
            do {
                let batch = try decisionBatch(req)
                XCTAssertEqual(batch.cardKind, "app-pair", name)
                XCTAssertEqual(expect["ok"] as? Bool, true, name)
                XCTAssertEqual(try decisionLine(batch), expect["line"] as? String, name)
            } catch let e as HelperError {
                XCTAssertEqual(expect["ok"] as? Bool, false, name)
                XCTAssertEqual(e.code, expect["code"] as? String, name)
                XCTAssertEqual(e.message, expect["why"] as? String, name)
            }
        }
    }

    // MARK: pairing through decision.sign (one fresh presence, the kernel's caller)

    final class PairRig {
        var prompts: [String] = []
        var rootRows = 0
        lazy var server = Server(
            presence: { [unowned self] reason in
                self.prompts.append(reason)
                return SpyContext()
            },
            signer: { [unowned self] k, _, _, msgs in
                if k == .root { self.rootRows += msgs.count }
                return msgs.map { _ in "c2ln" }
            },
            session: FakeProbe(true),
            caller: CallerGate(probe: probe, acceptDev: false),
            items: MemoryItemStore(),
            certKey: VectorCertKey())
        let probe: FixedCaller
        init(caller: CallerFacts = kernelFacts()) { probe = FixedCaller(caller) }
    }

    func pairRequest(_ c: Json) -> Json {
        var req: Json = ["op": "decision.sign", "gen": "test0001", "reason": "Gnomon: pair an app", "connId": "conn:01HZZZZZZZZZZZZZZZZZZZZZZA",
                         "approvals": (c["approvals"] as? [String] ?? []), "root": (c["root"] as? [String] ?? [])]
        req["intent"] = c["intent"] as? String
        return req
    }

    func testOnePresenceSignsOneGrantAndTheDialogNamesTheApp() throws {
        let c = try XCTUnwrap(try appVectors()["batchCases"] as? [Json]).first { ($0["name"] as? String) == "one grant after the presence" }!
        let r = PairRig()
        let out = try r.server.handle(pairRequest(c))
        XCTAssertEqual(r.prompts.count, 1, "exactly one presence for the pairing")
        XCTAssertEqual(r.rootRows, 2, "the decision row and the grant")
        let shown = try XCTUnwrap(out["shown"] as? String)
        XCTAssertTrue(shown.contains("connect app com.example.app (team ABCDE12345): see sessions with names, ask to show, until 2027-01-31T00:00:00.000Z"))
        XCTAssertTrue(r.prompts[0].hasPrefix(shown + "\n"))
    }

    func testAPairingIsOnlyRaisedByTheVerifiedKernel() throws {
        let c = try XCTUnwrap(try appVectors()["batchCases"] as? [Json]).first { ($0["name"] as? String) == "one grant after the presence" }!
        var stranger = kernelFacts(); stranger.matchedIdentifier = nil
        let r = PairRig(caller: stranger)
        XCTAssertThrowsError(try r.server.handle(pairRequest(c)))
        XCTAssertEqual(r.prompts.count, 0, "no prompt for a caller that is not the kernel")
    }

    func testAnAlteredOrSecondGrantIsRefusedBeforeAnyPrompt() throws {
        let batches = try XCTUnwrap(try appVectors()["batchCases"] as? [Json])
        for name in ["a second grant row", "a grant row the card did not show", "a grant with an unknown field", "a trust row beside the grant"] {
            let c = try XCTUnwrap(batches.first { ($0["name"] as? String) == name })
            let r = PairRig()
            XCTAssertThrowsError(try r.server.handle(pairRequest(c)), name)
            XCTAssertEqual(r.prompts.count, 0, "\(name): no prompt")
            XCTAssertEqual(r.rootRows, 0, "\(name): nothing signed")
        }
    }

    // MARK: the peer token (real connections)

    /// A unix socket listener in a fresh directory; returns the listening fd and the path.
    func listener() throws -> (Int32, String) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("gh-app-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("app.sock").path
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8CString)
        withUnsafeMutableBytes(of: &addr.sun_path) { p in
            for (i, b) in bytes.enumerated() where i < p.count { p[i] = UInt8(bitPattern: b) }
        }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        let bound = withUnsafePointer(to: &addr) { ptr in ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in Darwin.bind(fd, sa, len) } }
        XCTAssertEqual(bound, 0)
        XCTAssertEqual(listen(fd, 4), 0)
        return (fd, path)
    }

    /// Run a python one-liner as a process (no shell, no sandbox): it connects to `path` and runs `body` with socket `s`.
    func connector(_ path: String, _ body: String) throws -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        let code = "import socket,os,sys,subprocess,time\ns=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)\ns.connect(\(String(reflecting: path)))\n\(body)\n"
        p.arguments = ["-I", "-c", code]
        try p.run()
        return p
    }

    func acceptOne(_ fd: Int32) -> Int32 { accept(fd, nil, nil) }

    func testCheckBReadsThePeerOfARealConnection() throws {
        let (l, path) = try listener()
        defer { close(l) }
        let p = try connector(path, "time.sleep(3)")
        let conn = acceptOne(l)
        XCTAssertGreaterThanOrEqual(conn, 0)
        defer { close(conn); p.terminate() }
        let tok = try XCTUnwrap(peerAuditToken(conn))
        XCTAssertEqual(Int32(bitPattern: tok.val.5), p.processIdentifier, "the peer token names the program that connected")
        // check B's read, twice: the same process and the same version while nothing swapped
        let again = try XCTUnwrap(peerAuditToken(conn))
        XCTAssertEqual(tok.val.5, again.val.5)
        XCTAssertEqual(tok.val.7, again.val.7)
    }

    /// The borrowed connection (design P1b), measured with real processes: a connector hands its socket to a genuine child
    /// (/bin/cat) as stdin and stdout, and the child writes through it. The test records which process macOS names on the
    /// accepted socket. It is a fact about the OS, not a success: the design's wording (A and B "name the genuine child")
    /// is checked here against what the peer token says, and the two reads must agree.
    func testABorrowedConnectionRecordsWhatMacOSReports() throws {
        let (l, path) = try listener()
        defer { close(l) }
        let childPidFile = path + ".child"
        let p = try connector(path, "c=subprocess.Popen(['/bin/cat'],stdin=s,stdout=s)\nopen(\(String(reflecting: childPidFile)),'w').write(str(c.pid))\nc.wait()")
        let conn = acceptOne(l)
        XCTAssertGreaterThanOrEqual(conn, 0)
        defer { close(conn); p.terminate() }
        var childPid: Int32 = 0
        for _ in 0..<300 where childPid == 0 {
            if let s = try? String(contentsOfFile: childPidFile, encoding: .utf8), let n = Int32(s) { childPid = n } else { Thread.sleep(forTimeInterval: 0.01) }
        }
        XCTAssertGreaterThan(childPid, 1, "the connector started the genuine child")
        let first = try XCTUnwrap(peerAuditToken(conn))
        let second = try XCTUnwrap(peerAuditToken(conn))
        let pid = Int32(bitPattern: first.val.5)
        XCTAssertEqual(pid, Int32(bitPattern: second.val.5), "A and B read the same process id")
        XCTAssertEqual(first.val.7, second.val.7, "A and B read the same process version")
        // measured on this Mac: the peer token names the program the socket was handed to
        let named = pid == childPid ? "the genuine child" : pid == p.processIdentifier ? "the connector" : "neither (pid \(pid))"
        XCTAssertEqual(pid, childPid, "measured: the peer token names \(named), the process that writes through the socket")
    }

    /// The production probe on a real connection: the app's socket is fd 3 (dup'd here, as the kernel passes it), a real
    /// system program connected to it. Check A must name that program, refuse it (it is not a team-signed app),
    /// and check B must read the same process id and version. Exercises SecCode and the peer token end to end.
    func testTheProductionProbeNamesARealConnectorAndRefusesItWithoutATeam() throws {
        let (l, path) = try listener()
        defer { close(l) }
        let p = try connector(path, "time.sleep(3)")
        let conn = acceptOne(l)
        XCTAssertGreaterThanOrEqual(conn, 0)
        defer { close(conn); p.terminate() }
        XCTAssertGreaterThanOrEqual(dup2(conn, 3), 0)
        defer { close(3) }
        let probe = SystemAppProbe()
        let a = try probe.checkA()
        XCTAssertEqual(a.pid, p.processIdentifier, "check A names the connector")
        // a system program is never a team-signed app: any refusal passes. Measured on this Mac: requirement-failed
        // (the connector is the Xcode command-line shim, which names no team leaf for the requirement)
        guard case .failure = a.result else { return XCTFail("a system program must not pass as an app") }
        let b = try probe.checkB()
        XCTAssertEqual(b.pid, a.pid, "check B reads the same process id")
        XCTAssertEqual(b.pidVersion, a.pidVersion, "check B reads the same process version")
    }

    /// Measurement (not a pass/fail on speed): what check A's signature work costs on real signed Developer ID bundles on this
    /// Mac, through the same requirement text and strict flag the probe uses. Static reads only: no keychain, no process.
    /// Printed as `app-check-timing` lines; skipped when a bundle is absent.
    func testMeasureTheStrictTeamCheckOnRealSignedBundles() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let bundles = [
            root.appendingPathComponent("bin/darwin/GnomonHelper.app"),
            root.deletingLastPathComponent().appendingPathComponent("gnomon/release/Gnomon.app"),
        ]
        var measured = 0
        for url in bundles where FileManager.default.fileExists(atPath: url.path) {
            var sc: SecStaticCode?
            XCTAssertEqual(SecStaticCodeCreateWithPath(url as CFURL, [], &sc), errSecSuccess)
            let code = try XCTUnwrap(sc)
            var info: CFDictionary?
            XCTAssertEqual(SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info), errSecSuccess)
            guard let team = (info as? Json)?[kSecCodeInfoTeamIdentifier as String] as? String else {
                print("app-check-timing \(url.lastPathComponent): not team-signed, not measured")
                continue
            }
            let id = try XCTUnwrap((info as? Json)?[kSecCodeInfoIdentifier as String] as? String)
            var req: SecRequirement?
            XCTAssertEqual(SecRequirementCreateWithString(appRequirement(team: team, identifier: id, developerId: false) as CFString, [], &req), errSecSuccess)
            let t0 = DispatchTime.now().uptimeNanoseconds
            let ok = SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), req) == errSecSuccess
            let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000
            print("app-check-timing \(url.lastPathComponent) team \(team) strict-team-requirement \(ok ? "pass" : "fail") \(String(format: "%.1f", ms)) ms")
            XCTAssertTrue(ok, "a Developer ID bundle of this team passes the strict team requirement")
            measured += 1
        }
        if measured == 0 { throw XCTSkip("no signed bundle found to measure") }
    }

    func testASocketpairNamesItsCreator() {
        var pair: [Int32] = [0, 0]
        XCTAssertEqual(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair), 0)
        defer { close(pair[0]); close(pair[1]) }
        // a socketpair records the process that made it (this test): the token exists and names it
        let tok = peerAuditToken(pair[0])
        XCTAssertEqual(tok.map { Int32(bitPattern: $0.val.5) }, getpid())
    }

    // MARK: H1: the app-check child answers its two checks and nothing else

    final class Counter { var n = 0 }

    func testAppCheckRefusesEveryOpButItsTwoChecksBeforeAnythingRuns() throws {
        let signed = Counter()
        let s = Server(presence: { _ in signed.n += 1; return SpyContext() },
                       signer: { _, _, _, m in signed.n += 1; return m.map { _ in "c2ln" } },
                       session: FakeProbe(true), caller: CallerGate(probe: FixedCaller(), acceptDev: false),
                       items: MemoryItemStore(), certKey: SoftCertKey(),
                       appCheck: AppCheckSession(probe: FakeAppProbe(a: nil, b: nil), witness: { nil }))
        for op in ["sign", "decision.sign", "arm.open", "arm.sign", "key.delete", "key.list", "info", "unlock.drop-all", "anchor.write", "kernel.cert"] {
            XCTAssertThrowsError(try s.handle(["op": op]), op) { e in
                XCTAssertEqual((e as? HelperError)?.code, "bad-request", op)
            }
        }
        XCTAssertEqual(signed.n, 0, "no key, presence or signer was reached")
    }

    // MARK: H5: check B checks the kernel is the one A saw, not the whole kernel again

    final class WitnessBox { var w: KernelWitness? }

    func testCheckBRefusesWhenTheKernelChangedSinceCheckA() throws {
        let box = WitnessBox()
        box.w = KernelWitness(parent: 4242, pid: 4243, pidVersion: 11)
        let fake = FakeAppProbe(a: AppCheckAnswer(pid: 5150, pidVersion: 9, result: .success(try appCheckVerdict(appFacts()).get())), b: (5150, 9))
        let s = AppCheckSession(probe: fake, witness: { box.w })
        _ = try s.answer("app.check.a")
        box.w = KernelWitness(parent: 4242, pid: 4243, pidVersion: 12) // the stdin peer was re-executed between A and B
        XCTAssertThrowsError(try s.answer("app.check.b")) { e in XCTAssertEqual((e as? HelperError)?.code, "caller-refused") }
        XCTAssertEqual(fake.asked, ["a"], "B never reads the peer when the kernel changed")
    }

    func testCheckBAnswersWhenTheKernelIsUnchanged() throws {
        let box = WitnessBox()
        box.w = KernelWitness(parent: 4242, pid: 4243, pidVersion: 11)
        let fake = FakeAppProbe(a: AppCheckAnswer(pid: 5150, pidVersion: 9, result: .success(try appCheckVerdict(appFacts()).get())), b: (5150, 9))
        let s = AppCheckSession(probe: fake, witness: { box.w })
        _ = try s.answer("app.check.a")
        XCTAssertEqual((try s.answer("app.check.b")["check"] as? Json)?["pid"] as? Int, 5150)
    }

    // MARK: H3: a click never approves a root card, in both languages (shared vectors)

    func testTheSharedClickVectorsRefuseRootKindsIncludingAppPair() throws {
        for c in try XCTUnwrap(try appVectors()["clickCases"] as? [Json]) {
            let msg = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(c["approve"] as? String)))
            let want: String? = (c["refused"] as? String)
            XCTAssertEqual(clickApproveRefusal(msg), want, c["name"] as? String ?? "?")
        }
        XCTAssertTrue(clickRootKinds.contains("app-pair"))
    }

    // MARK: H4 and H6: one team-signed copy per class, altered copies, and a tiny unsigned peer

    /// Everything this class copies lives under ~/.cache/gnomon-test (never /tmp, never the repository, never the original).
    /// Removed in tearDown of the class.
    static var cacheDir: URL?
    /// The ONE team-signed copy of the built helper for this class (ditto keeps the signature), made on first use.
    static var sharedCopy: URL?
    /// The ONE tiny unsigned peer program for this class (C, libSystem only: no window server, no bundle lookups).
    static var holdProgram: URL?

    override class func tearDown() {
        if let d = cacheDir { try? FileManager.default.removeItem(at: d) }
        cacheDir = nil
        sharedCopy = nil
        holdProgram = nil
        super.tearDown()
    }

    static let holdSource = """
    #include <unistd.h>
    int main(void) { char b[64]; while (read(0, b, sizeof b) > 0) {} return 0; }
    """

    func repoRoot() -> URL {
        // Tests/gnomon-helper-tests → Tests → darwin → gnomon-helper
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    /// Run a tool, return its status (no shell). Output is discarded.
    @discardableResult
    func run(_ tool: String, _ args: [String]) throws -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        p.waitUntilExit()
        return p.terminationStatus
    }

    /// The team that signed a bundle, or nil when it is ad-hoc or unsigned. Read from the bundle, never assumed.
    func teamOf(_ url: URL) -> String? {
        var sc: SecStaticCode?
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &sc) == errSecSuccess, let c = sc else { return nil }
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(c, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess, let d = info as? Json else { return nil }
        let flags = (d[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        guard flags & 0x2 == 0 else { return nil }     // kSecCodeSignatureAdhoc
        return d[kSecCodeInfoTeamIdentifier as String] as? String
    }

    /// The version the bundle's own Info.plist declares (it changes with every build: never a number written in a test).
    func plistVersion(_ app: URL) throws -> String {
        let data = try Data(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
        let obj = try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any]
        return try XCTUnwrap(obj?["CFBundleShortVersionString"] as? String)
    }

    /// The class's cache directory, created once.
    func classCacheDir() throws -> URL {
        if let d = AppIdentityTests.cacheDir { return d }
        let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".cache/gnomon-test", isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let d = base.appendingPathComponent("appidentity-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        AppIdentityTests.cacheDir = d
        return d
    }

    /// The ONE team-signed copy of the built helper for this class. Skips when the built bundle is absent or not team-signed.
    func sharedHelperCopy() throws -> (app: URL, team: String) {
        let src = repoRoot().appendingPathComponent("bin/darwin/GnomonHelper.app")
        try XCTSkipUnless(FileManager.default.fileExists(atPath: src.path), "no built GnomonHelper.app to copy")
        let team = try XCTUnwrap(teamOf(src), "the built GnomonHelper.app is not team-signed (run the signed build first)")
        if let app = AppIdentityTests.sharedCopy { return (app, team) }
        let dir = try classCacheDir().appendingPathComponent("shared", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let app = dir.appendingPathComponent("GnomonHelper.app")
        XCTAssertEqual(try run("/usr/bin/ditto", [src.path, app.path]), 0)
        XCTAssertEqual(try run("/bin/chmod", ["-R", "u+w", app.path]), 0)
        AppIdentityTests.sharedCopy = app
        return (app, team)
    }

    /// Launching an altered copy makes macOS put up a "GnomonHelper.app is damaged" window for the person at the Mac, and
    /// the window outlives the test: they queue, and each OK shows the next. So nothing here launches one unless asked:
    /// GNOMON_HELPER_ALTERED_LAUNCH=1 swift test --filter AppIdentityTests
    static let alteredLaunchAsked = ProcessInfo.processInfo.environment["GNOMON_HELPER_ALTERED_LAUNCH"] == "1"

    /// An altered copy, made to be launched (one per alteration; the shared copy is never changed). `mutate` changes the
    /// copy only. Skips the test unless the launch was asked for.
    func alteredHelperCopy(_ mutate: (URL) throws -> Void) throws -> URL {
        try XCTSkipUnless(Self.alteredLaunchAsked, "launching an altered copy opens a macOS warning: set GNOMON_HELPER_ALTERED_LAUNCH=1")
        let (shared, _) = try sharedHelperCopy()
        let dir = try classCacheDir().appendingPathComponent("altered-\(UUID().uuidString.prefix(6))", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let app = dir.appendingPathComponent("GnomonHelper.app")
        XCTAssertEqual(try run("/usr/bin/ditto", [shared.path, app.path]), 0)
        XCTAssertEqual(try run("/bin/chmod", ["-R", "u+w", app.path]), 0)
        try mutate(app)
        return app
    }

    /// The tiny unsigned peer, compiled once for the class with /usr/bin/cc (libSystem only).
    func holdProgram() throws -> URL {
        if let h = AppIdentityTests.holdProgram { return h }
        let dir = try classCacheDir().appendingPathComponent("hold", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let src = dir.appendingPathComponent("hold.c")
        try AppIdentityTests.holdSource.write(to: src, atomically: true, encoding: .utf8)
        let exe = dir.appendingPathComponent("hold")
        XCTAssertEqual(try run("/usr/bin/cc", ["-o", exe.path, src.path]), 0)
        AppIdentityTests.holdProgram = exe
        return exe
    }

    func appendByte(_ url: URL) throws {
        let h = try FileHandle(forWritingTo: url)
        try h.seekToEnd()
        try h.write(contentsOf: Data([0x41]))
        try h.close()
    }

    func replaceInFile(_ url: URL, _ from: String, _ to: String) throws {
        let text = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(text.contains(from), "the marker is in the copy")
        try text.replacingOccurrences(of: from, with: to).write(to: url, atomically: false, encoding: .utf8)
    }

    /// A program running as the peer of an accepted socket. The connector execs the program into its own process, so the
    /// process id is the program's, and the token the probe reads names it (measured: AppIdentityTests notes).
    struct PeerHandle {
        let fd: Int32
        let pid: Int32
        let proc: Process
        let exe: String
    }

    /// Start `exe args` as the peer. Returns nil when it did not start (the reason is printed); waits until the process IS `exe`.
    func launchAsPeer(_ exe: URL, _ args: [String]) throws -> PeerHandle? {
        let (l, path) = try listener()
        let pidFile = path + ".pid"
        let argv = ([exe.path] + args).map { String(reflecting: $0) }.joined(separator: ",")
        let p = try connector(path, "open(\(String(reflecting: pidFile)),'w').write(str(os.getpid()))\n"
                                     + "os.dup2(s.fileno(),0)\nos.dup2(s.fileno(),1)\nos.execv(\(String(reflecting: exe.path)),[\(argv)])")
        let started = Date()
        let conn = acceptOne(l)
        XCTAssertGreaterThanOrEqual(conn, 0)
        var pid: Int32 = 0
        for _ in 0..<500 where pid == 0 {
            if let t = try? String(contentsOfFile: pidFile, encoding: .utf8), let n = Int32(t) { pid = n } else { Thread.sleep(forTimeInterval: 0.01) }
        }
        var running = ""
        for _ in 0..<500 where running != exe.path && p.isRunning {
            var buf = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
            let n = proc_pidpath(pid, &buf, UInt32(buf.count))
            running = n > 0 ? String(cString: buf) : ""
            if running != exe.path { Thread.sleep(forTimeInterval: 0.01) }
        }
        let took = Date().timeIntervalSince(started)
        XCTAssertLessThan(took, 10, "the launch took over 10 s")
        addTeardownBlock {
            if p.isRunning { kill(pid, SIGKILL) }
            close(conn)
            close(l)
            p.terminate()
        }
        guard running == exe.path, p.isRunning else {
            print("app-check-peer \(exe.lastPathComponent) did not start (exited: \(!p.isRunning))")
            return nil
        }
        return PeerHandle(fd: conn, pid: pid, proc: p, exe: exe.path)
    }

    /// The production probe on the peer's accepted fd (dup'd to fd 3, as the kernel passes it).
    func probeOn(_ fd: Int32, _ body: (SystemAppProbe) throws -> Void) throws {
        XCTAssertGreaterThanOrEqual(dup2(fd, 3), 0)
        defer { close(3) }
        try body(SystemAppProbe())
    }

    /// Liveness of the peer. A dead peer is never a pass: it is reported with its exit reason.
    func peerDiedReason(_ peer: PeerHandle) -> String? {
        peer.proc.isRunning ? nil : "exit reason \(peer.proc.terminationReason.rawValue) status \(peer.proc.terminationStatus)"
    }

    /// The outcome of check A as the kernel would see it: an answer (with its why) or an unavailable.
    func outcomeOfCheckA(_ probe: SystemAppProbe) -> String {
        do {
            let a = try probe.checkA()
            return "answer \(a.result)"
        } catch let e as HelperError {
            return "unavailable \(e.code): \(e.message)"
        } catch {
            return "other \(error)"
        }
    }

    /// The lookup steps of check A, below the verdict (the same Security calls as SystemAppProbe.checkA, up to the adhoc
    /// flag). Used where a program is ad-hoc (the verdict refuses it before any requirement runs).
    struct LookupSteps {
        let guest: OSStatus
        let signing: OSStatus
        let adhoc: Bool?
    }

    func lookupSteps(_ fd: Int32) -> LookupSteps? {
        guard var tok = peerAuditToken(fd) else { return nil }
        let td = withUnsafeBytes(of: &tok) { Data($0) }
        var code: SecCode?
        let g = SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: td] as CFDictionary, [], &code)
        guard g == errSecSuccess, let c = code else { return LookupSteps(guest: g, signing: -1, adhoc: nil) }
        var info: CFDictionary?
        let s = SecCodeCopySigningInformation(unsafeBitCast(c, to: SecStaticCode.self), SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation), &info)
        var adhoc: Bool?
        if s == errSecSuccess, let d = info as? Json {
            adhoc = ((d[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0) & 0x2 != 0
        }
        return LookupSteps(guest: g, signing: s, adhoc: adhoc)
    }

    /// The unchanged team-signed copy, run as the peer (serve: the mode the built 1.12.0 really has). Alive before AND after
    /// the check; a dead peer fails as "the peer died".
    func testAnUnchangedCopyOfTheHelperAppPassesAsDeveloperId() throws {
        let (app, team) = try sharedHelperCopy()
        let exe = app.appendingPathComponent("Contents/MacOS/gnomon-helper")
        let peer = try XCTUnwrap(try launchAsPeer(exe, ["serve"]), "the unchanged copy did not start")
        XCTAssertNil(peerDiedReason(peer), "the peer died before the check")
        try probeOn(peer.fd) { probe in
            let a = try probe.checkA()
            XCTAssertNil(peerDiedReason(peer), "the peer died during check A")
            XCTAssertEqual(a.pid, peer.pid, "check A names the copy")
            guard case .success(let id) = a.result else { return XCTFail("an unchanged copy must pass: \(a.result)") }
            XCTAssertEqual(id.teamId, team, "the team that signed the built bundle")
            XCTAssertEqual(id.profile, .developerId, "no get-task-allow, hardened runtime, no injection entitlement")
            XCTAssertEqual(probe.lastTeamStatus, errSecSuccess)
            XCTAssertEqual(probe.lastDeveloperIdStatus, errSecSuccess)
            let b = try probe.checkB()
            XCTAssertEqual(b.pid, a.pid)
            XCTAssertEqual(b.pidVersion, a.pidVersion)
            XCTAssertNil(peerDiedReason(peer), "the peer died after check B")
        }
    }

    /// MEASURED: the outcomes of altered copies, run as the peer. Printed as `app-check-h4` lines. Only "answer" or
    /// "unavailable" is accepted here: a crash of the test itself is not.
    func testMeasureWhatCheckACatchesOnAlteredCopies() throws {
        let cases: [(name: String, mutate: (URL) throws -> Void)] = [
            ("embedded-profile-appended-before-launch", { try self.appendByte($0.appendingPathComponent("Contents/embedded.provisionprofile")) }),
            ("info-plist-version-changed-before-launch", { app in
                let v = try self.plistVersion(app)
                try self.replaceInFile(app.appendingPathComponent("Contents/Info.plist"), v, "0.0.1")
            }),
        ]
        for c in cases {
            let app = try alteredHelperCopy(c.mutate)
            guard let peer = try launchAsPeer(app.appendingPathComponent("Contents/MacOS/gnomon-helper"), ["serve"]) else {
                print("app-check-h4 \(c.name): the copy did not start (no process to check)")
                continue
            }
            try probeOn(peer.fd) { probe in
                let got = outcomeOfCheckA(probe)
                print("app-check-h4 \(c.name): \(got.prefix(120)) | team-status \(probe.lastTeamStatus) dev-status \(probe.lastDeveloperIdStatus)")
                XCTAssertTrue(got.hasPrefix("answer") || got.hasPrefix("unavailable"), "\(c.name): \(got)")
            }
        }
    }

    /// MEASURED: one byte flipped inside the code of a copy, run directly (not as a peer). "Does not exit in 5 s" may only
    /// mean that macOS holds it until its warning is answered; it does not show that the program could never run.
    func testAChangedExecutableDoesNotRunNormally() throws {
        let app = try alteredHelperCopy { app in
            let exe = app.appendingPathComponent("Contents/MacOS/gnomon-helper")
            let h = try FileHandle(forUpdating: exe)
            try h.seek(toOffset: 0x10000)
            let byte = try XCTUnwrap(try h.read(upToCount: 1)).first ?? 0
            try h.seek(toOffset: 0x10000)
            try h.write(contentsOf: Data([byte ^ 0xFF]))
            try h.close()
        }
        let p = Process()
        p.executableURL = app.appendingPathComponent("Contents/MacOS/gnomon-helper")
        p.arguments = ["--version"]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        let deadline = Date().addingTimeInterval(5)
        while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
        let exitedBySelf = !p.isRunning
        if p.isRunning { p.terminate() }   // our own child, stopped by the test
        p.waitUntilExit()
        print("app-check-h4 changed-executable exited-by-itself \(exitedBySelf) reason \(p.terminationReason.rawValue) status \(p.terminationStatus)")
        XCTAssertFalse(exitedBySelf, "measured: the one-byte change does not run to completion (it did not exit in 5 s)")
    }

    /// The tiny unsigned peer moved away while it runs. It is ad-hoc, so the verdict refuses it before any requirement runs,
    /// and that refusal is checked first, before the move. After the move the lookup steps are tested below the verdict:
    /// the program must still be alive (else it is a skip with the reason), and the steps must be found, or fail as
    /// no-such-code (-67065, unavailable). Never a requirement status: a move cannot make a refusal.
    func testAPeerMovedAwayWhileRunningIsNeverARefusal() throws {
        let hold = try holdProgram()
        let dir = try classCacheDir().appendingPathComponent("moved-\(UUID().uuidString.prefix(6))", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let exe = dir.appendingPathComponent("hold-peer")
        try FileManager.default.copyItem(at: hold, to: exe)
        let peer = try XCTUnwrap(try launchAsPeer(exe, []), "the peer did not start")
        XCTAssertNil(peerDiedReason(peer), "the peer died before the move")
        try probeOn(peer.fd) { probe in
            let before = outcomeOfCheckA(probe)
            XCTAssertTrue(before.hasPrefix("answer failure(gnomon_helper.AppCheckRefusal.adHoc)"), "ad-hoc is refused first: \(before)")
        }
        guard let steps = lookupSteps(peer.fd) else { throw XCTSkip("no peer token before the move") }
        XCTAssertEqual(steps.guest, errSecSuccess)
        XCTAssertEqual(steps.adhoc, true, "the peer is ad-hoc (its identity is refused, not moved)")
        try FileManager.default.moveItem(at: exe, to: dir.appendingPathComponent("moved-hold"))
        Thread.sleep(forTimeInterval: 0.5)
        if let why = peerDiedReason(peer) { throw XCTSkip("the peer died after the move: \(why)") }
        guard let after = lookupSteps(peer.fd) else { throw XCTSkip("the peer's token is gone after the move (the peer closed the socket)") }
        print("app-check-h6 moved-hold guest \(after.guest) signing \(after.signing) adhoc \(String(describing: after.adhoc))")
        XCTAssertTrue(after.guest == errSecSuccess || after.guest == -67065, "a moved peer is found or no-such-code: \(after.guest)")
        XCTAssertTrue(after.signing == errSecSuccess || after.signing == -67065, "a moved peer's signing is read or no-such-code: \(after.signing)")
        XCTAssertFalse(appSignatureRefusalStatuses.contains(after.guest) || appSignatureRefusalStatuses.contains(after.signing), "a move is never a signature refusal")
        if after.signing == errSecSuccess { XCTAssertEqual(after.adhoc, true, "the identity is unchanged by the move") }
    }

    /// The peer dies or the token is gone: unavailable, never a pass. (A python connector that exits.)
    func testADeadPeerIsUnavailable() throws {
        let (l, path) = try listener()
        defer { close(l) }
        let p = try connector(path, "pass")
        let conn = acceptOne(l)
        XCTAssertGreaterThanOrEqual(conn, 0)
        defer { close(conn) }
        p.waitUntilExit()
        try probeOn(conn) { probe in
            XCTAssertThrowsError(try probe.checkA()) { e in
                XCTAssertEqual((e as? HelperError)?.code, "unavailable", "a peer that is gone could not be checked: never a refusal")
            }
        }
    }

    /// Timing of check A and check B for the unchanged copy, idle and under four busy threads. Alive asserted.
    func testMeasureCheckAAndBIdleAndUnderLoad() throws {
        let (app, _) = try sharedHelperCopy()
        let peer = try XCTUnwrap(try launchAsPeer(app.appendingPathComponent("Contents/MacOS/gnomon-helper"), ["serve"]), "the copy did not start")
        final class Flag { var on = true }
        func measure(_ probe: SystemAppProbe, _ n: Int) throws -> (a: Double, b: Double) {
            var a = 0.0, b = 0.0
            for _ in 0..<n {
                let t0 = DispatchTime.now().uptimeNanoseconds
                _ = try probe.checkA()
                let t1 = DispatchTime.now().uptimeNanoseconds
                _ = try probe.checkB()
                let t2 = DispatchTime.now().uptimeNanoseconds
                a += Double(t1 - t0) / 1_000_000
                b += Double(t2 - t1) / 1_000_000
            }
            return (a / Double(n), b / Double(n))
        }
        try probeOn(peer.fd) { probe in
            let idle = try measure(probe, 10)
            let flag = Flag()
            let group = DispatchGroup()
            for _ in 0..<4 {
                DispatchQueue.global().async(group: group) { while flag.on { _ = sqrt(Double.random(in: 1...2)) } }
            }
            let loaded = try measure(probe, 10)
            flag.on = false
            group.wait()
            XCTAssertNil(peerDiedReason(peer), "the peer died during the measurement")
            print(String(format: "app-check-timing copy-of-GnomonHelper idle A %.1f ms B %.2f ms | 4 busy threads A %.1f ms B %.2f ms", idle.a, idle.b, loaded.a, loaded.b))
        }
    }
}
