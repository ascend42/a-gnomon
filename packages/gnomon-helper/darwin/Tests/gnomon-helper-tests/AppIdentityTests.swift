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

    func testADeadProcessIsARefusalNotAnUnavailable() {
        var f = appFacts(); f.codeFound = false
        XCTAssertEqual(why(f), "process-gone")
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
                       ["process-gone", "ad-hoc", "no-team", "bad-team", "bad-identifier", "requirement-failed"])
    }

    // MARK: the session (A once, then B once)

    func session(a: AppCheckAnswer?, b: (pid: Int32, pidVersion: Int32)?) -> (AppCheckSession, FakeAppProbe) {
        let p = FakeAppProbe(a: a, b: b)
        return (AppCheckSession(probe: p), p)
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
        let s = server(appCheck: AppCheckSession(probe: fake))
        XCTAssertEqual((try s.handle(["op": "app.check.a"])["check"] as? Json)?["ok"] as? Bool, true)
        XCTAssertEqual((try s.handle(["op": "app.check.b"])["check"] as? Json)?["ok"] as? Bool, true)
        // a caller that is not the kernel is refused before any check runs
        var stranger = kernelFacts(); stranger.matchedIdentifier = nil
        let fake2 = FakeAppProbe(a: AppCheckAnswer(pid: 1, pidVersion: 1, result: .failure(.adHoc)), b: (1, 1))
        let s2 = server(caller: stranger, appCheck: AppCheckSession(probe: fake2))
        XCTAssertThrowsError(try s2.handle(["op": "app.check.a"]))
        XCTAssertEqual(fake2.asked, [], "a refused caller never reaches the probe")
    }

    func testOtherModesDoNotHaveTheAppChecks() {
        let s = server(appCheck: nil)
        XCTAssertThrowsError(try s.handle(["op": "app.check.a"])) { e in
            XCTAssertEqual((e as? HelperError)?.code, "bad-request")
        }
    }

    // MARK: the grant row (shared vectors)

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
            guard let team = (info as? Json)?[kSecCodeInfoTeamIdentifier as String] as? String else { continue } // an unsigned local build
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
}
