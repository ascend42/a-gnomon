// The phase rule of readGnomonLine (round 3, P1): a plain line is read only as the answer to hello and as an error answering
// step 3. Each plain form a relay could write after the handshake is refused.

import Foundation
import XCTest
@testable import GnomonAppChannel

final class ReaderTests: XCTestCase {
    /// Gnomon's side and the app's side of one channel, with keys each side sends with and receives with.
    func channelPair() -> (gnomon: AppFrames, app: AppFrames) {
        let a = Data(repeating: 7, count: 32)
        let b = Data(repeating: 9, count: 32)
        let gnomon = AppFrames(sendKey: b, receiveKey: a, sendMax: 1 << 20, receiveMax: 1 << 20)
        let app = AppFrames(sendKey: a, receiveKey: b, sendMax: 1 << 20, receiveMax: 1 << 20)
        return (gnomon, app)
    }

    func plain(_ envelope: [String: Any]) throws -> String {
        try AppEnvelope.line(envelope)
    }

    /// The plain forms a relay could write after step 3 (each is an injection if it is read as Gnomon's answer).
    func injections() throws -> [(String, String)] {
        [
            ("paired", try plain(AppEnvelope.notification(method: "paired", params: ["appId": "app:01HZZZZZZZZZZZZZZZZZZZZZZZ"]))),
            ("waiting", try plain(AppEnvelope.result(id: 2, result: ["state": "waiting"]))),
            ("grant", try plain(AppEnvelope.result(id: 2, result: ["appId": "app:01HZZZZZZZZZZZZZZZZZZZZZZZ", "scopes": ["view"]]))),
            ("first list", try plain(AppEnvelope.result(id: 3, result: ["rev": 1, "sessions": []]))),
            ("view.changed", try plain(AppEnvelope.notification(method: "view.changed", params: ["base": 1, "rev": 2]))),
            ("bye", try plain(AppEnvelope.notification(method: "bye", params: ["why": "revoked"]))),
            ("not-paired", try plain(AppEnvelope.notification(method: "not-paired", params: [:]))),
            ("show answer", try plain(AppEnvelope.result(id: 4, result: ["shown": true]))),
        ]
    }

    func assertBadFrame(_ line: String, phase: AppPhase, channel: AppFrames?, _ name: String, file: StaticString = #filePath, line lineNo: UInt = #line) {
        do {
            _ = try readGnomonLine(line, phase: phase, channel: channel)
            XCTFail("\(name) must be refused in phase \(phase)", file: file, line: lineNo)
        } catch let refusal as AppRefusal {
            XCTAssertEqual(refusal.reason, "bad-frame", name, file: file, line: lineNo)
        } catch {
            XCTFail("\(name): \(error)", file: file, line: lineNo)
        }
    }

    func testAPlainErrorAnswersHelloAndStepThreeButNothingElseDoes() throws {
        let line = try readGnomonLine(try plain(["jsonrpc": "2.0", "rpc": "gnomon-app:v1", "id": 2, "error": ["code": -32000, "message": "AUTH", "data": ["code": "AUTH", "reason": "not-paired", "next": "pair"]]]), phase: .step, channel: nil)
        let envelope = line.envelope
        XCTAssertFalse(line.authenticated, "a plain error is unauthenticated")
        XCTAssertNotNil(envelope["error"])
        for (name, line) in try injections() {
            assertBadFrame(line, phase: .frames, channel: nil, name)
        }
    }

    func testAfterStepThreeEveryPlainLineIsRefusedWhateverItSays() throws {
        for (name, line) in try injections() {
            assertBadFrame(line, phase: .step, channel: nil, name)
        }
    }

    func testTheHelloAnswerIsPlainOnly() throws {
        let (gnomon, _) = channelPair()
        let encrypted = try gnomon.seal(try plain(AppEnvelope.notification(method: "not-paired", params: [:]))).dropLast()
        assertBadFrame(String(encrypted), phase: .hello, channel: nil, "an encrypted line at hello")
        let answer = try readGnomonLine(try plain(AppEnvelope.result(id: 1, result: ["protocol": "gnomon-app:v1"])), phase: .hello, channel: nil)
        XCTAssertNotNil(answer.envelope["result"])
    }

    func testEncryptedLinesAreReadWithTheChannelInTheStepAndFramePhases() throws {
        let (gnomon, app) = channelPair()
        let waiting = try gnomon.seal(try plain(AppEnvelope.result(id: 2, result: ["state": "waiting"])))
        let answer = try readGnomonLine(String(waiting.dropLast()), phase: .step, channel: app)
        XCTAssertTrue(answer.encrypted)
        XCTAssertTrue(answer.authenticated)
        XCTAssertEqual((answer.envelope["result"] as? [String: Any])?["state"] as? String, "waiting")
        let bye = try gnomon.seal(try plain(AppEnvelope.notification(method: "bye", params: ["why": "paused"])))
        let frame = try readGnomonLine(String(bye.dropLast()), phase: .frames, channel: app)
        XCTAssertEqual(frame.envelope["method"] as? String, "bye")
    }

    func testAnEncryptedLineWithNoChannelIsWrongState() throws {
        XCTAssertThrowsError(try readGnomonLine("AAAA", phase: .frames, channel: nil))
    }

    /// The shared envelope vector (vectors/envelope-shapes.json): the verdict on each line must be the TypeScript reader's.
    func testTheSharedEnvelopeVectorsGiveTheSameVerdictAsTypeScript() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // GnomonAppChannelTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // swift
            .deletingLastPathComponent() // gnomon-app
            .appendingPathComponent("vectors/envelope-shapes.json")
        let vector = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let cases = vector["cases"] as! [[String: Any]]
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let name = c["name"] as! String
            let line = c["line"] as! String
            let ok = c["ok"] as! Bool
            var verdict = true
            do {
                _ = try AppEnvelope.parse(line)
            } catch {
                verdict = false
            }
            XCTAssertEqual(verdict, ok, name)
        }
    }

    func testAStepLineWithErrorNullAndAResultIsRefused() throws {
        // the round-4 B1 relay: a plain answer to step 3 that says error is null and carries a grant
        let b1 = "{\"jsonrpc\":\"2.0\",\"rpc\":\"gnomon-app:v1\",\"id\":2,\"error\":null,\"result\":{\"appId\":\"app:01HZZZZZZZZZZZZZZZZZZZZZZZ\"}}"
        XCTAssertThrowsError(try readGnomonLine(b1, phase: .step, channel: nil))
    }

    func testAStepLineWithAnErrorObjectAndAResultIsRefused() throws {
        let both = "{\"jsonrpc\":\"2.0\",\"rpc\":\"gnomon-app:v1\",\"id\":2,\"error\":{\"code\":-32000,\"message\":\"AUTH\",\"data\":{\"code\":\"AUTH\",\"reason\":\"not-paired\",\"next\":\"pair\"}},\"result\":{\"state\":\"waiting\"}}"
        XCTAssertThrowsError(try readGnomonLine(both, phase: .step, channel: nil))
    }
}
