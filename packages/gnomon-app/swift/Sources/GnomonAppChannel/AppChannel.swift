// gnomon-app:v1, the app's side and Gnomon's side, in CryptoKit only.
//
// An independent implementation of packages/gnomon/src/kernel/apps/channel.ts (design section 2.2, 2.3 and R5). Both
// must give the same bytes for every vector in vectors/app-channel-v1.json, and each must complete a live handshake
// with the other. Failure reasons carry the same names as the TypeScript side.
//
// Messages are dictionaries of the JSON the handshake sends. Frames are base64 lines without their newline.

import CryptoKit
import Foundation

/// A refusal. `reason` is the same closed name the TypeScript channel uses (for example "bad-commit").
public struct AppRefusal: Error, Equatable, CustomStringConvertible {
    public let reason: String
    public init(_ reason: String) { self.reason = reason }
    public var description: String { "gnomon-app channel refused: \(reason)" }
}

/// §2.1 and §2.3: the line limits and the frame limit, as the TypeScript channel has them.
public enum AppLimits {
    public static let toGnomon = 16 * 1024
    public static let toApp = 4 * 1024 * 1024
    public static let maxFrames = 1 << 24
    /// §2.3: reconnect at 64 GiB sealed in each direction.
    public static let maxBytes = 64 * (1 << 30)
}

/// The protocol's name: lower-case words, a colon and a version vN (design 5, C4).
func isProtocolName(_ text: String) -> Bool {
    let parts = text.split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count == 2, let first = parts[0].first, first.isLetter, first.isLowercase else { return false }
    guard parts[0].allSatisfy({ ($0.isLowercase && $0.isLetter) || $0.isNumber || $0 == "-" }) else { return false }
    let version = parts[1]
    return version.first == "v" && version.count > 1 && version.dropFirst().allSatisfy { $0.isNumber }
}

let protocolName = "gnomon-app:v1"
let certDomain = "gnomon:kernel-cert:v1\n"
let certSchema = "gnomon-kernel-cert:v1"
let certRowKeys: Set<String> = ["boot", "callerCdhash", "expiresAt", "issuedAt", "kernelKeyId", "logId", "pid", "pidVersion", "pub", "schemaVersion", "startedAt"]
let certificateKeys: Set<String> = ["cert", "sig", "certKey"]
let developmentKeys: Set<String> = ["publicKey"]
let ed25519SpkiPrefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
let keyInfoAppToGnomon = "gnomon:app-keys:v1\napp-to-gnomon"
let keyInfoGnomonToApp = "gnomon:app-keys:v1\ngnomon-to-app"
let keyInfoCode = "gnomon:app-keys:v1\ncode"

/* ── encodings ────────────────────────────────────────────────────────────────────────────────────────────────── */

func sha256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }

