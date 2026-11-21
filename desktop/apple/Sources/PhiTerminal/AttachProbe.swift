import Foundation
import SwiftProtobuf
import PhiWire

/// The certified window one pane's attach frame carries, without the wire
/// types: everything a raw replay needs.
public struct AttachCensus: Sendable, Equatable {
  public var epoch: UInt64
  public var oldest: UInt64
  public var head: UInt64
  public var floorEventCursor: ReplayPosition?
  public var headCursor: ReplayPosition
}

/// Dials a pane socket, reads the first (attach) frame, and hangs up. A raw
/// reader — the diff viewer, a capture tool — needs the certified window but
/// not a live terminal.
public enum AttachProbe {
  static let maxMessage = 4 << 20

  public static func fetch(origin: URL, pane: String, auth: AccessAuth) async throws -> AttachCensus {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/?#")
    let escaped = pane.addingPercentEncoding(withAllowedCharacters: allowed) ?? pane
    var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
    components?.scheme = origin.scheme?.lowercased() == "https" ? "wss" : "ws"
    components?.path = "/ws/pane/\(escaped)"
    guard let url = components?.url, origin.host != nil else {
      throw PaneWireError.badOrigin
    }
    var request = URLRequest(url: url)
    request.timeoutInterval = 15
    request.setValue(PaneWireClient.subprotocol, forHTTPHeaderField: "Sec-WebSocket-Protocol")
    if let token = try await auth.token() {
      request.setValue("\(AccessAuth.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
    }
    let session = URLSession(configuration: .ephemeral)
    defer { session.invalidateAndCancel() }
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = maxMessage + 1
    task.resume()
    let message = try await task.receive()
    task.cancel(with: .goingAway, reason: nil)
    let data: Data
    switch message {
    case .data(let payload):
      data = payload
    case .string:
      throw PaneWireError.protocolViolation("text frame on the binary pane endpoint")
    @unknown default:
      throw PaneWireError.protocolViolation("unknown WebSocket message kind")
    }
    guard !data.isEmpty, data.count <= maxMessage else {
      throw PaneWireError.protocolViolation("message exceeds the 4 MiB bound")
    }
    var options = BinaryDecodingOptions()
    options.messageDepthLimit = 100
    let frame = try Phi_Websocket_Terminal_V1_TerminalServerFrame(
      serializedBytes: [UInt8](data), options: options)
    guard case .attach(let wire) = frame.payload else {
      throw PaneWireError.protocolViolation("first frame was not attach")
    }
    let plan = try PaneWireClient.AttachPlan(
      wire: wire, currentEpoch: nil, currentFrontier: 0, currentOrdinal: 0)
    return AttachCensus(
      epoch: plan.epoch, oldest: plan.oldest, head: plan.head,
      floorEventCursor: plan.floorEventCursor, headCursor: plan.eventCursor)
  }
}
