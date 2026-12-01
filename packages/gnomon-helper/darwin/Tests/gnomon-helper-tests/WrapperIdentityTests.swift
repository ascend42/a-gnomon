// gnomon-helper 1.12.0 (G-HLP-05, G-HLP-06; TD-2026-11-30-560): the wrapper identity falsifiers. wrapperVerdict is
// pure and driven by facts; the op is driven through Server with a fixed caller and a fixed wrapper probe.

import Foundation
import XCTest
@testable import gnomon_helper

/// The facts of the signed release wrapper whose child is the verified kernel (pid 4242, CallerTests kernelFacts).
func wrapperFacts() -> WrapperFacts {
    var f = WrapperFacts()
    f.tokenPid = 900
    f.kernelPid = 4242
    f.kernelPpidAtStart = 900
    f.kernelPpidBefore = 900
    f.kernelPpidAfter = 900
    f.matchedIdentifier = wrapperReleaseIdentifier
    f.teamId = "SW4BMQ8PNL"
    f.cdhash = String(repeating: "cd", count: 20)
    return f
}

final class FixedWrapper: WrapperProbe {
    var f: WrapperFacts
    var askedFor: [Int32] = []
    init(_ f: WrapperFacts = wrapperFacts()) { self.f = f }
    func facts(kernelPid: Int32) -> WrapperFacts {
        askedFor.append(kernelPid)
        return f
    }
}

final class WrapperIdentityTests: XCTestCase {
    func why(_ f: WrapperFacts, acceptDev: Bool = false) -> String? {
        if case .failure(let e) = wrapperVerdict(f, acceptDev: acceptDev) { return e.why.rawValue }
        return nil
    }

    func testTheSignedReleaseWrapperPasses() {
        XCTAssertEqual(try wrapperVerdict(wrapperFacts(), acceptDev: false).get(),
                       WrapperIdentity(identifier: "gnomon.wrapper", teamId: "SW4BMQ8PNL", cdhash: String(repeating: "cd", count: 20), pid: 900))
        XCTAssertEqual(wrapperIdentityReply(wrapperFacts(), acceptDev: false) as NSDictionary,
                       ["ok": true, "identifier": "gnomon.wrapper", "teamId": "SW4BMQ8PNL", "cdhash": String(repeating: "cd", count: 20), "pid": 900] as NSDictionary)
    }

    func testTheRequirementIsHardcoded() {
        XCTAssertEqual(wrapperRequirement(wrapperReleaseIdentifier), "\(kernelRequirementBase) and identifier \"gnomon.wrapper\"")
        XCTAssertTrue(kernelRequirementBase.hasPrefix("anchor apple generic"), "never the identifier alone: ad-hoc never passes")
        XCTAssertFalse(helperAcceptsDevKernel, "swift test builds the release helper")
    }

    func testEveryWhyIsInTheContractSet() {
        // mirror of WRAPPER_IDENTITY_REASONS (gnomon-contracts event.ts); helper-old is the kernel's alone
        let contract = ["no-channel", "helper-old", "pid-mismatch", "orphaned", "ppid-changed", "requirement-failed", "runtime-flags", "entitlements", "ad-hoc", "dev-identifier", "helper-error"]
        XCTAssertEqual(Set(WrapperRefusal.allCases.map(\.rawValue)), Set(contract).subtracting(["helper-old"]))
    }

    func testNoChannelRefuses() {
        var f = wrapperFacts(); f.channel = false
        XCTAssertEqual(why(f), "no-channel")
        XCTAssertEqual(why(NoWrapperChannel().facts(kernelPid: 4242)), "no-channel")
    }

    func testAWrongPidRefuses() {
        var f = wrapperFacts(); f.tokenPid = 901 // a process that made its own socketpair, not the kernel's parent
        XCTAssertEqual(why(f), "pid-mismatch")
        f.tokenPid = 0
        XCTAssertEqual(why(f), "pid-mismatch")
    }

    func testPpidOneRefuses() {
        // the wrapper exited: the kernel is orphaned (P-C1 e)
        var f = wrapperFacts(); f.kernelPpidBefore = 1; f.kernelPpidAfter = 1; f.tokenPid = 1
        XCTAssertEqual(why(f), "orphaned")
        f = wrapperFacts(); f.kernelPpidAfter = 1
        XCTAssertEqual(why(f), "orphaned")
        f = wrapperFacts(); f.kernelPpidAtStart = 1
        XCTAssertEqual(why(f), "orphaned")
    }

    func testAParentSwapRefuses() {
        var f = wrapperFacts(); f.kernelPpidAfter = 777
        XCTAssertEqual(why(f), "ppid-changed")
        f = wrapperFacts(); f.kernelPpidAtStart = 777
        XCTAssertEqual(why(f), "ppid-changed")
    }

    func testAdHocRefuses() {
        var f = wrapperFacts(); f.adhoc = true
        XCTAssertEqual(why(f), "ad-hoc")
        f.matchedIdentifier = nil
        XCTAssertEqual(why(f), "ad-hoc")
    }

