// p16-wrapper-peertoken probe tool (P-C1, arky-8.2.4-plan.md §C). The stand-in for helper 1.12.0's
// `WrapperIdentity.swift`: NOT the product helper, never signed gnomon.helper.
//
//   wrapper-check <requirement>   fd 3 must be the kernel channel the SEA (the kernel stand-in) inherited from the app
//                                 (the wrapper stand-in) and passed down as fd 3. It reads LOCAL_PEERTOKEN on fd 3 ONCE,
//                                 closes fd 3 (it never reads the channel), and checks, as the helper will:
//                                   - the token's pid equals the SEA's e_ppid (sysctl), which is not 1;
//                                   - that e_ppid is unchanged after the check;
//                                   - SecCodeCheckValidity(kSecCSStrictValidate) against <requirement>;
//                                   - hardened runtime, no get-task-allow, no disable-library-validation or
//                                     allow-dyld-environment-variables entitlement, not ad-hoc.
// Prints ONE JSON line. `accept` is the helper's verdict; every input to it is in the line.
import Foundation
import Security

func emit(_ d: [String: Any]) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    exit((d["ok"] as? Bool) == true ? 0 : 1)
}

func parentOf(_ pid: pid_t) -> pid_t {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return -1 }
    return info.kp_eproc.e_ppid
}

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, args[0] == "wrapper-check" else { emit(["ok": false, "error": "usage: wrapper-check <requirement>"]) }
let fd: Int32 = 3
var out: [String: Any] = ["requirement": args[1], "pid": getpid(), "seaPid": getppid()]
let seaPid = getppid()
let seaPpidBefore = parentOf(seaPid)
out["seaPpid"] = seaPpidBefore
var st = stat()
guard fstat(fd, &st) == 0 else { emit(out.merging(["ok": false, "stage": "fd3", "errno": errno]) { a, _ in a }) }
out["fd3IsSocket"] = (st.st_mode & S_IFMT) == S_IFSOCK
var type: Int32 = 0
var tlen = socklen_t(MemoryLayout<Int32>.size)
getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &tlen)
out["soType"] = type == SOCK_STREAM ? "stream" : "\(type)"
var ss = sockaddr_storage()
var slen = socklen_t(MemoryLayout<sockaddr_storage>.size)
let gn = withUnsafeMutablePointer(to: &ss) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &slen) } }
out["family"] = gn == 0 ? (Int32(ss.ss_family) == AF_UNIX ? "unix" : "\(ss.ss_family)") : "getsockname errno \(errno)"
var tok = audit_token_t()
var toklen = socklen_t(MemoryLayout<audit_token_t>.size)
let tst = getsockopt(fd, 0, 0x006, &tok, &toklen) // SOL_LOCAL, LOCAL_PEERTOKEN
let terr = errno
close(fd) // read once, then close: the tool never reads the channel
out["fd3ClosedAfterToken"] = fcntl(fd, F_GETFD) == -1
guard tst == 0 else { emit(out.merging(["ok": false, "stage": "LOCAL_PEERTOKEN", "errno": terr, "accept": false]) { a, _ in a }) }
let tokenPid = Int32(bitPattern: tok.val.5)
out["tokenPid"] = tokenPid
out["tokenPidIsSeaPpid"] = tokenPid == seaPpidBefore
let tokData = withUnsafeBytes(of: &tok) { Data($0) }
var code: SecCode?
let gst = SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokData] as CFDictionary, [], &code)
out["guestStatus"] = Int(gst)
var valid = false
if gst == errSecSuccess, let c = code {
    var req: SecRequirement?
    if SecRequirementCreateWithString(args[1] as CFString, [], &req) == errSecSuccess, let r = req {
        let v = SecCodeCheckValidity(c, SecCSFlags(rawValue: kSecCSStrictValidate), r)
        out["validity"] = Int(v)
        valid = v == errSecSuccess
    } else { out["validity"] = "bad requirement" }
    var info: CFDictionary?
    let flags = SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSDynamicInformation | kSecCSRequirementInformation)
    if SecCodeCopySigningInformation(unsafeBitCast(c, to: SecStaticCode.self), flags, &info) == errSecSuccess, let d = info as? [String: Any] {
        let sigFlags = (d[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        let ents = d[kSecCodeInfoEntitlementsDict as String] as? [String: Any] ?? [:]
        out["peerIdentifier"] = d[kSecCodeInfoIdentifier as String] as? String ?? NSNull()
        out["peerTeam"] = d[kSecCodeInfoTeamIdentifier as String] as? String ?? NSNull()
        out["adhoc"] = sigFlags & 0x2 != 0
        out["hardenedRuntime"] = sigFlags & 0x10000 != 0
        out["getTaskAllow"] = (ents["com.apple.security.get-task-allow"] as? Bool) == true
        out["badEntitlements"] = ["com.apple.security.cs.disable-library-validation", "com.apple.security.cs.allow-dyld-environment-variables"].filter { (ents[$0] as? Bool) == true }
        out["cdhash"] = (d[kSecCodeInfoUnique as String] as? Data ?? Data()).map { String(format: "%02x", $0) }.joined()
    }
}
out["valid"] = valid
let seaPpidAfter = parentOf(seaPid)
out["seaPpidAfter"] = seaPpidAfter
out["ppidStable"] = seaPpidAfter == seaPpidBefore
var why: [String] = []
if !(out["tokenPidIsSeaPpid"] as? Bool ?? false) { why.append("token-pid-not-parent") }
if seaPpidBefore == 1 { why.append("orphaned") }
if seaPpidAfter != seaPpidBefore { why.append("ppid-changed") }
if !valid { why.append("requirement") }
if out["adhoc"] as? Bool ?? true { why.append("adhoc") }
if !(out["hardenedRuntime"] as? Bool ?? false) { why.append("no-hardened-runtime") }
if out["getTaskAllow"] as? Bool ?? false { why.append("get-task-allow") }
if !((out["badEntitlements"] as? [String]) ?? []).isEmpty { why.append("bad-entitlements") }
out["why"] = why
out["accept"] = why.isEmpty
emit(out.merging(["ok": true]) { a, _ in a })
