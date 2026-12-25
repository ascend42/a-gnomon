import CryptoKit
import Foundation
// reads lines "priv64 peerPub64" -> HKDF output or "refused"; and base64 strictness
while let l = readLine() {
    let p = l.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
    if p[0] == "b64" { print(Data(base64Encoded: p[1]) == nil ? "refused" : "accepted"); continue }
    guard let k = try? P256.KeyAgreement.PrivateKey(rawRepresentation: Data(base64Encoded: p[0])!), let q = try? P256.KeyAgreement.PublicKey(x963Representation: Data(base64Encoded: p[1])!), let s = try? k.sharedSecretFromKeyAgreement(with: q) else { print("refused"); continue }
    print(s.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("salt".utf8), sharedInfo: Data("i".utf8), outputByteCount: 32).withUnsafeBytes { Data($0) }.base64EncodedString())
}
