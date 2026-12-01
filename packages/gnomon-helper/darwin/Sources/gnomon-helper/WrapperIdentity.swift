// gnomon-helper (darwin) 1.12.0 — the WRAPPER IDENTITY (TD-2026-11-30-560, arky-8.2.4-plan.md §C step 3; spec G-HLP-05,
// G-HLP-06; probe P-C1 p16-wrapper-peertoken). Is the kernel that spawned this helper itself the child of the signed
// Gnomon.app (the Tauri wrapper, `gnomon.wrapper`)?
//
// The wrapper's kernel channel is a socketpair: the kernel's fd 0 / fd 1 are one end, the wrapper holds the other. In
// `--wrapper` mode the kernel passes its fd 0 to this helper as fd 3 (kernel/identity/helper.ts). At STARTUP (main.swift,
// `serve` only) the helper:
//   1. if fd 3 is a unix socket, reads LOCAL_PEERTOKEN on it ONCE — the audit token of the socketpair's other end, the
//      wrapper — and records the kernel's e_ppid at that moment;
//   2. closes fd 3 at once. It never reads or writes the channel. (fd 3 that is no socket is not the channel: left alone.)
// The op `wrapper.identity` answers only after `caller.require()` (the verified kernel, G-HLP-03), and refuses unless:
//   - the token's pid equals the verified kernel's e_ppid, which is not 1 (an orphaned kernel is never app-bound);
//   - that e_ppid is the same at startup, before the check and after it (no parent swap);
//   - not ad-hoc; SecCodeCheckValidity(kSecCSStrictValidate) passes on the token's code (pidversion-bound: a reused pid
//     never passes) against `kernelRequirementBase and identifier "gnomon.wrapper"`; `gnomon.wrapper.dev` only in a dev
//     helper (-DGNOMON_HELPER_DEV, F9), never in a release helper;
//   - hardened runtime, no get-task-allow;
//   - no disable-library-validation or allow-dyld-environment-variables entitlement (dylib injection).
// The verdict is pure (wrapperRefusal, driven by facts in XCTest); the production probe only measures.

import Darwin
import Foundation
import Security

let wrapperReleaseIdentifier = "gnomon.wrapper"
let wrapperDevIdentifier = "gnomon.wrapper.dev"
func wrapperRequirement(_ identifier: String) -> String { "\(kernelRequirementBase) and identifier \"\(identifier)\"" }

/// The entitlements that would let another library or dyld environment into the wrapper: any of them refuses.
let wrapperForbiddenEntitlements = [
    "com.apple.security.cs.disable-library-validation",
    "com.apple.security.cs.allow-dyld-environment-variables",
]

/// The closed `why` set (mirror of WRAPPER_IDENTITY_REASONS in gnomon-contracts src/event.ts, minus `helper-old`,
/// which only the kernel can say). Raw values are the wire strings.
enum WrapperRefusal: String, CaseIterable {
    case noChannel = "no-channel"
    case pidMismatch = "pid-mismatch"
    case orphaned
    case ppidChanged = "ppid-changed"
    case requirementFailed = "requirement-failed"
    case runtimeFlags = "runtime-flags"
    case entitlements
    case adHoc = "ad-hoc"
    case devIdentifier = "dev-identifier"
    case helperError = "helper-error"
}

/// What the wrapper check measured (production: SystemWrapperProbe; tests: literal facts).
struct WrapperFacts {
    /// fd 3 was a unix socket at startup and LOCAL_PEERTOKEN read on it.
    var channel = true
    var tokenPid: Int32 = 0
    /// The verified kernel (caller.require()).
    var kernelPid: Int32 = 0
    /// The kernel's e_ppid at helper startup (when the token was read), before the code check and after it.
    var kernelPpidAtStart: Int32 = 0
    var kernelPpidBefore: Int32 = 0
    var kernelPpidAfter: Int32 = 0
    /// The token's code could be looked up and its signing information read.
    var codeFound = true
    /// The identifier whose full requirement the running code passed (strict); nil = neither.
    var matchedIdentifier: String?
    var teamId: String?
    var adhoc = false
    var hardenedRuntime = true
    var getTaskAllow = false
    var entitlements: [String] = []
    var cdhash = ""
}

