// The Swift side against the shared vectors (packages/gnomon-app/vectors/app-channel-v1.json): every recorded value,
// every frame and every refusal must match what the TypeScript channel recorded.

import CryptoKit
import Foundation
import XCTest
@testable import GnomonAppChannel

final class AppChannelTests: XCTestCase {
    static let vectorsURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // GnomonAppChannelTests
        .deletingLastPathComponent() // Tests
        .deletingLastPathComponent() // swift
        .deletingLastPathComponent() // gnomon-app
        .appendingPathComponent("vectors/app-channel-v1.json")

    var vectors: [String: Any] = [:]
    var inputs: [String: Any] = [:]

    override func setUpWithError() throws {
        vectors = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.vectorsURL)) as! [String: Any]
        inputs = vectors["inputs"] as! [String: Any]
    }

    var nowMs: Int64 { (inputs["now"] as! NSNumber).int64Value }
    var appId: String { inputs["appId"] as! String }
    var appPublicKey: String { inputs["appPublicKey"] as! String }
    var pin: String { inputs["pin"] as! String }
    var kernelPem: String { inputs["kernelPublicKeyPem"] as! String }

    func appSigner() throws -> (Data) throws -> Data {
        let key = try P256.Signing.PrivateKey(rawRepresentation: dataFromHex(inputs["appPrivateKey"] as! String))
        return { try key.signature(for: $0).derRepresentation }
    }

    func kernelSigner() throws -> (Data) throws -> Data {
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: dataFromHex(inputs["kernelEd25519Seed"] as! String))
        return { try key.signature(for: $0) }
    }

    func block(_ mode: String) -> [String: Any] { vectors[mode] as! [String: Any] }

    func server(_ mode: String) throws -> AppServer {
        let identity = AppServerIdentity(publicKeyPem: kernelPem, server: (block(mode)["result"] as! [String: Any])["server"] as! [String: Any], sign: try kernelSigner())
        return try AppServer(identity: identity, ephemeralRaw: dataFromHex(inputs["serverEphemeralPrivate"] as! String))
    }

    func client(_ mode: String, expectedPin: String? = nil, allowKernelPin: Bool = false, nowMs now: Int64? = nil) throws -> AppClient {
        try AppClient(
            mode: mode,
            appId: mode == "auth" ? appId : nil,
            publicKey: mode == "pair" ? appPublicKey : nil,
            sign: try appSigner(),
            expectedPin: mode == "auth" ? (expectedPin ?? pin) : nil,
            allowKernelPin: allowKernelPin,
            nowMs: { now ?? self.nowMs },
            ephemeralRaw: dataFromHex(inputs["clientEphemeralPrivate"] as! String)
        )
    }

    func reason(_ body: () throws -> Void) -> String? {
        do {
            try body()
            return nil
        } catch let refusal as AppRefusal {
            return refusal.reason
        } catch {
            return "\(error)"
        }
    }

    // MARK: the recorded values

    func testEveryRecordedValueComesOutByteForByte() throws {
        for mode in ["auth", "pair"] {
            let recorded = block(mode)
            let app = try client(mode)
            let hello = try app.hello()
            XCTAssertEqual(hello["commit"] as? String, recorded["hello"].flatMap { ($0 as? [String: Any])?["commit"] as? String }, mode)

            let gnomon = try server(mode)
            let result = try gnomon.answer(hello)
            let expected = recorded["result"] as! [String: Any]
            XCTAssertEqual(result["serverEphemeral"] as? String, expected["serverEphemeral"] as? String, mode)
            XCTAssertEqual(result["serverKeyId"] as? String, expected["serverKeyId"] as? String, mode)
            // CryptoKit's Ed25519 signing is randomised, so Swift's serverSig is not the recorded bytes. It must verify:
            // the app's respond() below checks it over Swift's own S, and the recorded one must verify over the recorded S.
            let kernel = try ed25519Key(fromPem: kernelPem)
            XCTAssertTrue(kernel.isValidSignature(Data(base64Encoded: expected["serverSig"] as! String)!, for: Data((recorded["serverPreimageS"] as! String).utf8)), mode)

            let step = try app.respond(result)
            XCTAssertEqual(step["clientEphemeral"] as? String, (recorded["step"] as! [String: Any])["clientEphemeral"] as? String, mode)
            XCTAssertEqual(app.pairingCode, recorded["code"] as? String, mode)

            let accepted = try gnomon.accept(step, keyFor: { $0 == self.appId ? self.appPublicKey : nil })
            XCTAssertEqual(accepted.pairingCode, recorded["code"] as? String, mode)
            XCTAssertEqual(accepted.subject, mode == "auth" ? appId : appPublicKey, mode)

            XCTAssertEqual(sha256(Data((recorded["clientPreimageA"] as! String).utf8)).count, 32)
            XCTAssertEqual(hexString(sha256(Data((recorded["clientPreimageA"] as! String).utf8))), recorded["salt"] as? String, mode)
        }
    }

    func testRecordedFramesOpenAndSealToTheSameLines() throws {
        let frames = vectors["frames"] as! [[String: Any]]
        for frame in frames {
            let mode = (frame["mode"] as? String) ?? "auth"
            let run = block(mode)
            let toApp = frame["direction"] as? String == "gnomon-to-app"
            let key = dataFromHex((toApp ? run["keyGnomonToApp"] : run["keyAppToGnomon"]) as! String)
            let counter = frame["counter"] as! Int
            let sender = AppFrames(sendKey: key, receiveKey: Data(count: 32), sendMax: 1 << 20, receiveMax: 1 << 20)
            for _ in 0 ..< counter { _ = try sender.seal("skip") }
            // the vectors store each line with its newline, and seal returns the same line with its newline
            XCTAssertEqual(try sender.seal(frame["plain"] as! String), frame["line"] as! String)
        }
    }

    // MARK: every recorded refusal gives its reason

    func testEveryRecordedRefusalGivesItsReason() throws {
        let refusals = vectors["refusals"] as! [[String: Any]]
        for refusal in refusals {
            let name = refusal["name"] as! String
            let want = refusal["reason"] as! String
            let side = refusal["side"] as! String
            let got: String?
            if side == "hello" {
                got = reason {
                    _ = try server("auth").answer(refusal["input"] as! [String: Any])
                }
            } else if side == "client" {
                let mode = refusal["mode"] as! String
                let options = (refusal["options"] as? [String: Any]) ?? [:]
                let now = (options["now"] as? NSNumber)?.int64Value
                let expectedPin = (options["expectedPin"] as? String)
                let allowKernel = (options["allowKernelPin"] as? Bool) ?? false
                got = reason {
                    let app = try client(mode, expectedPin: expectedPin, allowKernelPin: allowKernel, nowMs: now)
                    _ = try app.hello()
                    _ = try app.respond(refusal["input"] as! [String: Any])
                }
            } else if side == "server" {
                let mode = refusal["mode"] as! String
                got = reason {
                    let gnomon = try server(mode)
                    _ = try gnomon.answer((block(mode)["hello"] as! [String: Any]))
                    _ = try gnomon.accept(refusal["input"] as! [String: Any], keyFor: { $0 == self.appId ? self.appPublicKey : nil })
                }
            } else {
                let input = refusal["input"] as! [String: Any]
                let direction = input["direction"] as! String
                let toApp = direction == "gnomon-to-app"
                let receiver = AppFrames(
                    sendKey: dataFromHex((toApp ? block("auth")["keyAppToGnomon"] : block("auth")["keyGnomonToApp"]) as! String),
                    receiveKey: dataFromHex((toApp ? block("auth")["keyGnomonToApp"] : block("auth")["keyAppToGnomon"]) as! String),
                    sendMax: 1 << 20,
                    receiveMax: 1 << 22
                )
                var outcome: String? = nil
                for line in input["lines"] as! [String] {
                    outcome = reason { _ = try receiver.open(line) }
                    if outcome != nil { break }
                }
                got = outcome
            }
            XCTAssertEqual(got, want, name)
        }
    }

    func testTheSwiftAppAndGnomonCompleteAHandshakeInProcess() throws {
        for mode in ["auth", "pair"] {
            let app = try client(mode)
            let gnomon = try server(mode)
            let step = try app.respond(gnomon.answer(try app.hello()))
            let accepted = try gnomon.accept(step, keyFor: { $0 == self.appId ? self.appPublicKey : nil })
            XCTAssertEqual(app.pairingCode, accepted.pairingCode)
            try accepted.channel.confirmCheckB()
            let toApp = try accepted.channel.seal("{\"state\":\"waiting\"}")
            XCTAssertEqual(try app.channel!.open(String(toApp.dropLast())), "{\"state\":\"waiting\"}")
            let toGnomon = try app.channel!.seal("{\"show\":\"s_x\"}")
            XCTAssertEqual(try accepted.channel.open(String(toGnomon.dropLast())), "{\"show\":\"s_x\"}")
        }
    }

    func testAFrameThatFailsClosesTheChannel() throws {
        let key = Data(repeating: 7, count: 32)
        let frames = AppFrames(sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20)
        let line = try AppFrames(sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20).seal("hi")
        // drop the newline and the last base64 character: a damaged frame, refused and the channel closed
        XCTAssertEqual(reason { _ = try frames.open(String(line.dropLast(2))) }, "bad-frame")
        XCTAssertTrue(frames.closed)
        XCTAssertEqual(reason { _ = try frames.seal("x") }, "closed")
    }

    // S10: the same newline and the same property name as the TypeScript channel

    func testSealEndsWithExactlyOneNewlineAsTheTypeScriptChannelDoes() throws {
        let key = Data(repeating: 7, count: 32)
        let line = try AppFrames(sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20).seal("hi")
        XCTAssertTrue(line.hasSuffix("\n"))
        XCTAssertFalse(line.dropLast().contains("\n"))
    }

    func testTheChannelIsNamedChannelAsInTypeScript() throws {
        let app = try client("auth")
        XCTAssertNil(app.channel)
        _ = try app.hello()
        let gnomon = try server("auth")
        _ = try app.respond(gnomon.answer(block("auth")["hello"] as! [String: Any]))
        XCTAssertNotNil(app.channel)
    }

    func testTheClassesDescribeThemselvesThroughTheStandardProtocols() throws {
        let key = Data(repeating: 7, count: 32)
        let frames: Any = AppFrames(sendKey: key, receiveKey: key, sendMax: 1 << 20, receiveMax: 1 << 20)
        XCTAssertTrue(frames is CustomStringConvertible)
        XCTAssertTrue(frames is CustomReflectable)
        XCTAssertFalse(String(describing: frames).contains(key.base64EncodedString()))
    }

    func testAClientIsOneConnectionAndAGnomonChannelWaitsForCheckB() throws {
        let app = try client("auth")
        _ = try app.hello()
        XCTAssertEqual(reason { _ = try app.hello() }, "wrong-state")
        let gnomon = try server("auth")
        _ = try app.respond(gnomon.answer(block("auth")["hello"] as! [String: Any]))
        XCTAssertEqual(reason { _ = try app.respond(block("auth")["result"] as! [String: Any]) }, "wrong-state")
        let step = try block("auth")["step"] as! [String: Any]
        let accepted = try gnomon.accept(step, keyFor: { $0 == self.appId ? self.appPublicKey : nil })
        XCTAssertEqual(reason { _ = try accepted.channel.seal("x") }, "wrong-state")
        try accepted.channel.confirmCheckB()
        XCTAssertNotNil(try? accepted.channel.seal("x"))
    }

    func testThePinIsKnownOnlyAfterRespond() throws {
        let app = try client("auth")
        XCTAssertNil(app.pin)
        _ = try app.hello()
        _ = try app.respond(block("auth")["result"] as! [String: Any])
        XCTAssertEqual(app.pin, pin)
    }

    func testTheDescriptionShowsNoKey() throws {
        let app = try client("auth")
        let text = String(describing: app) + String(describing: app.mode)
        for secret in [inputs["clientEphemeralPrivate"] as! String, inputs["appPrivateKey"] as! String] {
            XCTAssertFalse(text.contains(secret))
        }
    }

    func testTheRecordedAcceptedCasesAreAccepted() throws {
        let accepted = vectors["accepted"] as! [[String: Any]]
        XCTAssertGreaterThanOrEqual(accepted.count, 2)
        for item in accepted {
            let name = item["name"] as! String
            let options = (item["options"] as? [String: Any]) ?? [:]
            let now = (options["now"] as? NSNumber)?.int64Value
            let app = try client(item["mode"] as! String, expectedPin: options["expectedPin"] as? String, allowKernelPin: (options["allowKernelPin"] as? Bool) ?? false, nowMs: now)
            _ = try app.hello()
            XCTAssertNoThrow(try app.respond(item["input"] as! [String: Any]), name)
        }
    }

    func testAFullPairHandshakeWithAZeroPrefixSecretCompletes() throws {
        let zero = vectors["zeroSecret"] as! [String: Any]
        XCTAssertEqual((zero["sharedSecret"] as! String).prefix(2), "00")
        let appKey = try P256.Signing.PrivateKey(rawRepresentation: dataFromHex(inputs["appPrivateKey"] as! String))
        let app = try AppClient(
            mode: "pair",
            publicKey: appPublicKey,
            sign: { try appKey.signature(for: $0).derRepresentation },
            nowMs: { self.nowMs },
            ephemeralRaw: dataFromHex(zero["clientEphemeralPrivate"] as! String)
        )
        _ = try app.hello()
        let step = try app.respond(zero["result"] as! [String: Any])
        XCTAssertEqual(step["clientEphemeral"] as? String, (zero["step"] as! [String: Any])["clientEphemeral"] as? String)
        XCTAssertEqual(app.pairingCode, zero["code"] as? String)
    }

    func testASuccessfulDevelopmentHandshakeWithTheOptInGivesTheRecordedCode() throws {
        let dev = vectors["development"] as! [String: Any]
        let app = try client("auth", expectedPin: dev["expectedPin"] as? String, allowKernelPin: true)
        _ = try app.hello()
        let step = try app.respond(dev["result"] as! [String: Any])
        XCTAssertEqual(step["clientEphemeral"] as? String, (dev["step"] as! [String: Any])["clientEphemeral"] as? String)
        XCTAssertEqual(app.pairingCode, dev["code"] as? String)
        XCTAssertEqual(app.pin, dev["expectedPin"] as? String)
    }
}
