import Foundation

/// One ordered input for both the emulator and the terminal-view observer.
public enum RecordingSegment: Equatable, Sendable {
  case bytes(start: UInt64, end: UInt64, data: Data)
  case resize(position: UInt64, cols: UInt16, rows: UInt16)
}

/// Events applied to a shadow terminal view in source order.
public enum TerminalObservation: Equatable, Sendable {
  case reset(
    connection: UUID, epoch: UInt64, frontier: UInt64, cols: UInt16, rows: UInt16, bytes: Data)
  case bytes(connection: UUID, epoch: UInt64, start: UInt64, end: UInt64, data: Data)
  case resize(connection: UUID, epoch: UInt64, position: UInt64, cols: UInt16, rows: UInt16)
}

public typealias TerminalObserver = @Sendable (TerminalObservation) async throws -> Void
