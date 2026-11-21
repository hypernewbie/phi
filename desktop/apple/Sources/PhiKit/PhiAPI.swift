import Foundation
import PhiTerminal

/// One resumable server session (`pkg/session.Session`). `time_updated` is
/// Go's RFC 3339, with or without fractional seconds and with a UTC offset.
public struct PhiSession: Sendable, Equatable, Decodable, Identifiable {
  public let id: String
  public let title: String
  public let cwd: String
  public let coder: String
  public let timeUpdated: Date

  enum CodingKeys: String, CodingKey {
    case id, title, cwd, coder
    case timeUpdated = "time_updated"
  }

  public init(id: String, title: String, cwd: String, coder: String, timeUpdated: Date) {
    self.id = id
    self.title = title
    self.cwd = cwd
    self.coder = coder
    self.timeUpdated = timeUpdated
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try container.decode(String.self, forKey: .title)
    cwd = try container.decode(String.self, forKey: .cwd)
    coder = try container.decode(String.self, forKey: .coder)
    let raw = try container.decode(String.self, forKey: .timeUpdated)
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    if let date = fractional.date(from: raw) ?? plain.date(from: raw) {
      timeUpdated = date
    } else {
      throw DecodingError.dataCorruptedError(
        forKey: .timeUpdated, in: container,
        debugDescription: "time_updated is not RFC 3339: \(raw)")
    }
  }
}

/// One markdown file in a configured markdown dir (`MDFileEntry`).
public struct PhiMarkdownFile: Sendable, Equatable, Decodable {
  public let path: String
  public let name: String
  public let dir: String
}

public enum PhiAPIError: Error, Equatable {
  case badOrigin
  case http(Int)
  case decoding(String)
  case protocolViolation(String)
  case replayLimitExceeded(Int)
}

/// The server JSON surface the native UI panels need: resumable sessions,
/// markdown files, the brand version, pane spawning, and the raw replay of a
/// spawned pane (the diff viewer's bytes).
public struct PhiAPI: Sendable {
  public let origin: URL
  public let auth: AccessAuth

  public init(origin: URL, password: AccessAuth.PasswordProvider? = nil, useKeychain: Bool = false) {
    self.origin = origin
    self.auth = AccessAuth(origin: origin, useKeychain: useKeychain, password: password)
  }

