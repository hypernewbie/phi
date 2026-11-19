import Foundation
import PhiWire
import SwiftProtobuf

/// One pane's live wire: attach, restore, ordered output, input, resize, ping.
///
/// Nothing here runs on the MainActor: the client is an actor, so its network
/// calls, decode work and terminal writes all stay off the UI's context.
public actor PaneWireClient {
  static let subprotocol = "phi.terminal.protobuf.v3"
  static let maxMessage = 4 << 20
  static let maxSpan = 2 << 20
  static let maxInputChunk = 1 << 20
  static let maxReplayWindowHeader = 2048
  static let initialBackoff = Duration.milliseconds(200)
  static let maxBackoff = Duration.seconds(3)
  static let pingInterval = Duration.seconds(25)
  static let pongTimeout = Duration.seconds(10)

  public struct Attach: Sendable, Equatable {
    public var epoch: UInt64
    public var oldest: UInt64
    public var head: UInt64
    /// Geometry at the certified floor; a cold replay starts the parser here.
    public var floorCols: UInt16
    public var floorRows: UInt16
    /// Geometry at the attach head, for diagnostics and parity checks.
    public var headCols: UInt16
    public var headRows: UInt16
    /// The head fence every replay page of this attach must keep.
    public var eventCursor: ReplayPosition
    public var floorEventCursor: ReplayPosition?
    public var historyIncomplete: Bool
    public var ephemeral: Bool
  }

  public struct OutputGap: Sendable, Equatable {
    public var from: UInt64
    public var to: UInt64
  }

  public struct Status: Sendable, Equatable {
    public var attach: Attach?
    public var frontier: UInt64 = 0
    public var attached = false
    public var reconnects = 0
    public var gaps: [OutputGap] = []
    public var dropNotices = 0
    public var exitCode: Int32?
    public var title: String?
    public var lastError: String?
    /// A reply burst exceeded the 64 KiB cap; bytes were dropped, not grown.
    public var replyOverflow = false
    public var connectionID: UUID?
    public var recovering = false
    /// Geometry-event ordinal; byte traffic does not delay viewport readiness.
    public var geometryRevision: UInt64 = 0
    /// Ordinal certified for `frontier`; it builds the next replay cursor.
    public var replayOrdinal: UInt64 = 0

    public init(
      attach: Attach? = nil, frontier: UInt64 = 0, attached: Bool = false,
      reconnects: Int = 0, gaps: [OutputGap] = [], dropNotices: Int = 0,
      exitCode: Int32? = nil, title: String? = nil, lastError: String? = nil,
      replyOverflow: Bool = false, connectionID: UUID? = nil, recovering: Bool = false,
      geometryRevision: UInt64 = 0, replayOrdinal: UInt64 = 0
    ) {
      self.attach = attach
      self.frontier = frontier
      self.attached = attached
      self.reconnects = reconnects
      self.gaps = gaps
      self.dropNotices = dropNotices
      self.exitCode = exitCode
      self.title = title
      self.lastError = lastError
      self.replyOverflow = replyOverflow
      self.connectionID = connectionID
      self.recovering = recovering
      self.geometryRevision = geometryRevision
      self.replayOrdinal = replayOrdinal
    }
  }

  /// Pure attach decision for the raw-replay contract (`internal/phic/wire.go`
  /// and `tui_pane.go:663–795`). It chooses the parser start, the certified
  /// replay span, and whether the current display must be replaced. Free of
  /// I/O so every epoch/retention rule is gated without a socket.
  struct AttachPlan: Equatable {
    var epoch: UInt64
    var oldest: UInt64
    var head: UInt64
    var floorCols: UInt16
    var floorRows: UInt16
    var headCols: UInt16
    var headRows: UInt16
    var eventCursor: ReplayPosition
    var floorEventCursor: ReplayPosition?
    var historyIncomplete: Bool
    var ephemeral: Bool
    /// A different epoch invalidates every old frontier and the display.
    var replacesEpoch: Bool
    /// The local frontier fell below the certified floor.
    var lostFloor: Bool
    /// Start the parser over at the certified floor.
    var needsReset: Bool
    var resetCols: UInt16
    var resetRows: UInt16
    var resetPosition: UInt64
    var resetOrdinal: UInt64
    var replayFrom: UInt64
    var replayOrdinal: UInt64
    var replayThrough: UInt64
    var replayFence: ReplayPosition
    var replayTargetOrdinal: UInt64

    var needsReplay: Bool {
      replayFrom < replayThrough || replayOrdinal < replayTargetOrdinal
    }

    init(
      wire: Phi_Websocket_Terminal_V1_TerminalAttach,
      currentEpoch: UInt64?, currentFrontier: UInt64 = 0, currentOrdinal: UInt64 = 0
    ) throws {
      guard wire.hasEpoch, wire.hasOldest, wire.hasHead, wire.oldest <= wire.head else {
        throw PaneWireError.protocolViolation("attach lacks a usable frontier")
      }
      // The server sends raw bytes now; a checkpoint is a v1 field and a
      // replay_from alone cannot be rendered.
      guard !wire.hasCheckpoint, !wire.hasReplayFrom || wire.replayFrom == 0,
            wire.initialCols >= 1, wire.initialCols <= 65535,
            wire.initialRows >= 1, wire.initialRows <= 65535,
            let headCursor = ReplayPosition(wire.eventCursor),
            headCursor.epoch == wire.epoch, headCursor.seq == wire.head else {
        throw PaneWireError.protocolViolation("attach does not certify its raw history")
      }
      var floor = UInt16(wire.initialCols)
      var floorRows = UInt16(wire.initialRows)
      var headCols = floor
      var headRows = floorRows
      var floorCursor: ReplayPosition?
      if wire.oldest > 0 || wire.hasFloorEventCursor {
        guard let parsedFloor = ReplayPosition(wire.floorEventCursor),
              parsedFloor.epoch == wire.epoch, parsedFloor.seq == wire.oldest,
              parsedFloor.ordinal <= headCursor.ordinal,
              wire.floorCols >= 1, wire.floorCols <= 65535,
              wire.floorRows >= 1, wire.floorRows <= 65535,
              wire.headCols >= 1, wire.headCols <= 65535,
              wire.headRows >= 1, wire.headRows <= 65535 else {
          throw PaneWireError.protocolViolation("attach floor does not certify its window")
        }
        floor = UInt16(wire.floorCols)
        floorRows = UInt16(wire.floorRows)
        headCols = UInt16(wire.headCols)
        headRows = UInt16(wire.headRows)
        floorCursor = parsedFloor
      }
      let sameEpoch = currentEpoch == wire.epoch
      if sameEpoch, currentFrontier > wire.head {
        throw PaneWireError.protocolViolation("attach frontier is behind this terminal")
      }
      if sameEpoch, currentOrdinal > headCursor.ordinal {
        throw PaneWireError.protocolViolation("attach cursor is behind this terminal")
      }
      let lostFloor = sameEpoch && currentFrontier < wire.oldest
      let replacesEpoch = currentEpoch != nil && !sameEpoch
      let needsReset = currentEpoch == nil || replacesEpoch || lostFloor
      self.epoch = wire.epoch
      self.oldest = wire.oldest
      self.head = wire.head
      self.floorCols = floor
      self.floorRows = floorRows
      self.headCols = headCols
      self.headRows = headRows
      self.eventCursor = headCursor
      self.floorEventCursor = floorCursor
      self.historyIncomplete = wire.historyIncomplete
      self.ephemeral = wire.ephemeral
      self.replacesEpoch = replacesEpoch
      self.lostFloor = lostFloor
      self.needsReset = needsReset
      if needsReset {
        resetCols = floor
        resetRows = floorRows
        resetPosition = wire.oldest
        resetOrdinal = floorCursor?.ordinal ?? 0
        replayFrom = wire.oldest
        replayOrdinal = resetOrdinal
      } else {
        resetCols = 0
        resetRows = 0
        resetPosition = 0
        resetOrdinal = 0
        replayFrom = currentFrontier
        replayOrdinal = currentOrdinal
      }
      replayThrough = wire.head
      replayFence = headCursor
      replayTargetOrdinal = headCursor.ordinal
    }
  }

  /// The certified window a 409 sends in `X-Phi-Replay-Window`
  /// (`internal/phic/replay.go:17–66`).
  struct ReplayWindow: Sendable, Equatable {
    var epoch: UInt64
    var oldest: UInt64
    var head: UInt64
    var floorCols: UInt16
    var floorRows: UInt16
    var headCols: UInt16
    var headRows: UInt16
    var floorEventCursor: ReplayPosition
    var eventCursor: ReplayPosition

    /// The floor moved past the local frontier, or gained a geometry event at
    /// the same byte (`internal/phic/tui_refresh.go:102–105`).
    func advances(from frontier: UInt64, ordinal: UInt64) -> Bool {
      oldest > frontier || (oldest == frontier && floorEventCursor.ordinal > ordinal)
    }

    static func decode(_ raw: String?, epoch: UInt64) -> ReplayWindow? {
      guard let raw, raw.utf8.count <= PaneWireClient.maxReplayWindowHeader,
            let data = raw.data(using: .utf8),
            let header = try? JSONDecoder().decode(Header.self, from: data),
            header.epoch == epoch, header.oldest <= header.head,
            (1...65535).contains(header.floorCols), (1...65535).contains(header.floorRows),
            (1...65535).contains(header.headCols), (1...65535).contains(header.headRows),
            let floor = ReplayPosition(header.floorEventCursor),
            floor.epoch == epoch, floor.seq == header.oldest,
            let head = ReplayPosition(header.eventCursor),
            head.epoch == epoch, head.seq == header.head, head.ordinal >= floor.ordinal
      else { return nil }
      return ReplayWindow(
        epoch: header.epoch, oldest: header.oldest, head: header.head,
        floorCols: UInt16(header.floorCols), floorRows: UInt16(header.floorRows),
        headCols: UInt16(header.headCols), headRows: UInt16(header.headRows),
        floorEventCursor: floor, eventCursor: head)
    }

    private struct Header: Decodable {
      var epoch: UInt64
      var oldest: UInt64
      var head: UInt64
      var floorCols: UInt32
      var floorRows: UInt32
      var headCols: UInt32
      var headRows: UInt32
      var floorEventCursor: String
      var eventCursor: String

      enum CodingKeys: String, CodingKey {
        case epoch, oldest, head
        case floorCols = "floor_cols"
        case floorRows = "floor_rows"
        case headCols = "head_cols"
        case headRows = "head_rows"
        case floorEventCursor = "floor_event_cursor"
        case eventCursor = "event_cursor"
      }
    }
  }

  private struct ReplayExpired: Error {
    let window: ReplayWindow
  }

  public struct ColoredCell: Sendable, Equatable {
    public var row: Int
    public var column: Int
    public var text: String
    public var red: UInt8
    public var green: UInt8
    public var blue: UInt8
  }

  public struct Frame: Sendable, Equatable {
    public var cols: Int
    public var rows: [String]
    public var colored: [ColoredCell]

    public init(cols: Int, rows: [String], colored: [ColoredCell]) {
      self.cols = cols
      self.rows = rows
      self.colored = colored
    }
  }

  private let origin: URL
  private let paneID: String
  private var cols: UInt16
  private var rows: UInt16
  private let gate = WebSocketGate()
  private var terminal: TerminalSession
  private var session: URLSession?
  private var socket: URLSessionWebSocketTask?
  private var attach: Attach?
  private var frontier: UInt64 = 0
  /// Geometry the server has been told about; zero until the first resize.
  private var sentCols: UInt16 = 0
  private var sentRows: UInt16 = 0
  private var resizeGeneration: UInt64 = 0
  private var recoveryDepth = 0
  private var geometryConnectionID: UUID?
  private var geometryRevision: UInt64 = 0
  private var attached = false
  private var stopped = false
  private var backoff = PaneWireClient.initialBackoff
  /// Geometry events already applied; a live commit is recognised by its ordinal.
  private var replayOrdinal: UInt64 = 0
  private var reconnects = 0
  private var gaps: [OutputGap] = []
  private var dropNotices = 0
  private var exitCode: Int32?
  private var title: String?
  private var titleRevision: UInt64 = 0
  private var lastPong: Date?
  private var lastError: String?
  private let auth: AccessAuth
  private let observer: TerminalObserver?
  private var currentConnectionID: UUID?
  private var resizeCompletionHook: (@Sendable (UInt16, UInt16) async -> Void)?

  func setResizeCompletionHook(_ hook: (@Sendable (UInt16, UInt16) async -> Void)?) {
    resizeCompletionHook = hook
  }

  func reconnectForTesting() {
    socket?.cancel(with: .goingAway, reason: nil)
  }
  /// Session cookie for the current origin, refreshed before every attempt.
  private var accessToken: String?

  public init(
    origin: URL, paneID: String, cols: UInt16 = 80, rows: UInt16 = 24,
    useKeychain: Bool = true, keychainService: String = "phi-access",
    password: AccessAuth.PasswordProvider? = nil, observer: TerminalObserver? = nil
  ) throws {
    guard let scheme = origin.scheme?.lowercased(), scheme == "http" || scheme == "https",
          origin.host != nil, cols >= 1, rows >= 1 else {
      throw PaneWireError.badOrigin
    }
    guard let terminal = TerminalSession(cols: cols, rows: rows) else {
      throw PaneWireError.badOrigin
    }
    self.origin = origin
    self.paneID = paneID
    self.cols = cols
    self.rows = rows
    self.terminal = terminal
    self.auth = AccessAuth(
      origin: origin, useKeychain: useKeychain, keychainService: keychainService,
      password: password)
    self.observer = observer
  }

  /// Attach and read until `stop()`/`close()`, re-attaching with backoff. Each
  /// attempt resyncs from the attach's certified raw history, never from stale
  /// screen state.
  public func run() async {
    while !stopped {
      do {
        try await connect()
      } catch {
        lastError = String(describing: error)
        switch error as? PaneWireError {
        case .observerFailure, .staleConnection:
          break
        default:
          // A rejected session must not be retried as-is; the next attempt logs
          // in again from the cached verifier, which needs no password.
          await auth.invalidate()
        }
      }
      guard !stopped else { break }
      reconnects += 1
      do {
        try await Task.sleep(for: backoff)
      } catch {
        break
      }
      backoff = min(backoff * 2, Self.maxBackoff)
    }
  }

  public func stop() {
    stopped = true
    currentConnectionID = nil
    socket?.cancel(with: .goingAway, reason: nil)
    socket = nil
    attached = false
  }

  public func close() {
    stop()
    session?.invalidateAndCancel()
    session = nil
    terminal.free()
  }

  public func status() -> Status {
    Status(
      attach: attach,
      frontier: frontier,
      attached: attached && socket != nil,
      reconnects: reconnects,
      gaps: gaps,
      dropNotices: dropNotices,
      exitCode: exitCode,
      title: title,
      lastError: lastError,
      replyOverflow: terminal.replyOverflowed,
      connectionID: currentConnectionID,
      recovering: recoveryDepth > 0,
      geometryRevision: geometryRevision,
      replayOrdinal: replayOrdinal
    )
  }

  /// Visible rows, trailing blanks trimmed, plus cells whose foreground is not
  /// the terminal's default. Byte-exact canonical text arrives with M1.
  public func frame() -> Frame {
    let width = terminal.columnCount()
    let height = terminal.rowCount()
    let defaultFg = terminal.paletteEntry(7)
    var lines: [String] = []
    var colored: [ColoredCell] = []
    for row in 0..<height {
      var cells = [String](repeating: " ", count: width)
      for cell in terminal.cells(inRow: row) where cell.x < width {
        cells[cell.x] = cell.text.isEmpty ? " " : cell.text
        if let fg = cell.foreground, !isDefault(fg, defaultFg) {
          colored.append(ColoredCell(
            row: row, column: cell.x, text: cell.text,
            red: fg.0, green: fg.1, blue: fg.2
          ))
        }
      }
      var line = cells.joined()
      while line.last == " " { line.removeLast() }
      lines.append(line)
    }
    return Frame(cols: width, rows: lines, colored: colored)
  }

  /// Live cursor in viewport cells, or nil while it is off-screen.
  public func cursor() -> (x: Int, y: Int)? {
    terminal.readCursor()
  }

  /// Frozen comparison point: the frontier and the full styled frame read in
  /// one actor hop, so output arriving between the two reads cannot be raced
  /// by an oracle capture (§9.2).
  public func freeze() -> (status: Status, frame: TerminalFrame?) {
    (status(), terminal.readFrame())
  }

  /// Full styled frame of the terminal this client owns.
  public func readFrame() -> TerminalFrame? {
    terminal.readFrame()
  }

  /// Sends raw bytes as ≤1 MiB frames. `.sentUnconfirmed` means bytes may have
  /// reached the server, so they must never be resent automatically.
  public func sendInput(_ bytes: [UInt8]) async -> InputDelivery {
    guard !bytes.isEmpty, attached, let socket, !stopped else { return .neverSent }
    var at = 0
    while at < bytes.count {
      let end = min(at + Self.maxInputChunk, bytes.count)
      var frame = Phi_Websocket_Terminal_V1_TerminalClientFrame()
      frame.payload = .input(Data(bytes[at..<end]))
      guard let encoded = try? frame.serializedData() else { return .sentUnconfirmed }
      do {
        try await socket.send(.data(encoded))
      } catch {
        return .sentUnconfirmed
      }
      at = end
    }
    return .sentUnconfirmed
  }

  /// Applies the geometry locally and asks the server to match it. Refused
  /// before attach so no sizing races the bootstrap. Compared against the last
  /// geometry the server was told, not against the local one: attach already
  /// applies the CLI geometry, and comparing to it would suppress the request.
  public func sendResize(cols newCols: UInt16, rows newRows: UInt16) async -> Bool {
    guard newCols >= 1, newRows >= 1, !stopped, !Task.isCancelled else { return false }
    cols = newCols
    rows = newRows
    guard attached, recoveryDepth == 0, let socket else { return false }
    if newCols == sentCols, newRows == sentRows { return true }
    resizeGeneration &+= 1
    let generation = resizeGeneration
    let connection = currentConnectionID
    var frame = Phi_Websocket_Terminal_V1_TerminalClientFrame()
    var resize = Phi_Websocket_Terminal_V1_TerminalResize()
    resize.cols = UInt32(newCols)
    resize.rows = UInt32(newRows)
    frame.payload = .resize(resize)
    guard let encoded = try? frame.serializedData() else { return false }
    // An in-flight write makes the previous size unsafe for deduplication.
    sentCols = 0
    sentRows = 0
    do {
      try await socket.send(.data(encoded))
    } catch {
      return false
    }
    await resizeCompletionHook?(newCols, newRows)
    guard !stopped, !Task.isCancelled, attached, recoveryDepth == 0, self.socket === socket,
          currentConnectionID == connection, resizeGeneration == generation else { return false }
    sentCols = newCols
    sentRows = newRows
    terminal.resize(cols: newCols, rows: newRows)
    return true
  }

  /// One authenticated binary GET. The cookie is origin-bound and only ever
  /// attached to this client's own origin (§7.4). The status and headers stay
  /// visible so a 409 can carry its certified replay window.
  private func get(
    path: String, query: [URLQueryItem], timeout: TimeInterval, maxBytes: Int
  ) async throws -> (Data, HTTPURLResponse) {
    var comps = URLComponents(url: origin, resolvingAgainstBaseURL: false)
    comps?.path = path
    comps?.queryItems = query
    guard let url = comps?.url else { throw PaneWireError.badOrigin }
    var request = URLRequest(url: url)
    request.timeoutInterval = timeout
    if let accessToken {
      request.setValue(
        "\(AccessAuth.cookieName)=\(accessToken)", forHTTPHeaderField: "Cookie")
    }
    // Identity keeps the reply body readable as the exact bytes on the wire.
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    let session = currentSession()
    let (bytes, response) = try await session.bytes(for: request)
    defer { bytes.task.cancel() }
    guard let http = response as? HTTPURLResponse else {
      throw PaneWireError.protocolViolation("reply is not HTTP")
    }
    if http.statusCode == 401 { await auth.invalidate() }
    return (try await readBoundedHTTPBody(bytes, maxBytes: maxBytes), http)
  }
  /// Message bound applied before protobuf decode: 4 MiB in, +1 out (§6.2).
  static func validateMessage(_ data: Data) throws {
    guard !data.isEmpty else {
      throw PaneWireError.protocolViolation("empty application message")
    }
    guard data.count <= maxMessage else {
      throw PaneWireError.protocolViolation("message exceeds the 4 MiB bound")
    }
  }

  func validateSubprotocolSelected(_ selected: String?) throws {
    guard selected == Self.subprotocol else {
      throw PaneWireError.subprotocol(selected)
    }
  }

  /// Pure continuity step so ordered delivery is testable without a socket.
  enum Continuity: Equatable {
    case deliver(start: UInt64, skip: Int)
    case duplicate
    case gap(from: UInt64, to: UInt64)

    static func step(start: UInt64, length: Int, frontier: UInt64) -> Continuity {
      if start == frontier { return .deliver(start: start, skip: 0) }
      if start > frontier { return .gap(from: frontier, to: start) }
      let overlap = frontier - start
      if overlap >= UInt64(length) { return .duplicate }
      return .deliver(start: frontier, skip: Int(overlap))
    }
  }

  private var escapedPaneID: String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/?#")
    return paneID.addingPercentEncoding(withAllowedCharacters: allowed) ?? paneID
  }

  private func currentSession() -> URLSession {
    if let session { return session }
    let created = URLSession(configuration: .ephemeral, delegate: gate, delegateQueue: nil)
    session = created
    return created
  }

  func webSocketURL() throws -> URL {
    var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
    components?.scheme = origin.scheme?.lowercased() == "https" ? "wss" : "ws"
    components?.path = "/ws/pane/\(escapedPaneID)"
    guard let url = components?.url else { throw PaneWireError.badOrigin }
    return url
  }

  private func connect() async throws {
    let connection = UUID()
    currentConnectionID = connection
    defer {
      if currentConnectionID == connection {
        currentConnectionID = nil
        attached = false
      }
    }
    let session = currentSession()
    do {
      accessToken = try await auth.token()
    } catch {
      throw PaneWireError.accessDenied(String(describing: error))
    }
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
    var request = URLRequest(url: try webSocketURL())
    request.setValue(Self.subprotocol, forHTTPHeaderField: "Sec-WebSocket-Protocol")
    if let accessToken {
      request.setValue(
        "\(AccessAuth.cookieName)=\(accessToken)", forHTTPHeaderField: "Cookie")
    }
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = Self.maxMessage + 1
    socket = task
    lastPong = nil
    gate.begin(task)
    task.resume()
    defer {
      task.cancel(with: .goingAway, reason: nil)
      if socket === task { socket = nil }
      if currentConnectionID == connection { attached = false }
    }

    switch await gate.opened() {
    case .failed(let reason):
      throw PaneWireError.protocolViolation(reason)
    case .opened(let selected):
      guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      try validateSubprotocolSelected(selected)
    }

    let heartbeat = Task { await self.heartbeat(task) }
    defer { heartbeat.cancel() }

    let first = try await receive(task)
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
    guard case .attach(let wire) = first.payload else {
      throw PaneWireError.protocolViolation("first frame is not attach")
    }
    let plan = try await applyAttach(wire, connection: connection)
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
    if plan.needsReplay {
      try await recover(
        from: plan.replayFrom, through: plan.replayThrough,
        fence: plan.replayFence, targetOrdinal: plan.replayTargetOrdinal,
        latest: false, historical: true, connection: connection)
    }
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
    _ = terminal.takePtyReplies()
    attached = true
    _ = await sendResize(cols: cols, rows: rows)
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }

    while isCurrent(connection) {
      let frame = try await receive(task)
      guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      guard let payload = frame.payload else { continue }
      switch payload {
      case .output(let output):
        try await applyOutput(output, connection: connection)
        guard isCurrent(connection) else { throw PaneWireError.staleConnection }
        await flushTerminalReplies(on: task, connection: connection)
      case .pong:
        lastPong = Date()
      case .exit(let exit):
        exitCode = exit.hasCode ? exit.code : 0
        stopped = true
        currentConnectionID = nil
      case .dropNotice:
        dropNotices += 1
      case .title(let push):
        guard push.hasRevision, push.revision >= titleRevision else { continue }
        titleRevision = push.revision
        title = push.title
      case .geometry(let change):
        try await adoptGeometry(change, connection: connection)
      case .attach, .bridgeState, .settlement, .notification, .refreshResult:
        continue
      }
    }
  }

  /// Terminal replies (DSR, DA) belong back on the PTY. Live output only:
  /// restored snapshot bytes are history and must never answer.
  private func flushTerminalReplies(
    on task: URLSessionWebSocketTask, connection: UUID
  ) async {
    let replies = terminal.takePtyReplies()
    guard !replies.isEmpty, replies.count <= 64 << 10, attached, isCurrent(connection) else { return }
    var frame = Phi_Websocket_Terminal_V1_TerminalClientFrame()
    frame.payload = .input(Data(replies))
    guard let encoded = try? frame.serializedData(), isCurrent(connection) else { return }
    try? await task.send(.data(encoded))
  }

  /// One committed backend resize from the live stream. The server owns the
  /// geometry, so this is applied as it lands and never answered with a
  /// resize of our own (`internal/phic/tui_pane.go:678–699`).
  private func adoptGeometry(
    _ change: Phi_Websocket_Terminal_V1_TerminalGeometry, connection: UUID
  ) async throws {
    guard let position = ReplayPosition(change.eventCursor),
          position.epoch == attach?.epoch, position.seq <= frontier,
          position.ordinal > replayOrdinal,
          (1...65535).contains(change.cols), (1...65535).contains(change.rows) else {
      return
    }
    replayOrdinal = position.ordinal
    terminal.resize(cols: UInt16(change.cols), rows: UInt16(change.rows))
    try await emit(
      .resize(
        connection: connection, epoch: attach?.epoch ?? position.epoch,
        position: position.seq, cols: UInt16(change.cols), rows: UInt16(change.rows)),
      connection: connection)
  }

  private func isCurrent(_ connection: UUID) -> Bool {
    !stopped && (currentConnectionID == nil || currentConnectionID == connection)
  }

  private func emit(_ event: TerminalObservation, connection: UUID) async throws {
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
    guard let observer else { return }
    if geometryConnectionID != connection {
      geometryConnectionID = connection
      geometryRevision = 0
    }
    switch event {
    case .reset, .resize: geometryRevision &+= 1
    case .bytes: break
    }
    do {
      try await observer(event)
    } catch {
      guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      throw PaneWireError.observerFailure(String(describing: error))
    }
    guard isCurrent(connection) else { throw PaneWireError.staleConnection }
  }

  /// Stages the certified raw-history start before notifying the view or
  /// committing a new frontier. A cold attach, a new epoch, or a frontier that
  /// fell below the floor starts a fresh parser at the floor geometry; every
  /// other attach keeps the display and replays only the delta.
  @discardableResult
  func applyAttach(
    _ wire: Phi_Websocket_Terminal_V1_TerminalAttach, connection: UUID? = nil
  ) async throws -> AttachPlan {
    let token = connection ?? currentConnectionID ?? UUID()
    guard isCurrent(token) else { throw PaneWireError.staleConnection }
    let plan = try AttachPlan(
      wire: wire, currentEpoch: attach?.epoch, currentFrontier: frontier,
      currentOrdinal: replayOrdinal)
    if plan.needsReset {
      try await resetTerminal(
        epoch: plan.epoch, frontier: plan.resetPosition,
        cols: plan.resetCols, rows: plan.resetRows,
        ordinal: plan.resetOrdinal, connection: token)
    }
    if plan.replacesEpoch {
      gaps.removeAll()
      exitCode = nil
      dropNotices = 0
      title = nil
      titleRevision = 0
    }
    attach = Attach(
      epoch: plan.epoch, oldest: plan.oldest, head: plan.head,
      floorCols: plan.floorCols, floorRows: plan.floorRows,
      headCols: plan.headCols, headRows: plan.headRows,
      eventCursor: plan.eventCursor, floorEventCursor: plan.floorEventCursor,
      historyIncomplete: plan.historyIncomplete, ephemeral: plan.ephemeral)
    sentCols = 0
    sentRows = 0
    backoff = Self.initialBackoff
    return plan
  }

  /// Installs a fresh parser at one certified position and clears the visible
  /// view only after the reset observer accepts it. Empty bytes are deliberate:
  /// the history that follows arrives as ordered `.bytes` and `.resize` events.
  private func resetTerminal(
    epoch: UInt64, frontier position: UInt64, cols: UInt16, rows: UInt16,
    ordinal: UInt64, connection: UUID
  ) async throws {
    guard cols >= 1, rows >= 1,
          observer == nil || (cols >= 2 && rows >= 1),
          let fresh = TerminalSession(cols: cols, rows: rows) else {
      throw PaneWireError.protocolViolation("could not create a terminal at the certified floor")
    }
    do {
      try await emit(.reset(
        connection: connection, epoch: epoch, frontier: position,
        cols: cols, rows: rows, bytes: Data()), connection: connection)
    } catch {
      fresh.free()
      throw error
    }
    guard isCurrent(connection) else {
      fresh.free()
      throw PaneWireError.staleConnection
    }
    terminal.free()
    terminal = fresh
    _ = terminal.takePtyReplies()
    frontier = position
    replayOrdinal = ordinal
  }

  /// Fetches one bounded `/replay` page. `latest` captures the server's current
  /// head as a finite fence for gap healing; `fence` keeps a cold bootstrap on
  /// the attach's certified head while pages stream in.
  private func fetchReplay(
    from: UInt64, through: UInt64, fence: ReplayPosition?, latest: Bool,
    after: ReplayPosition
  ) async throws -> ReplayPage {
    guard let attach else { throw PaneWireError.notAttached }
    guard after.epoch == attach.epoch, after.seq == from else {
      throw PaneWireError.protocolViolation("replay cursor does not certify its start")
    }
    if !latest {
      guard let fence, fence.epoch == attach.epoch, fence.seq == through,
            fence.ordinal >= after.ordinal else {
        throw PaneWireError.protocolViolation("replay fence does not certify its end")
      }
    }
    var query = [
      URLQueryItem(name: "epoch", value: String(attach.epoch)),
      URLQueryItem(name: "from", value: String(from)),
      URLQueryItem(name: "after_event_cursor", value: after.description),
    ]
    if latest {
      query.append(URLQueryItem(name: "through", value: "latest"))
    } else {
      query.append(URLQueryItem(name: "through", value: String(through)))
      query.append(URLQueryItem(name: "through_event_cursor", value: fence!.description))
    }
    let (body, response) = try await get(
      path: "/api/terminals/\(escapedPaneID)/replay", query: query,
      timeout: 10, maxBytes: ReplayPage.maxBodyBytes)
    if response.statusCode == 409,
       let window = ReplayWindow.decode(
        response.value(forHTTPHeaderField: "X-Phi-Replay-Window"), epoch: attach.epoch) {
      throw ReplayExpired(window: window)
    }
    guard response.statusCode == 200 else { throw PaneWireError.http(response.statusCode) }
    return try ReplayPage.decode(
      body, epoch: attach.epoch, from: from,
      through: latest ? nil : through,
      fence: latest ? nil : fence!.description, after: after)
  }

  /// Adopts the floor a 409 certified, dropping the lost prefix instead of
  /// inventing bytes (`internal/phic/tui_refresh.go:107–126`).
  private func adopt(window: ReplayWindow, connection: UUID) async throws {
    guard var current = attach, window.epoch == current.epoch else {
      throw PaneWireError.protocolViolation("replay window belongs to another epoch")
    }
    try await resetTerminal(
      epoch: window.epoch, frontier: window.oldest,
      cols: window.floorCols, rows: window.floorRows,
      ordinal: window.floorEventCursor.ordinal, connection: connection)
    current.oldest = window.oldest
    current.head = max(current.head, window.head)
    current.floorCols = window.floorCols
    current.floorRows = window.floorRows
    current.headCols = window.headCols
    current.headRows = window.headRows
    current.eventCursor = window.eventCursor
    current.floorEventCursor = window.floorEventCursor
    attach = current
  }

  /// Streams bounded replay pages from `from` to `through`. A page that reports
  /// no progress stops recovery; an evicted floor resumes at the certified
  /// window instead of guessing the lost prefix.
  func recover(
    from: UInt64, through: UInt64, fence: ReplayPosition? = nil,
    targetOrdinal: UInt64? = nil, latest: Bool, historical: Bool, connection: UUID
  ) async throws {
    recoveryDepth += 1
    resizeGeneration &+= 1
    sentCols = 0
    sentRows = 0
    defer { recoveryDepth -= 1 }
    guard let current = attach else { throw PaneWireError.notAttached }
    if observer != nil {
      // Reassert geometry before suspended recovery can race a local resize.
      try await emit(.resize(
        connection: connection, epoch: current.epoch, position: frontier,
        cols: UInt16(clamping: terminal.columnCount()),
        rows: UInt16(clamping: terminal.rowCount())), connection: connection)
    }
    let source: FeedSource = observer != nil && historical
      ? .boundary : (historical ? .replay : .live)
    var at = from
    var end = through
    var fence = fence
    var targetOrdinal = targetOrdinal
    var resets = 0
    while at < end || (targetOrdinal.map { replayOrdinal < $0 } ?? false) {
      guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      let after = ReplayPosition(epoch: current.epoch, seq: at, ordinal: replayOrdinal)
      let page: ReplayPage
      do {
        page = try await fetchReplay(
          from: at, through: end, fence: fence, latest: latest, after: after)
        guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      } catch let expired as ReplayExpired {
        resets += 1
        guard resets <= (latest ? 2 : 1),
              expired.window.epoch == current.epoch,
              expired.window.advances(from: at, ordinal: replayOrdinal) else {
          throw PaneWireError.protocolViolation("recovery kept losing its prefix")
        }
        try await adopt(window: expired.window, connection: connection)
        at = expired.window.oldest
        if !latest {
          end = expired.window.head
          fence = expired.window.eventCursor
          targetOrdinal = expired.window.eventCursor.ordinal
        }
        continue
      }
      guard page.end > at || page.eventCursor.ordinal > replayOrdinal else {
        throw PaneWireError.protocolViolation("replay page made no progress")
      }
      try await apply(page, source: source, connection: connection)
      at = page.end
      if let target = targetOrdinal, page.eventCursor.ordinal >= target {
        targetOrdinal = nil
      }
    }
  }

  func applyReplayPage(
    _ page: ReplayPage, source: FeedSource, connection: UUID? = nil
  ) async throws {
    let token = connection ?? currentConnectionID ?? UUID()
    try await apply(page, source: source, connection: token)
  }

  private func apply(
    _ page: ReplayPage, source: FeedSource, connection: UUID
  ) async throws {
    guard page.start == frontier else {
      throw PaneWireError.protocolViolation("replay page starts away from the frontier")
    }
    let segments = page.segments(from: frontier)
    if observer != nil, segments.contains(where: { segment in
      if case .resize(_, let cols, let rows) = segment { return cols < 2 || rows < 1 }
      return false
    }) {
      throw PaneWireError.protocolViolation("unsupported replay geometry")
    }
    for segment in segments {
      guard isCurrent(connection) else { throw PaneWireError.staleConnection }
      switch segment {
      case .bytes(let start, let end, let data):
        terminal.feed([UInt8](data), source: source)
        try await emit(.bytes(
          connection: connection, epoch: attach?.epoch ?? page.epoch,
          start: start, end: end, data: data), connection: connection)
        frontier = max(frontier, end)
      case .resize(let position, let cols, let rows):
        terminal.resize(cols: cols, rows: rows)
        try await emit(.resize(
          connection: connection, epoch: attach?.epoch ?? page.epoch,
          position: position, cols: cols, rows: rows), connection: connection)
        frontier = max(frontier, position)
      }
    }
    replayOrdinal = page.eventCursor.ordinal
    frontier = max(frontier, page.end)
  }

  /// Applies one live output frame, healing a hole from the recording first.
  func applyOutput(
    _ output: Phi_Websocket_Terminal_V1_TerminalOutput, connection: UUID? = nil
  ) async throws {
    let token = connection ?? currentConnectionID ?? UUID()
    guard isCurrent(token) else { throw PaneWireError.staleConnection }
    guard output.hasStart else {
      throw PaneWireError.protocolViolation("output without start")
    }
    guard output.data.count <= Self.maxSpan else {
      throw PaneWireError.protocolViolation("output span exceeds 2 MiB")
    }
    if output.start > frontier {
      gaps.append(OutputGap(from: frontier, to: output.start))
      if gaps.count > 8 { gaps.removeFirst() }
      try await recover(
        from: frontier, through: output.start, latest: true,
        historical: false, connection: token)
      guard isCurrent(token) else { throw PaneWireError.staleConnection }
    }
    let (end, overflowed) = output.start.addingReportingOverflow(UInt64(output.data.count))
    guard !overflowed else {
      throw PaneWireError.protocolViolation("output span overflows the frontier")
    }
    guard end > frontier else { return }
    guard case .deliver(_, let skip) = Continuity.step(
      start: output.start, length: output.data.count, frontier: frontier) else { return }
    let bytes = Data(output.data.dropFirst(skip))
    let start = frontier
    terminal.feed([UInt8](bytes), source: .live)
    try await emit(.bytes(
      connection: token, epoch: attach?.epoch ?? 0,
      start: start, end: end, data: bytes), connection: token)
    frontier = max(frontier, end)
  }

  private func receive(_ task: URLSessionWebSocketTask) async throws -> Phi_Websocket_Terminal_V1_TerminalServerFrame {
    let message = try await task.receive()
    let data: Data
    switch message {
    case .data(let payload):
      data = payload
    case .string:
      throw PaneWireError.protocolViolation("text frame on the binary pane endpoint")
    @unknown default:
      throw PaneWireError.protocolViolation("unknown WebSocket message kind")
    }
    try Self.validateMessage(data)
    var options = BinaryDecodingOptions()
    options.messageDepthLimit = 100
    do {
      return try Phi_Websocket_Terminal_V1_TerminalServerFrame(serializedBytes: [UInt8](data), options: options)
    } catch {
      throw PaneWireError.protocolViolation("protobuf decode failed: \(error)")
    }
  }

  private func heartbeat(_ task: URLSessionWebSocketTask) async {
    while !Task.isCancelled {
      do {
        try await Task.sleep(for: Self.pingInterval)
      } catch {
        return
      }
      let sentAt = Date()
      do {
        try await task.send(.data(Self.pingFrame))
      } catch {
        return
      }
      do {
        try await Task.sleep(for: Self.pongTimeout)
      } catch {
        return
      }
      if (lastPong ?? .distantPast) < sentAt {
        // Silent link: drop the socket so the loop reconnects and resyncs.
        task.cancel(with: .goingAway, reason: nil)
        return
      }
    }
  }

  private func isDefault(_ fg: (UInt8, UInt8, UInt8), _ other: (UInt8, UInt8, UInt8)?) -> Bool {
    guard let other else { return false }
    return fg.0 == other.0 && fg.1 == other.1 && fg.2 == other.2
  }

  private static let pingFrame: Data = {
    var frame = Phi_Websocket_Terminal_V1_TerminalClientFrame()
    frame.payload = .ping(Phi_Websocket_Terminal_V1_TerminalPing())
    return (try? frame.serializedData()) ?? Data()
  }()
}

