// gnomon-app-peer: one side of the live handshake, over stdin and stdout, for the Node test (test/gnomon-app.test.ts).
//
//   gnomon-app-peer app <vectors.json> <auth|pair>      the app side (Swift is the app; Node is Gnomon)
//   gnomon-app-peer gnomon <vectors.json> <auth|pair>   Gnomon's side (Swift is Gnomon; Node is the app)
//
// Every message is a JSON-RPC 2.0 envelope (AppEnvelope). The lines the peer prints for the test's bookkeeping are
// plain objects with one key: code, opened, sealed or frame. Every value comes from the vectors file.

import CryptoKit
import Foundation
import GnomonAppChannel

func emit(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
    fflush(stdout)
}

func readLineText() -> String { readLine() ?? "" }

func fail(_ error: Error) -> Never {
    let reason = (error as? AppRefusal)?.reason ?? "\(error)"
    emit(["refused": reason])
    exit(1)
}

let args = CommandLine.arguments
guard args.count == 4, args[1] == "app" || args[1] == "gnomon", args[3] == "auth" || args[3] == "pair" else {
    FileHandle.standardError.write(Data("usage: gnomon-app-peer app|gnomon <vectors.json> auth|pair\n".utf8))
    exit(2)
}
let role = args[1]
let mode = args[3]
let vectors = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: args[2]))) as! [String: Any]
let inputs = vectors["inputs"] as! [String: Any]
let nowMs = (inputs["now"] as! NSNumber).int64Value
let appId = inputs["appId"] as! String
let appPublicKey = inputs["appPublicKey"] as! String
let pin = inputs["pin"] as! String

do {
    if role == "app" {
        let appKey = try P256.Signing.PrivateKey(rawRepresentation: dataFromHex(inputs["appPrivateKey"] as! String))
        let client = try AppClient(
            mode: mode,
            appId: mode == "auth" ? appId : nil,
            publicKey: mode == "pair" ? appPublicKey : nil,
            sign: { try appKey.signature(for: $0).derRepresentation },
            expectedPin: mode == "auth" ? pin : nil,
            nowMs: { nowMs },
            ephemeralRaw: dataFromHex(inputs["clientEphemeralPrivate"] as! String)
        )
        emit(AppEnvelope.request(id: 1, method: "hello", params: try client.hello()))
        let resultLine = try AppEnvelope.parse(readLineText())
        let step = try client.respond(resultLine["result"] as? [String: Any] ?? [:])
        emit(AppEnvelope.request(id: 2, method: mode, params: step))
        emit(["code": client.pairingCode ?? ""])
        let opened = try AppEnvelope.parse(try client.channel!.open(readLineText()))
        emit(["opened": try AppEnvelope.line(opened)])
        emit(["sealed": String(try client.channel!.seal(try AppEnvelope.line(AppEnvelope.request(id: 3, method: "show", params: ["alias": "s_01hzzzzzzzzzzzzzzzzzzzzzzz"]))).dropLast())])
    } else {
        let kernelKey = try Curve25519.Signing.PrivateKey(rawRepresentation: dataFromHex(inputs["kernelEd25519Seed"] as! String))
        let serverBlock = (vectors[mode] as! [String: Any])["result"] as! [String: Any]
        let identity = AppServerIdentity(
            publicKeyPem: inputs["kernelPublicKeyPem"] as! String,
            server: serverBlock["server"] as! [String: Any],
            sign: { try kernelKey.signature(for: $0) }
        )
        let server = try AppServer(identity: identity, ephemeralRaw: dataFromHex(inputs["serverEphemeralPrivate"] as! String))
        let hello = try AppEnvelope.parse(readLineText())
        let answer = try server.answer(hello["params"] as? [String: Any] ?? [:])
        emit(AppEnvelope.result(id: hello["id"] as? Int ?? 0, result: answer))
        let step = try AppEnvelope.parse(readLineText())
        let accepted = try server.accept(step["params"] as? [String: Any] ?? [:], keyFor: { $0 == appId ? appPublicKey : nil })
        emit(["code": accepted.pairingCode])
        try accepted.channel.confirmCheckB()
        let answerFrame = AppEnvelope.result(id: step["id"] as? Int ?? 0, result: ["state": "waiting"])
        emit(["frame": String(try accepted.channel.seal(try AppEnvelope.line(answerFrame)).dropLast())])
        let opened = try AppEnvelope.parse(try accepted.channel.open(readLineText()))
        emit(["opened": try AppEnvelope.line(opened)])
    }
} catch {
    fail(error)
}