/// The identity a passing check reports (approval.click.armed{wrapperCdhash}).
struct WrapperIdentity: Equatable {
    let identifier: String
    let teamId: String
    let cdhash: String
    let pid: Int32
}

/// THE rule (pure). .success = the kernel is the child of the signed wrapper.
func wrapperVerdict(_ f: WrapperFacts, acceptDev: Bool) -> Result<WrapperIdentity, WrapperRefusalError> {
    func no(_ r: WrapperRefusal) -> Result<WrapperIdentity, WrapperRefusalError> { .failure(WrapperRefusalError(r)) }
    guard f.channel else { return no(.noChannel) }
    guard f.kernelPpidAtStart != 1, f.kernelPpidBefore != 1, f.kernelPpidAfter != 1 else { return no(.orphaned) }
    guard f.tokenPid > 1, f.tokenPid == f.kernelPpidBefore else { return no(.pidMismatch) }
    guard f.kernelPpidAtStart == f.kernelPpidBefore, f.kernelPpidAfter == f.kernelPpidBefore else { return no(.ppidChanged) }
    guard f.codeFound else { return no(.helperError) }
    guard !f.adhoc else { return no(.adHoc) }
    guard let id = f.matchedIdentifier, id == wrapperReleaseIdentifier || id == wrapperDevIdentifier else { return no(.requirementFailed) }
    // strict pairing (Aegis L1, mirrors kernel/identity/helper.ts readWrapperIdentity): a release helper matches only
    // gnomon.wrapper, a dev helper only gnomon.wrapper.dev
    guard id == wrapperReleaseIdentifier || acceptDev else { return no(.devIdentifier) }
    guard id == wrapperDevIdentifier || !acceptDev else { return no(.requirementFailed) }
    guard f.hardenedRuntime, !f.getTaskAllow else { return no(.runtimeFlags) }
    guard f.entitlements.allSatisfy({ !wrapperForbiddenEntitlements.contains($0) }) else { return no(.entitlements) }
    guard fullMatch(f.cdhash, "^(?:[0-9a-f]{40}|[0-9a-f]{64})$"), let team = f.teamId, fullMatch(team, "^[A-Z0-9]{10}$") else { return no(.helperError) }
    return .success(WrapperIdentity(identifier: id, teamId: team, cdhash: f.cdhash, pid: f.tokenPid))
}

struct WrapperRefusalError: Error, Equatable {
    let why: WrapperRefusal
    init(_ why: WrapperRefusal) { self.why = why }
}

/// The op's `identity` object: exactly the wrapper.identity log row's fields (contracts event.ts).
func wrapperIdentityReply(_ f: WrapperFacts, acceptDev: Bool) -> Json {
    switch wrapperVerdict(f, acceptDev: acceptDev) {
    case .success(let w):
        return ["ok": true, "identifier": w.identifier, "teamId": w.teamId, "cdhash": w.cdhash, "pid": Int(w.pid)]
    case .failure(let e):
        return ["ok": false, "why": e.why.rawValue]
    }
}

protocol WrapperProbe {
    /// Measures the wrapper facts for the verified kernel `kernelPid`.
    func facts(kernelPid: Int32) -> WrapperFacts
}

/// No channel was handed over (every mode but `--wrapper` with a socket stdin, `once`, tests).
struct NoWrapperChannel: WrapperProbe {
    func facts(kernelPid: Int32) -> WrapperFacts {
        var f = WrapperFacts()
        f.channel = false
        f.kernelPid = kernelPid
        return f
    }
}

// MARK: production probe

/// The e_ppid of `pid` (sysctl KERN_PROC_PID); -1 when the process is gone.
func parentPid(of pid: Int32) -> Int32 {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard pid > 0, sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return -1 }
    return info.kp_eproc.e_ppid
}