func hexString(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

/// Bytes from lowercase or uppercase hex text (the vectors store keys this way).
public func dataFromHex(_ text: String) -> Data {
    var out = Data()
    var index = text.startIndex
    while index < text.endIndex {
        let next = text.index(index, offsetBy: 2)
        out.append(UInt8(text[index ..< next], radix: 16) ?? 0)
        index = next
    }
    return out
}

/// The preimages are lines joined by "\n", UTF-8, with no final newline (section 2.2).
func lines(_ parts: [String]) -> Data { Data(parts.joined(separator: "\n").utf8) }

/// Canonical standard base64 (R5): decode, encode again, and compare. Optionally of an exact length.
func canonical(_ text: Any?, length: Int? = nil) throws -> Data {
    guard let t = text as? String, let data = Data(base64Encoded: t), data.base64EncodedString() == t else { throw AppRefusal("bad-message") }
    if let length, data.count != length { throw AppRefusal("bad-message") }
    return data
}

/// The PEM text with its trailing newlines removed, as the kernel names its key.
func stripNewlines(_ text: String) -> String {
    var s = Substring(text)
    while s.last == "\n" { s = s.dropLast() }
    return String(s)
}

/// serverKeyId (R5): `gkey:v1:` and the hex SHA-256 of the key's PEM text, trailing newlines removed.
func serverKeyId(for publicKeyPem: String) -> String {
    "gkey:v1:" + hexString(sha256(Data(stripNewlines(publicKeyPem).utf8)))
}

/// The app's check of an Ed25519 key from its PEM (the SubjectPublicKeyInfo: a 12-byte header, then 32 raw bytes).
func ed25519Key(fromPem pem: String) throws -> Curve25519.Signing.PublicKey {
    let body = stripNewlines(pem)
        .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
        .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
        .filter { !$0.isWhitespace }
    guard let der = Data(base64Encoded: body), der.count == 44, der.prefix(12) == ed25519SpkiPrefix else { throw AppRefusal("bad-identity") }
    do {
        return try Curve25519.Signing.PublicKey(rawRepresentation: Data(der.suffix(32)))
    } catch {
        throw AppRefusal("bad-identity")
    }
}

/// A P-256 point: 65 bytes, 0x04 first, on the curve (CryptoKit refuses a point off the curve).
func pointKey(_ raw: Data) throws -> P256.KeyAgreement.PublicKey {
    guard raw.count == 65, raw[0] == 4 else { throw AppRefusal("bad-point") }
    do {
        return try P256.KeyAgreement.PublicKey(x963Representation: raw)
    } catch {
        throw AppRefusal("bad-point")
    }
}

func signingKey(_ raw: Data) throws -> P256.Signing.PublicKey {
    do {
        return try P256.Signing.PublicKey(x963Representation: raw)
    } catch {
        throw AppRefusal("bad-point")
    }
}

/// An ECDSA P-256 SHA-256 signature, DER encoded (the form the protocol carries).
func ecdsaValid(_ key: P256.Signing.PublicKey, _ message: Data, der: Data) -> Bool {
    guard let sig = try? P256.Signing.ECDSASignature(derRepresentation: der) else { return false }
    return key.isValidSignature(sig, for: message)
}

func isoDate(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = fractional.date(from: text) { return d }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    return plain.date(from: text)
}

/// The app id's shape: `app:` and a ULID (first character 0 to 7, then Crockford base32).
func isAppId(_ text: String) -> Bool {
    guard text.hasPrefix("app:") else { return false }
    let ulid = Array(text.dropFirst(4))
    guard ulid.count == 26, let first = ulid.first, ("0" ... "7").contains(first) else { return false }
    let alphabet = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    return ulid.allSatisfy { alphabet.contains($0) }
}

/* ── the certificate (the contracts' certificate form) ────────────────────────────────────────────────────────── */

struct CertificateReading {
    let certKeyRaw: Data
    let pub: String
}

/// Checks the certificate: the key is a point, the signature is the cert key's over the domain and the row, the row has
/// the closed keys and the schema, and (when `now` is given) it has not expired.
func readCertificate(_ shape: [String: Any], nowMs: Int64?) throws -> CertificateReading {
    let certKeyRaw = try canonical(shape["certKey"], length: 65)
    let certKey = try signingKey(certKeyRaw)
    let signed = try canonical(shape["cert"])
    let domain = Data(certDomain.utf8)
    guard signed.count > domain.count, signed.prefix(domain.count) == domain else { throw AppRefusal("bad-certificate") }
    let der = try canonical(shape["sig"])
    guard ecdsaValid(certKey, signed, der: der) else { throw AppRefusal("bad-certificate") }
    guard let row = try? JSONSerialization.jsonObject(with: Data(signed.suffix(from: domain.count))) as? [String: Any],
          Set(row.keys) == certRowKeys, row["schemaVersion"] as? String == certSchema, let pub = row["pub"] as? String
    else { throw AppRefusal("bad-certificate") }
    if let now = nowMs {
        guard let text = row["expiresAt"] as? String, let expires = isoDate(text) else { throw AppRefusal("bad-certificate") }
        if now >= Int64((expires.timeIntervalSince1970 * 1000).rounded()) { throw AppRefusal("expired") }
    }
    return CertificateReading(certKeyRaw: certKeyRaw, pub: pub)
}

/* ── the encrypted frames (section 2.3) ───────────────────────────────────────────────────────────────────────── */

/// One encrypted channel: the same object as the TypeScript AppChannel. Counters start at 0 in each direction and advance
/// only on success. Any failure closes it. `seal` returns its line with the trailing newline, as the TypeScript side does;
/// `open` takes a line without one.
public final class AppFrames: CustomStringConvertible, CustomReflectable {
    private let sendKey: SymmetricKey
    private let receiveKey: SymmetricKey
    private let sendMax: Int
    private let receiveMax: Int
    private var sendCount = 0
    private var receiveCount = 0
    private var sentBytes = 0
    private var receivedBytes = 0
    private var awaitingCheckB: Bool
    public private(set) var closed = false

    /// `awaitingCheckB`: Gnomon's side seals and opens nothing until confirmCheckB() (design 2.5, check B).
    public init(sendKey: Data, receiveKey: Data, sendMax: Int, receiveMax: Int, awaitingCheckB: Bool = false) {
        self.sendKey = SymmetricKey(data: sendKey)
        self.receiveKey = SymmetricKey(data: receiveKey)
        self.sendMax = sendMax
        self.receiveMax = receiveMax
        self.awaitingCheckB = awaitingCheckB
    }

    /// The only call that lets a channel awaiting check B seal or open.
    public func confirmCheckB() throws {
        if closed { throw AppRefusal("closed") }
        if !awaitingCheckB { throw AppRefusal("wrong-state") }
        awaitingCheckB = false
    }

    public var description: String { "AppFrames(closed: \(closed))" }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .class) }

    /// Four zero bytes, then the counter as 8 big-endian bytes (never sent).
    static func nonce(_ counter: Int) throws -> AES.GCM.Nonce {
        var bytes = Data(count: 4)
        withUnsafeBytes(of: UInt64(counter).bigEndian) { bytes.append(contentsOf: $0) }
        return try AES.GCM.Nonce(data: bytes)
    }

    /// Seals one frame's text. Returns the line with its trailing newline (the TypeScript channel does the same).
    public func seal(_ text: String) throws -> String {
        try assertOpen()
        if sendCount >= AppLimits.maxFrames || sentBytes >= AppLimits.maxBytes { throw failAndClose("exhausted") }
        let box = try AES.GCM.seal(Data(text.utf8), using: sendKey, nonce: AppFrames.nonce(sendCount))
        let sealed = box.ciphertext + box.tag
        let line = sealed.base64EncodedString()
        if line.utf8.count > sendMax { throw failAndClose("too-long") }
        sendCount += 1
        sentBytes += sealed.count
        return line + "\n"
    }

    public func open(_ line: String) throws -> String {
        try assertOpen()
        if receiveCount >= AppLimits.maxFrames || receivedBytes >= AppLimits.maxBytes { throw failAndClose("exhausted") }
        if line.utf8.count > receiveMax { throw failAndClose("too-long") }
        if line.utf8.contains(10) || line.utf8.contains(13) { throw failAndClose("bad-frame") }
        guard let sealed = Data(base64Encoded: line), sealed.base64EncodedString() == line, sealed.count >= 16 else { throw failAndClose("bad-frame") }
        let text: String
        do {
            let box = try AES.GCM.SealedBox(nonce: AppFrames.nonce(receiveCount), ciphertext: sealed.prefix(sealed.count - 16), tag: sealed.suffix(16))
            let plain = try AES.GCM.open(box, using: receiveKey)
            guard let decoded = String(data: plain, encoding: .utf8) else { throw AppRefusal("bad-frame") }
            text = decoded
        } catch {
            throw failAndClose("bad-frame")
        }
        receiveCount += 1
        receivedBytes += sealed.count
        return text
    }

    public func close() { closed = true }

    private func assertOpen() throws {
        if closed { throw AppRefusal("closed") }
        if awaitingCheckB { throw AppRefusal("wrong-state") }
    }

    private func failAndClose(_ reason: String) -> AppRefusal {
        closed = true
        return AppRefusal(reason)
    }
}