public enum PaneWireError: Error, Equatable {
  case badOrigin
  case notAttached
  case subprotocol(String?)
  case protocolViolation(String)
  case observerFailure(String)
  case staleConnection
  case outputGap(from: UInt64, to: UInt64)
  case http(Int)
  /// Attaching needs an access session and none could be obtained.
  case accessDenied(String)
}

/// Whether bytes may already have reached the server. Only `.neverSent` work
/// may be retried; `.sentUnconfirmed` work is shown, never resent.
public enum InputDelivery: Sendable, Equatable {
  case neverSent
  case sentUnconfirmed
}

/// Reports the selected WebSocket subprotocol before any application data.
private final class WebSocketGate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  enum OpenResult: Sendable {
    case opened(String?)
    case failed(String)
  }

  private let lock = NSLock()
  private var result: OpenResult?
  private var currentTask: URLSessionWebSocketTask?
  private var waiters: [CheckedContinuation<OpenResult, Never>] = []

  func begin(_ task: URLSessionWebSocketTask) {
    lock.lock()
    currentTask = task
    result = nil
    lock.unlock()
  }

  func opened() async -> OpenResult {
    await withCheckedContinuation { continuation in
      lock.lock()
      if let result {
        lock.unlock()
        continuation.resume(returning: result)
      } else {
        waiters.append(continuation)
        lock.unlock()
      }
    }
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol `protocol`: String?
  ) {
    finish(.opened(`protocol`), from: webSocketTask)
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    finish(.failed("socket closed before opening (code \(closeCode.rawValue))"), from: webSocketTask)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    finish(.failed("handshake failed: \(error.localizedDescription)"), from: task)
  }

  /// Ignores events from earlier attempts and this session's HTTP tasks.
  private func finish(_ value: OpenResult, from task: URLSessionTask) {
    lock.lock()
    guard task === currentTask else {
      lock.unlock()
      return
    }
    guard result == nil else {
      lock.unlock()
      return
    }
    result = value
    let pending = waiters
    waiters = []
    lock.unlock()
    for waiter in pending { waiter.resume(returning: value) }
  }
}