/// What startup took from fd 3: the peer's audit token (nil = no channel) and the kernel's e_ppid then.
struct WrapperChannelCapture {
    let token: audit_token_t?
    let kernelPid: Int32
    let kernelPpidAtStart: Int32

    /// Run ONCE at startup (main.swift, `serve`), before any other fd is opened: if fd 3 is a socket, read
    /// LOCAL_PEERTOKEN once; then close it (G-HLP-06). Never reads the channel.
    static func takeFd3() -> WrapperChannelCapture {
        let fd: Int32 = 3
        let kernel = getppid()
        let ppid = parentPid(of: kernel)
        var st = stat()
        guard fstat(fd, &st) == 0 else { return WrapperChannelCapture(token: nil, kernelPid: kernel, kernelPpidAtStart: ppid) }
        // not a socket: not the channel, and not ours to close
        guard (st.st_mode & S_IFMT) == S_IFSOCK else { return WrapperChannelCapture(token: nil, kernelPid: kernel, kernelPpidAtStart: ppid) }
        let token = peerAuditToken(fd)
        close(fd)
        return WrapperChannelCapture(token: token, kernelPid: kernel, kernelPpidAtStart: ppid)
    }
}

final class SystemWrapperProbe: WrapperProbe {
    let capture: WrapperChannelCapture
    init(_ capture: WrapperChannelCapture) { self.capture = capture }

    func facts(kernelPid: Int32) -> WrapperFacts {
        var f = measure(kernelPid: kernelPid)
        if f.channel { f.kernelPpidAfter = parentPid(of: kernelPid) } // after the code check
        return f
    }

    private func measure(kernelPid: Int32) -> WrapperFacts {
        var f = WrapperFacts()
        f.kernelPid = kernelPid
        guard var tok = capture.token else { f.channel = false; return f }
        f.tokenPid = Int32(bitPattern: tok.val.5)
        // the startup e_ppid counts only for the kernel the verified caller is (it is this helper's parent, G-HLP-03)
        f.kernelPpidAtStart = capture.kernelPid == kernelPid ? capture.kernelPpidAtStart : -1
        f.kernelPpidBefore = parentPid(of: kernelPid)
        let tokData = withUnsafeBytes(of: &tok) { Data($0) }
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokData] as CFDictionary, [], &code) == errSecSuccess, let c = code else {
            f.codeFound = false
            return f
        }
        let strict = SecCSFlags(rawValue: kSecCSStrictValidate)
        for id in [wrapperReleaseIdentifier, wrapperDevIdentifier] {
            var req: SecRequirement?
            guard SecRequirementCreateWithString(wrapperRequirement(id) as CFString, [], &req) == errSecSuccess, let r = req else { continue }
            if SecCodeCheckValidity(c, strict, r) == errSecSuccess { f.matchedIdentifier = id; break }
        }
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation | kSecCSRequirementInformation)
        guard SecCodeCopySigningInformation(unsafeBitCast(c, to: SecStaticCode.self), flags, &info) == errSecSuccess, let d = info as? Json else {
            f.codeFound = false
            return f
        }
        let sigFlags = (d[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        f.adhoc = sigFlags & 0x2 != 0                  // kSecCodeSignatureAdhoc
        f.hardenedRuntime = sigFlags & 0x10000 != 0    // kSecCodeSignatureRuntime
        let ents = d[kSecCodeInfoEntitlementsDict as String] as? Json ?? [:]
        f.getTaskAllow = (ents["com.apple.security.get-task-allow"] as? Bool) == true
        f.entitlements = ents.compactMap { k, v in (v as? Bool) == true ? k : nil }.sorted()
        f.teamId = d[kSecCodeInfoTeamIdentifier as String] as? String
        f.cdhash = hex(d[kSecCodeInfoUnique as String] as? Data ?? Data())
        return f
    }
}