/* ── the key schedule (section 2.3) ───────────────────────────────────────────────────────────────────────────── */

struct DerivedKeys {
    let appToGnomon: SymmetricKey
    let gnomonToApp: SymmetricKey
    let code: String
}

/// ECDH's shared secret, then HKDF with the salt SHA-256(A). The code reads 8 HKDF bytes, mod 1,000,000.
func deriveKeys(_ shared: SharedSecret, _ a: Data) -> DerivedKeys {
    let salt = sha256(a)
    func key(_ info: String, _ count: Int) -> SymmetricKey {
        shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data(info.utf8), outputByteCount: count)
    }
    let codeBytes = key(keyInfoCode, 8)
    let value = codeBytes.withUnsafeBytes { raw -> UInt64 in raw.reduce(UInt64(0)) { ($0 << 8) | UInt64($1) } }
    return DerivedKeys(appToGnomon: key(keyInfoAppToGnomon, 32), gnomonToApp: key(keyInfoGnomonToApp, 32), code: String(format: "%06d", value % 1_000_000))
}

func domain(_ mode: String) -> String { mode == "pair" ? "gnomon:app-pair:v1" : "gnomon:app-auth:v1" }

/* ── Gnomon's side ────────────────────────────────────────────────────────────────────────────────────────────── */

