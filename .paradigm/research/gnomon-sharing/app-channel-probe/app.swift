import CryptoKit
import Foundation
// the app side of sections 2.2 and 2.3, CryptoKit only; one JSON object per line on stdin/stdout
func out(_ o: [String: Any]) { print(String(data: try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes]), encoding: .utf8)!); fflush(stdout) }
func inp() -> [String: Any] { try! JSONSerialization.jsonObject(with: Data(readLine()!.utf8)) as! [String: Any] }
func lines(_ a: [String]) -> Data { Data(a.joined(separator: "\n").utf8) }
func hex(_ d: some Sequence<UInt8>) -> String { d.map { String(format: "%02x", $0) }.joined() }
func fail(_ s: String) -> Never { out(["fail": s]); exit(0) }
let mode = CommandLine.arguments[1]
let appKey = P256.Signing.PrivateKey(), eph = P256.KeyAgreement.PrivateKey()
let pub = appKey.publicKey.x963Representation.base64EncodedString(), ce = eph.publicKey.x963Representation.base64EncodedString()
let subject = mode == "pair" ? pub : "app:01HZZZZZZZZZZZZZZZZZZZZZZZ"
let commit = Data(SHA256.hash(data: lines(["gnomon:app-commit:v1", mode, ce, subject]))).base64EncodedString()
out(["protocols": ["gnomon-app:v1"], "mode": mode, "commit": commit, "testPub": pub])
let r = inp(); let se = r["serverEphemeral"] as! String, kid = r["serverKeyId"] as! String, pin = r["pin"] as! String
let S = lines(["gnomon:app-server:v1", "gnomon-app:v1", "gnomon-app:v1", mode, commit, se, kid, pin])
let sk = try! Curve25519.Signing.PublicKey(rawRepresentation: Data(base64Encoded: r["serverPub"] as! String)!)
guard sk.isValidSignature(Data(base64Encoded: r["serverSig"] as! String)!, for: S) else { fail("serverSig") }
let A = lines([mode == "pair" ? "gnomon:app-pair:v1" : "gnomon:app-auth:v1", hex(SHA256.hash(data: S)), ce, subject])
out(["clientEphemeral": ce, "subject": subject, "sig": try! appKey.signature(for: A).derRepresentation.base64EncodedString()])
let ss = try! eph.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: Data(base64Encoded: se)!))
let salt = Data(SHA256.hash(data: A))
func k(_ i: String, _ n: Int) -> SymmetricKey { ss.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data("gnomon:app-keys:v1\n\(i)".utf8), outputByteCount: n) }
let up = k("app-to-gnomon", 32), down = k("gnomon-to-app", 32)
let code = k("code", 8).withUnsafeBytes { $0.reduce(UInt64(0)) { $0 << 8 | UInt64($1) } } % 1_000_000
func nonce(_ c: UInt64) -> AES.GCM.Nonce { try! AES.GCM.Nonce(data: Data(count: 4) + withUnsafeBytes(of: c.bigEndian) { Data($0) }) }
func open(_ s: String, _ c: UInt64) -> String? { let d = Data(base64Encoded: s)!; guard let b = try? AES.GCM.SealedBox(nonce: nonce(c), ciphertext: d.dropLast(16), tag: d.suffix(16)), let p = try? AES.GCM.open(b, using: down) else { return nil }; return String(data: p, encoding: .utf8) }
func seal(_ s: String, _ c: UInt64) -> String { let b = try! AES.GCM.seal(Data(s.utf8), using: up, nonce: nonce(c)); return (b.ciphertext + b.tag).base64EncodedString() }
let f = inp()["frames"] as! [String]
var bad = Data(base64Encoded: f[1])!; bad[0] ^= 1
out(["code": String(format: "%06d", code), "got": [open(f[0], 0) ?? "-", open(f[1], 1) ?? "-"], "wrongCounter": open(f[1], 2) ?? "refused", "changedBit": open(bad.base64EncodedString(), 1) ?? "refused", "frames": [seal("{\"a\":1}", 0), seal("héllo ✓", 1)]])
