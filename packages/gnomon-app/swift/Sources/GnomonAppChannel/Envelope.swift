// The JSON-RPC 2.0 envelope of gnomon-app:v1 (design 2.1; the same shape as packages/gnomon/src/kernel/apps/protocol.ts).
// Every line, before and inside encryption, is one such object. The handshake's lines carry the "rpc" tag too.

import Foundation

public enum AppEnvelope {
    /// The app's request: id, method and params.
    public static func request(id: Int, method: String, params: [String: Any]) -> [String: Any] {
        ["jsonrpc": "2.0", "rpc": protocolName, "id": id, "method": method, "params": params]
    }

    /// Gnomon's result for a request id.
    public static func result(id: Int, result: [String: Any]) -> [String: Any] {
        ["jsonrpc": "2.0", "rpc": protocolName, "id": id, "result": result]
    }

    /// Gnomon's notification, with no id.
    public static func notification(method: String, params: [String: Any]) -> [String: Any] {
        ["jsonrpc": "2.0", "rpc": protocolName, "method": method, "params": params]
    }

    /// One line of JSON, sorted keys, no newline.
    public static func line(_ object: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        guard let text = String(data: data, encoding: .utf8) else { throw AppRefusal("bad-envelope") }
        return text
    }

    /// Reads one line as an envelope. The tag and the version are required.
    public static func parse(_ text: String) throws -> [String: Any] {
        guard let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { throw AppRefusal("bad-json") }
        guard object["jsonrpc"] as? String == "2.0", object["rpc"] as? String == protocolName else { throw AppRefusal("bad-envelope") }
        return object
    }
}