  /// One authenticated JSON GET with a bounded body.
  private func getJSON(path: String, query: [URLQueryItem]) async throws -> Data {
    var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
    components?.path = path
    components?.queryItems = query
    guard let url = components?.url else { throw PhiAPIError.badOrigin }
    var request = URLRequest(url: url)
    request.timeoutInterval = 15
    if let token = try await auth.token() {
      request.setValue("\(AccessAuth.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
    }
    let (bytes, response) = try await URLSession.shared.bytes(for: request)
    defer { bytes.task.cancel() }
    guard let http = response as? HTTPURLResponse else {
      throw PhiAPIError.badOrigin
    }
    guard http.statusCode == 200 else {
      if http.statusCode == 401 { await auth.invalidate() }
      throw PhiAPIError.http(http.statusCode)
    }
    return try await readBoundedHTTPBody(bytes, maxBytes: 4 << 20)
  }

  /// One authenticated JSON POST with a JSON body; returns the reply JSON.
  @discardableResult
  private func postJSON(path: String, body: [String: Any]) async throws -> [String: Any] {
    var url = origin
    url.append(path: path)
    guard URLComponents(url: url, resolvingAgainstBaseURL: false)?.url != nil else {
      throw PhiAPIError.badOrigin
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 15
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token = try await auth.token() {
      request.setValue("\(AccessAuth.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
    }
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (bytes, response) = try await URLSession.shared.bytes(for: request)
    return try await Self.decodePostJSONResponse(
      bytes, response: response, path: path, auth: auth)
  }

  static func decodePostJSONResponse(
    _ bytes: URLSession.AsyncBytes, response: URLResponse, path: String,
    auth: AccessAuth, maxBytes: Int = 4 << 20
  ) async throws -> [String: Any] {
    defer { bytes.task.cancel() }
    guard let http = response as? HTTPURLResponse else {
      throw PhiAPIError.badOrigin
    }
    guard http.statusCode == 200 else {
      if http.statusCode == 401 { await auth.invalidate() }
      throw PhiAPIError.http(http.statusCode)
    }
    let data = try await readBoundedHTTPBody(bytes, maxBytes: maxBytes)
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw PhiAPIError.decoding(path)
    }
    return object
  }

  /// The resumable sessions one coder lists, most recently updated first.
  public func sessions(coder: String) async throws -> [PhiSession] {
    let data = try await getJSON(
      path: "/api/sessions",
      query: [URLQueryItem(name: "coder", value: coder)])
    return try JSONDecoder().decode([PhiSession].self, from: data)
  }

  /// The markdown files in the server's configured markdown dirs.
  public func markdownFiles() async throws -> [PhiMarkdownFile] {
    let data = try await getJSON(path: "/api/markdown/files", query: [])
    return try JSONDecoder().decode([PhiMarkdownFile].self, from: data)
  }

  /// One markdown file's raw text.
  public func markdownFile(path: String) async throws -> String {
    let data = try await getJSON(
      path: "/api/markdown/file", query: [URLQueryItem(name: "path", value: path)])
    return String(decoding: data, as: UTF8.self)
  }

  /// The absolute URL for an image referenced by a markdown file, served
  /// through the server's asset endpoint.
  public func markdownAssetURL(path: String) -> URL? {
    var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
    components?.path = "/api/markdown/asset"
    components?.queryItems = [URLQueryItem(name: "path", value: path)]
    return components?.url
  }

  /// `/api/version`, for the sidebar footer.
  public func version() async throws -> String {
    let data = try await getJSON(path: "/api/version", query: [])
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let version = object["version"] as? String else {
      throw PhiAPIError.decoding("/api/version")
    }
    return version
  }

  /// Spawns one pane. `sessionID` resumes a session; `title` names the tab.
  @discardableResult
  public func spawn(
    coder: String, cwd: String? = nil, sessionID: String? = nil, title: String? = nil,
    cols: UInt16? = nil, rows: UInt16? = nil
  ) async throws -> String {
    var body: [String: Any] = ["coder": coder]
    if let cwd { body["cwd"] = cwd }
    if let sessionID { body["session_id"] = sessionID }
    if let title { body["title"] = title }
    if let cols, let rows {
      body["cols"] = Int(cols)
      body["rows"] = Int(rows)
    }
    let reply = try await postJSON(path: "/api/terminals", body: body)
    guard let paneID = reply["pane_id"] as? String, !paneID.isEmpty else {
      throw PhiAPIError.decoding("/api/terminals")
    }
    return paneID
  }

  /// Spawns the diff pane for a workspace (`git diff` in a PTY).
  @discardableResult
  public func spawnDiff(cwd: String? = nil, type: String? = nil) async throws -> String {
    var body: [String: Any] = [:]
    if let cwd { body["cwd"] = cwd }
    if let type { body["type"] = type }
    let reply = try await postJSON(path: "/api/diff", body: body)
    guard let paneID = reply["pane_id"] as? String, !paneID.isEmpty else {
      throw PhiAPIError.decoding("/api/diff")
    }
    return paneID
  }

  /// Appends one page without allowing a journal to grow without bound in the
  /// diff viewer's client process.
  static let replayByteLimit = 16 << 20

  static func appendReplayPage(_ page: Data, to collected: inout Data, limit: Int = replayByteLimit)
    throws {
    guard limit >= collected.count, page.count <= limit - collected.count else {
      throw PhiAPIError.replayLimitExceeded(limit)
    }
    collected.append(page)
  }

  /// The raw replay bytes of one pane, whole journal up to a 16 MiB client-side
  /// cap: dial the v3 socket for the certified window, then page `/replay` from
  /// the floor to the head.
  public func replayAll(pane: String) async throws -> Data {
    let census = try await AttachProbe.fetch(origin: origin, pane: pane, auth: auth)
    let epoch = census.epoch
    let head = census.head
    var from = census.oldest
    var ordinal = UInt64(0)
    if let floor = census.floorEventCursor {
      from = floor.seq
      ordinal = floor.ordinal
    }
    var collected = Data()
    var latest = true
    var fence: ReplayPosition?
    var throughValue: UInt64?
    while from < head || (fence.map({ ordinal < $0.ordinal }) ?? false) {
      var allowed = CharacterSet.urlPathAllowed
      allowed.remove(charactersIn: "/?#")
      let escaped = pane.addingPercentEncoding(withAllowedCharacters: allowed) ?? pane
      var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
      components?.path = "/api/terminals/\(escaped)/replay"
      var query = [
        URLQueryItem(name: "epoch", value: String(epoch)),
        URLQueryItem(name: "from", value: String(from)),
        URLQueryItem(
          name: "after_event_cursor",
          value: ReplayPosition(epoch: epoch, seq: from, ordinal: ordinal).description),
      ]
      if latest {
        query.append(URLQueryItem(name: "through", value: "latest"))
      } else {
        guard let throughValue, let fence else {
          throw PhiAPIError.protocolViolation("replay fence missing after first page")
        }
        query.append(URLQueryItem(name: "through", value: String(throughValue)))
        query.append(URLQueryItem(name: "through_event_cursor", value: fence.description))
      }
      components?.queryItems = query
      guard let url = components?.url else { throw PhiAPIError.badOrigin }
      var request = URLRequest(url: url)
      request.timeoutInterval = 15
      if let token = try await auth.token() {
        request.setValue("\(AccessAuth.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
      }
      let (bytes, response) = try await URLSession.shared.bytes(for: request)
      defer { bytes.task.cancel() }
      guard let http = response as? HTTPURLResponse else { throw PhiAPIError.badOrigin }
      guard http.statusCode == 200 else {
        if http.statusCode == 401 { await auth.invalidate() }
        throw PhiAPIError.http(http.statusCode)
      }
      let body = try await readBoundedHTTPBody(bytes, maxBytes: ReplayPage.maxBodyBytes)
      let page = try ReplayPage.decode(
        body, epoch: epoch, from: from, through: throughValue,
        fence: fence?.description, after: ReplayPosition(epoch: epoch, seq: from, ordinal: ordinal))
      guard page.end > from || page.eventCursor.ordinal > ordinal else {
        throw PhiAPIError.protocolViolation("replay page made no progress")
      }
      try Self.appendReplayPage(page.data, to: &collected)
      from = page.end
      ordinal = page.eventCursor.ordinal
      if latest {
        latest = false
        throughValue = page.through
        fence = page.throughCursor
      }
    }
    return collected
  }
}