    func testAWrongIdentifierRefuses() {
        var f = wrapperFacts(); f.matchedIdentifier = nil // e.g. gnomon.wrapper.probe, python3, zsh
        XCTAssertEqual(why(f), "requirement-failed")
        f.matchedIdentifier = "gnomon.kernel"
        XCTAssertEqual(why(f), "requirement-failed")
    }

    func testADevWrapperOnAReleaseHelperRefuses() {
        var f = wrapperFacts(); f.matchedIdentifier = wrapperDevIdentifier
        XCTAssertEqual(why(f, acceptDev: false), "dev-identifier")
        XCTAssertEqual((try? wrapperVerdict(f, acceptDev: true).get())?.identifier, "gnomon.wrapper.dev", "F9: a dev helper only")
    }

    func testAReleaseWrapperOnADevHelperRefuses() {
        // Aegis L1: a dev helper matches only gnomon.wrapper.dev (strict pairing, as the kernel holds it)
        XCTAssertEqual(why(wrapperFacts(), acceptDev: true), "requirement-failed")
        XCTAssertNotNil(try? wrapperVerdict(wrapperFacts(), acceptDev: false).get())
    }

    func testGetTaskAllowAndNoHardenedRuntimeRefuse() {
        var f = wrapperFacts(); f.getTaskAllow = true
        XCTAssertEqual(why(f), "runtime-flags")
        f = wrapperFacts(); f.hardenedRuntime = false
        XCTAssertEqual(why(f), "runtime-flags")
    }

    func testEntitlementExceptionsRefuse() {
        for e in wrapperForbiddenEntitlements {
            var f = wrapperFacts(); f.entitlements = ["com.apple.security.network.client", e]
            XCTAssertEqual(why(f), "entitlements", e)
        }
        var f = wrapperFacts(); f.entitlements = ["com.apple.security.network.client"]
        XCTAssertNil(why(f))
    }

    func testUnknownCodeOrBadIdentityIsAHelperError() {
        var f = wrapperFacts(); f.codeFound = false
        XCTAssertEqual(why(f), "helper-error")
        f = wrapperFacts(); f.cdhash = ""
        XCTAssertEqual(why(f), "helper-error")
        f = wrapperFacts(); f.teamId = nil
        XCTAssertEqual(why(f), "helper-error")
    }

    // MARK: the op

    func server(caller: CallerFacts = kernelFacts(), wrapper: FixedWrapper, acceptDev: Bool = false) -> Server {
        Server(presence: { _ in SpyContext() }, signer: { _, _, _, m in m.map { _ in "c2ln" } }, session: FakeProbe(true),
               caller: CallerGate(probe: FixedCaller(caller), acceptDev: false), items: MemoryItemStore(), certKey: SoftCertKey(),
               wrapper: wrapper, wrapperAcceptsDev: acceptDev)
    }

    func testTheOpAnswersTheVerifiedKernelWithTheIdentityObject() throws {
        let w = FixedWrapper()
        let r = try server(wrapper: w).handle(["op": "wrapper.identity"])
        XCTAssertEqual((r["identity"] as? Json)?["ok"] as? Bool, true)
        XCTAssertEqual((r["identity"] as? Json)?["cdhash"] as? String, String(repeating: "cd", count: 20))
        XCTAssertEqual(w.askedFor, [4242], "measured for the verified kernel's pid")
        var bad = wrapperFacts(); bad.tokenPid = 1234
        let r2 = try server(wrapper: FixedWrapper(bad)).handle(["op": "wrapper.identity"])
        XCTAssertEqual(r2["identity"] as? NSDictionary, ["ok": false, "why": "pid-mismatch"] as NSDictionary)
    }

    func testTheOpAnswersOnlyAfterTheCallerCheck() {
        var notKernel = kernelFacts(); notKernel.matchedIdentifier = nil
        let w = FixedWrapper()
        XCTAssertEqual(errorCode { try self.server(caller: notKernel, wrapper: w).handle(["op": "wrapper.identity"]) }, "caller-refused")
        XCTAssertEqual(w.askedFor, [], "nothing is measured for a refused caller")
    }

    func testTheReleaseServerRefusesADevWrapper() throws {
        var dev = wrapperFacts(); dev.matchedIdentifier = wrapperDevIdentifier
        let r = try server(wrapper: FixedWrapper(dev)).handle(["op": "wrapper.identity"])
        XCTAssertEqual((r["identity"] as? Json)?["why"] as? String, "dev-identifier")
    }

    func testTheRealProbeWithNoChannelRefuses() {
        // under `swift test` no capture was taken (only `serve` takes fd 3): the production default is no-channel
        XCTAssertEqual(why(SystemWrapperProbe(WrapperChannelCapture(token: nil, kernelPid: getppid(), kernelPpidAtStart: parentPid(of: getppid()))).facts(kernelPid: getppid())), "no-channel")
        XCTAssertEqual(parentPid(of: getpid()), getppid())
        XCTAssertEqual(parentPid(of: -5), -1)
    }
}