/// Gnomon's identity for the handshake. `sign` is Ed25519 over S. `server` is the certificate or development dictionary.
public struct AppServerIdentity {
    public let publicKeyPem: String
    public let server: [String: Any]
    public let sign: (Data) throws -> Data
    public init(publicKeyPem: String, server: [String: Any], sign: @escaping (Data) throws -> Data) {
        self.publicKeyPem = publicKeyPem
        self.server = server
        self.sign = sign
    }
}

public struct AppAccepted {
    public let mode: String
    public let subject: String
    public let appPublicKey: String
    public let pairingCode: String
    /// The channel, which seals and opens nothing until confirmCheckB(). The TypeScript name is `channel` too.
    public let channel: AppFrames
}

/// Gnomon's side of one connection: answer(hello) for step 2, then accept(step, keyFor) for step 3.
public final class AppServer: CustomStringConvertible, CustomReflectable {
    private let identity: AppServerIdentity
    private var agreement: P256.KeyAgreement.PrivateKey?
    private let keyId: String
    private let pin: String
    private var state = 0
    private var offered: [String] = []
    private var mode = ""
    private var commit = ""
    private var serverPreimage = Data()

    public init(identity: AppServerIdentity, ephemeralRaw: Data? = nil) throws {
        _ = try ed25519Key(fromPem: identity.publicKeyPem)
        let own = stripNewlines(identity.publicKeyPem)
        if identity.server["cert"] != nil {
            let reading = try readCertificate(identity.server, nowMs: nil)
            guard stripNewlines(reading.pub) == own else { throw AppRefusal("bad-identity") }
            pin = "cert:sha256:" + hexString(sha256(reading.certKeyRaw))
        } else {
            guard let pem = identity.server["publicKey"] as? String, stripNewlines(pem) == own else { throw AppRefusal("bad-identity") }
            pin = "kernel:" + serverKeyId(for: identity.publicKeyPem)
        }
        keyId = serverKeyId(for: identity.publicKeyPem)
        self.identity = identity
        if let raw = ephemeralRaw {
            agreement = try P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
        } else {
            agreement = P256.KeyAgreement.PrivateKey()
        }
    }

