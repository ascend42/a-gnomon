// The one reader for a line from Gnomon, by the handshake's phase (round 3, P1). The TypeScript readGnomonLine has the same
// rule. AppEnvelope.parse only parses: it does not know the phase, so a caller that reads a line from Gnomon uses
// readGnomonLine, and never AppEnvelope.parse on its own.

import Foundation

/// Where a line from Gnomon may come in the handshake.
///   - hello: the answer to step 1, plain only (a result or an error).
///   - step: the answer to step 3: a plain ERROR (unauthenticated, before check B), or an encrypted answer.
///   - frames: after step 4, encrypted only.
public enum AppPhase {
    case hello
    case step
    case frames
}

/// One line from Gnomon, read in its phase: its envelope, and whether it came encrypted. A plain line is never authenticated:
/// a plain error is unauthenticated (before check B), so an app must not treat it as proof of anything.
public struct GnomonLine {
    public let envelope: [String: Any]
    public let encrypted: Bool
    public var authenticated: Bool { encrypted }
}

/// Reads one line from Gnomon in its phase. A line that the phase does not allow throws AppRefusal("bad-frame"), and the
/// caller must close the connection: no later line of it is trusted. A plain step line must be an error object; one with a
/// result or a method is refused. An encrypted line with no channel throws AppRefusal("wrong-state").
public func readGnomonLine(_ line: String, phase: AppPhase, channel: AppFrames?) throws -> GnomonLine {
    let plain = line.hasPrefix("{")
    switch phase {
    case .hello:
        guard plain else { throw AppRefusal("bad-frame") }
        return GnomonLine(envelope: try AppEnvelope.parse(line), encrypted: false)
    case .step where plain:
        let envelope = try AppEnvelope.parse(line)
        guard envelope["error"] is [String: Any] else { throw AppRefusal("bad-frame") }
        return GnomonLine(envelope: envelope, encrypted: false)
    case .frames where plain:
        throw AppRefusal("bad-frame")
    default:
        guard let channel else { throw AppRefusal("wrong-state") }
        return GnomonLine(envelope: try AppEnvelope.parse(try channel.open(line)), encrypted: true)
    }
}