    public var description: String { "AppServer(state: \(state))" }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .class) }

    public func answer(_ hello: [String: Any]) throws -> [String: Any] {
        guard state == 0 else { throw AppRefusal("wrong-state") }
        guard Set(hello.keys) == ["protocols", "mode", "commit"] else { throw AppRefusal("bad-message") }
        guard let protocols = hello["protocols"] as? [String], (1 ... 8).contains(protocols.count) else { throw AppRefusal("bad-message") }
        guard protocols.allSatisfy(isProtocolName) else { throw AppRefusal("bad-message") }
        guard protocols.contains(protocolName) else { throw AppRefusal("no-shared-protocol") }
        guard let modeText = hello["mode"] as? String, modeText == "auth" || modeText == "pair" else { throw AppRefusal("bad-message") }
        let commitText = hello["commit"] as? String ?? ""
        _ = try canonical(commitText, length: 32)
        guard let agreement else { throw AppRefusal("wrong-state") }
        let serverEphemeral = agreement.publicKey.x963Representation.base64EncodedString()
        let s = lines(["gnomon:app-server:v1", protocolName, protocols.joined(separator: ","), modeText, commitText, serverEphemeral, keyId, pin])
        let serverSig = try identity.sign(s).base64EncodedString()
        offered = protocols
        mode = modeText
        commit = commitText
        serverPreimage = s
        state = 1
        return ["protocol": protocolName, "serverEphemeral": serverEphemeral, "serverKeyId": keyId, "server": identity.server, "serverSig": serverSig]
    }

    public func accept(_ step: [String: Any], keyFor: (String) -> String?) throws -> AppAccepted {
        guard state == 1 else { throw AppRefusal("wrong-state") }
        state = 2
        let auth = mode == "auth"
        guard Set(step.keys) == (auth ? ["clientEphemeral", "sig", "appId"] : ["clientEphemeral", "sig", "publicKey"]) else { throw AppRefusal("bad-message") }
        let clientText = step["clientEphemeral"] as? String ?? ""
        let clientRaw = try canonical(clientText, length: 65)
        let clientPoint = try pointKey(clientRaw)
        let subject: String
        let appPublicKey: String
        if auth {
            guard let id = step["appId"] as? String, isAppId(id) else { throw AppRefusal("bad-message") }
            guard let registered = keyFor(id) else { throw AppRefusal("unknown-app") }
            subject = id
            appPublicKey = registered
        } else {
            guard let key = step["publicKey"] as? String else { throw AppRefusal("bad-message") }
            _ = try canonical(key, length: 65)
            subject = key
            appPublicKey = key
        }
        let appKey = try signingKey(try canonical(appPublicKey, length: 65))
        let commitCheck = sha256(lines(["gnomon:app-commit:v1", mode, clientText, subject])).base64EncodedString()
        guard commitCheck == commit else { throw AppRefusal("bad-commit") }
        let sigDer = try canonical(step["sig"])
        let a = lines([domain(mode), hexString(sha256(serverPreimage)), clientText, subject])
        guard ecdsaValid(appKey, a, der: sigDer) else { throw AppRefusal("bad-client-sig") }
        guard let agreement else { throw AppRefusal("wrong-state") }
        let shared = try agreement.sharedSecretFromKeyAgreement(with: clientPoint)
        self.agreement = nil // the ECDH key is used once
        let keys = deriveKeys(shared, a)
        let frames = AppFrames(sendKey: keys.gnomonToApp.withUnsafeBytes { Data($0) }, receiveKey: keys.appToGnomon.withUnsafeBytes { Data($0) }, sendMax: AppLimits.toApp, receiveMax: AppLimits.toGnomon, awaitingCheckB: true)
        state = 3
        return AppAccepted(mode: mode, subject: subject, appPublicKey: appPublicKey, pairingCode: keys.code, channel: frames)
    }
}

/* ── the app's side ───────────────────────────────────────────────────────────────────────────────────────────── */

/// An app's side of one connection: hello(), then respond(result) for step 2, which checks Gnomon and returns step 3.
public final class AppClient: CustomStringConvertible, CustomReflectable {
    public let mode: String
    private let appId: String?
    private let publicKey: String?
    private let sign: (Data) throws -> Data
    private let expectedPin: String?
    private let allowKernelPin: Bool
    private let nowMs: () -> Int64
    private var agreement: P256.KeyAgreement.PrivateKey?
    private let clientEphemeral: String
    private let subject: String
    private var state = 0
    private var helloCommit = ""
    public private(set) var pairingCode: String?
    /// The channel once respond() has succeeded. The TypeScript name is `channel` too.
    public private(set) var channel: AppFrames?
    /// The pin Gnomon proved. Known once respond() has succeeded; store it with the app id after the encrypted paired.
    public private(set) var pin: String?

    public var description: String { "AppClient(mode: \(mode), state: \(state))" }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .class) }

    public init(
        mode: String,
        appId: String? = nil,
        publicKey: String? = nil,
        sign: @escaping (Data) throws -> Data,
        expectedPin: String? = nil,
        allowKernelPin: Bool = false,
        nowMs: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        ephemeralRaw: Data? = nil
    ) throws {
        guard mode == "auth" || mode == "pair" else { throw AppRefusal("bad-message") }
        if mode == "auth" {
            guard let id = appId, isAppId(id), expectedPin != nil else { throw AppRefusal("bad-message") }
            subject = id
        } else {
            guard let key = publicKey else { throw AppRefusal("bad-message") }
            _ = try canonical(key, length: 65)
            subject = key
        }
        self.mode = mode
        self.appId = appId
        self.publicKey = publicKey
        self.sign = sign
        self.expectedPin = expectedPin
        self.allowKernelPin = allowKernelPin
        self.nowMs = nowMs
        if let raw = ephemeralRaw {
            agreement = try P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
        } else {
            agreement = P256.KeyAgreement.PrivateKey()
        }
        clientEphemeral = agreement!.publicKey.x963Representation.base64EncodedString()
    }

    /// Step 1.
    public func hello() throws -> [String: Any] {
        guard state == 0 else { throw AppRefusal("wrong-state") }
        helloCommit = sha256(lines(["gnomon:app-commit:v1", mode, clientEphemeral, subject])).base64EncodedString()
        state = 1
        return ["protocols": [protocolName], "mode": mode, "commit": helloCommit]
    }

    /// Step 2 in, step 3 out. Throws AppRefusal for any refusal, and nothing is sent until this returns.
    public func respond(_ result: [String: Any]) throws -> [String: Any] {
        guard state == 1 else { throw AppRefusal("wrong-state") }
        state = 2
        guard Set(result.keys) == ["protocol", "serverEphemeral", "serverKeyId", "server", "serverSig"] else { throw AppRefusal("bad-message") }
        guard result["protocol"] as? String == protocolName else { throw AppRefusal("no-shared-protocol") }
        let serverText = result["serverEphemeral"] as? String ?? ""
        let serverRaw = try canonical(serverText, length: 65)
        let serverPoint = try pointKey(serverRaw)
        let (pub, pin) = try identityOf(result["server"], serverKeyId: result["serverKeyId"] as? String ?? "")
        if let expected = expectedPin, expected != pin { throw AppRefusal("wrong-pin") }
        let serverPreimage = lines(["gnomon:app-server:v1", protocolName, protocolName, mode, helloCommit, serverText, serverKeyId(for: pub), pin])
        let serverSig = try canonical(result["serverSig"], length: 64)
        let kernel = try ed25519Key(fromPem: pub)
        guard kernel.isValidSignature(serverSig, for: serverPreimage) else { throw AppRefusal("bad-server-sig") }
        let a = lines([domain(mode), hexString(sha256(serverPreimage)), clientEphemeral, subject])
        let der = try sign(a)
        guard let agreement else { throw AppRefusal("wrong-state") }
        let shared = try agreement.sharedSecretFromKeyAgreement(with: serverPoint)
        self.agreement = nil // the ECDH key is used once
        let keys = deriveKeys(shared, a)
        channel = AppFrames(sendKey: keys.appToGnomon.withUnsafeBytes { Data($0) }, receiveKey: keys.gnomonToApp.withUnsafeBytes { Data($0) }, sendMax: AppLimits.toGnomon, receiveMax: AppLimits.toApp)
        pairingCode = keys.code
        self.pin = pin
        state = 3
        let sig = der.base64EncodedString()
        if mode == "auth" { return ["clientEphemeral": clientEphemeral, "sig": sig, "appId": subject] }
        return ["clientEphemeral": clientEphemeral, "sig": sig, "publicKey": subject]
    }

    /// The identity Gnomon claims: the certificate's key, or the development key with the opt-in. Returns the key's PEM
    /// text and the pin, after checking serverKeyId names that key.
    private func identityOf(_ server: Any?, serverKeyId claimed: String) throws -> (String, String) {
        guard let shape = server as? [String: Any] else { throw AppRefusal("bad-message") }
        if Set(shape.keys) == certificateKeys {
            let reading = try readCertificate(shape, nowMs: nowMs())
            guard claimed == serverKeyId(for: reading.pub) else { throw AppRefusal("bad-server-key-id") }
            return (reading.pub, "cert:sha256:" + hexString(sha256(reading.certKeyRaw)))
        }
        if Set(shape.keys) == developmentKeys {
            guard allowKernelPin else { throw AppRefusal("no-certificate") }
            let pem = shape["publicKey"] as? String ?? ""
            guard claimed == serverKeyId(for: pem) else { throw AppRefusal("bad-server-key-id") }
            return (pem, "kernel:" + claimed)
        }
        throw AppRefusal("bad-message")
    }
}
