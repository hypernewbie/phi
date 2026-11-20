# Experimental SwiftTerm client for Phi

`PhiSwiftTermSpike` opens one existing Phi pane in a native macOS window.
The Phi server owns the shell and PTY. This client does not start a local shell.

SwiftTerm 1.99.1 supplies the AppKit view and keyboard input.
The shared `PhiKit` / `PhiTerminal` core supplies transport, recovery, and the input journal.
Ghostty VT remains the sole terminal-query authority. Both engines process output in this experiment.
This does not establish standalone SwiftTerm protocol compatibility or production readiness.

## Requirements

- macOS 14 or newer, with a graphical session.
- Xcode with Swift 6.2 or newer. Local verification used Xcode 27.1 and Swift 6.4 on Apple Silicon.
- Network access for the pinned Swift packages on the first build.
- An existing Phi pane on a server without an access password.

The connect window takes the server address and, when the server has one, the access password.
The password is used once to derive a verifier and is never stored or written to the Keychain.
Use a separate test server. Do not disable the password on a shared server.
Use HTTPS or a trusted private network. Plain HTTP does not encrypt terminal traffic.

## Build

From the repository root:

```sh
cd desktop/apple
swift build -c release --product PhiSwiftTermSpike --disable-automatic-resolution
```

The repository includes the pinned Ghostty VT xcframework. A normal build needs no Zig installation or Xcode project generation.
The xcframework contains macOS, iOS, and iOS-simulator slices. This preview does not include an iOS app.

## Open a pane

Build the executable once, then choose where it opens.

### Choose the server in the window

```sh
STATE="$HOME/Library/Application Support/PhiSwiftTermPreview/test-server"
BIN="$(swift build -c release --show-bin-path --disable-automatic-resolution)"
umask 077
mkdir -p "$STATE"
"$BIN/PhiSwiftTermSpike" --state-dir "$STATE"
```

The window asks for the server address and an optional access password, then lists the panes from `GET /api/terminals`.
Double-click a pane, or select it and press Attach, to open it in its own terminal window.
The catalog window stays open, so several panes can be attached one at a time.
Closing a pane window disconnects only that client.

### Open one named pane directly

1. Get an existing pane ID from your Phi server's `GET /api/terminals` response.
2. Replace the server origin and pane ID in this example.
3. Run the commands from `desktop/apple`.

```sh
SERVER='http://your-phi-server:7070'
PANE='replace-with-pane-id'
STATE="$HOME/Library/Application Support/PhiSwiftTermPreview/test-server"
BIN="$(swift build -c release --show-bin-path --disable-automatic-resolution)"
umask 077
mkdir -p "$STATE"
"$BIN/PhiSwiftTermSpike" \
  --server "$SERVER" \
  --pane "$PANE" \
  --state-dir "$STATE"
```

A named pane has no password prompt; use the window to reach a password-protected server.
`--no-keychain` is still accepted for earlier instructions and changes nothing: the Keychain is never used.

The server value must be an HTTP(S) origin without credentials, a query, or a path prefix.
The state directory must already exist, belong to your user, and have an absolute path.
Use a separate state directory for each server. Use only one client per pane/state directory.
Keep the directory between launches so the client can recover input that never reached the server.
Do not share it with an older binary: older journal writers do not honor the exclusive lease.

The status line reports connection state, queued input, and unconfirmed input.
Only definitely unsent input is eligible for automatic retry. Unconfirmed input is not silently resent.
Window resizing offers the new dimensions to the server. It can resize the pane for other attached clients.
Closing the window disconnects this client; it does not request pane deletion.

**CAUTION:** The state directory contains raw input, including terminal passwords.
Payload files are private but not encrypted. Do not commit or share this directory.

## Tests

From `desktop/apple`:

```sh
swift test --disable-automatic-resolution
```

The package suite needs Go with CGO for the independent adapter oracle.
Some live, capture, and password checks skip without their explicit fixture settings.
A passing default suite does not mean that those checks ran.

The eight `LiveTerminalSpikeTests` require a fresh isolated server and an owned workspace.
The fixture accepts loopback port 17071 or 17070 and checks the listener PID before requests.
Do not point these tests at an existing server or user pane.

```sh
PHI_SPIKE_LIVE=1 \
PHI_TEST_ORIGIN=http://127.0.0.1:17071 \
PHI_TEST_WORKSPACE=/absolute/path/to/isolated-workspace \
PHI_TEST_SERVER_PID=replace-with-owned-server-pid \
swift test --disable-automatic-resolution --filter LiveTerminalSpikeTests
```

The fixture creates and deletes its own panes. The native capture test needs an AppKit display.
The full physical-keyboard, IME, accessibility, and window-close matrix remains incomplete.
iOS integration, sustained-output performance, and extreme-geometry budgets remain unverified.
GPU-in-flight shutdown retry behavior has a simulated regression, not a hardware-backed acceptance result.
A stalled view remains retained after the five-second shutdown deadline until process exit.

## Debug snapshots

A Debug build accepts `SIGINFO` and writes a PNG and JSON under its explicit state directory.
Snapshots contain visible terminal text and must remain private. They are not atomic pixel/frontier receipts.
The request temporarily permits rendering for a hidden view; it also works while the console is locked.
Release builds omit this feature and its signal handler.

### Window self-capture

A Debug build can also write a PNG of the windows it drew itself, without screen-recording permission and without clicking.
This is how the connect window and the pane catalog were inspected.

```sh
PHI_SPIKE_UI_DUMP=/abs/path/catalog.png \
PHI_SPIKE_UI_CONNECT=http://127.0.0.1:7070 \
PHI_SPIKE_UI_ATTACH=1 \
"$BIN/PhiSwiftTermSpike" --state-dir "$STATE"
```

| Variable | Effect |
| --- | --- |
| `PHI_SPIKE_UI_DUMP` | Absolute `.png` path. Required; without it nothing is captured |
| `PHI_SPIKE_UI_CONNECT` | Optional http(s) origin loaded into the catalog before the capture |
| `PHI_SPIKE_UI_ATTACH` | `N` attaches the first N listed panes and lets them connect before the capture |
| `PHI_SPIKE_UI_SIZE` | Optional terminal-window content size, `WxH` (minimum 600x400), for compact-size captures |

The app writes the catalog PNG plus one PNG per terminal window, a JSON sidecar with window size, pane count, status, and file names, then exits.
A terminal window is captured as a whole: the window's layers first, then the terminal view's own layer drawn into it, because SwiftTerm hosts its pixels in a layer that an ancestor render does not include.
The capture needs a display pass to have run; without one the layer tree carries no pixels and the PNG comes out empty.
The PNGs show visible terminal text and must remain private.
Nothing is uploaded or written anywhere else, and Release builds contain none of this code.

## Appearance

The client wears Phi's own design tokens, taken from `web/style.css` and mirrored in
`Sources/PhiSwiftTermSpike/PhiTheme.swift`: the same near-black surfaces, the purple accent for
primary actions, muted grey secondary text, and a monospace voice for pane ids and the status line.
A capture session does not overwrite the remembered server address.

The terminal window follows the desktop shell grid: a 48-point header (`Φ phi`, the active pane, and
**Copy / Close / Catalog**), a 72-point server rail with one 40-point chip per saved server, a
260-point `SESSIONS` sidebar with the compact coder-filter band, `.session-item` rows and a
**New Session** button, then the tab strip, terminal, composer, and status footer. Sidebar rows
carry an attached/recovering/offline dot and the footer names the server. The coder band filters
the open-session list; click the active coder again to show every coder.

Saved servers persist across launches, and each chip wears the desktop's stable Greek glyph derived
from the canonical hostname (Φ/φ stay out of the pool). The rail's **＋** opens the desktop-style
**Add Phi server** picker; clicking a chip raises that server's newest window or opens its pane
list. Attaching a pane saves its server, and panes from another server open their own window
instead of joining a foreign server's tabs.

The sidebar lists the server's resumable sessions for the selected coder (`/api/sessions`): the
coder band picks the coder, **↻** refetches, and clicking a session resumes it by spawning a pane
with its session id. The footer carries the server's version. Header **MD** and **Diff** toggle a
right panel beside the terminal: the markdown viewer lists the server's markdown dirs
(`/api/markdown/files`) and renders the file in a dark web view (headings, lists, fences, quotes,
emphasis, links, images through the asset endpoint); the diff viewer spawns the server's diff pane
and renders its raw replay with the web panel's line colors. `PHI_SPIKE_UI_SIZE=WxH` captures the
same grid at a compact window size, `PHI_SPIKE_UI_PICKER=1` adds the picker window to a capture,
`PHI_SPIKE_UI_PANEL=md|diff` opens a panel, and `PHI_SPIKE_UI_CODER=<id>` selects the coder whose
sessions the sidebar loads.

## Prompt composer

Typing goes into a text field above the footer, not into the PTY. Only a submitted prompt crosses the
link, so a distant pane costs one round trip per command instead of one per keystroke. This follows
the web composer (`sendStagedInput` in `web/terminal.js`):

| Input | Result |
| --- | --- |
| `Return` or **Send** | Sends the draft with a carriage return; the draft is cleared only when the send is accepted |
| `Escape` | Leaves the field and focuses the terminal, for tools that need raw keys |
| Empty or whitespace draft | Nothing is sent |

A prompt longer than 16 characters, or one with a line break, travels inside bracketed paste
`ESC[200~ … ESC[201~`. Any `ESC` inside a draft becomes `U+241B` whatever its length, so a pasted
control sequence cannot reach the pane as a command. That also keeps a TUI from autocompleting or
slowly painting the prompt. `PhiPrompt.bytes(for:)` owns this rule and is unit tested;
`PhiComposerView` is the field and button.

An unsent draft is kept per pane and restored when the window reopens, so a long prompt outlives an
accidental close. The window also has a minimum width that keeps the field and the Send button from
overlapping.

A capture may miss text that was set after the window opened, such as the footer status line: AppKit
draws a layer-backed window only when it displays. The JSON sidecar records that text next to each
terminal PNG, so the status is checked there.

## Sources and notices

| Path | Purpose |
|---|---|
| `Sources/PhiSwiftTermSpike` | Native window, SwiftTerm adapter, and notices |
| `Sources/PhiKit` | Shared pane session and input ordering |
| `Sources/PhiTerminal` | Ghostty adapter, wire recovery, auth, and journal |
| `Sources/PhiWire` | Committed Swift protobuf output |
| `Sources/PhiProbe` | Existing headless evidence tool, not the preview UI |
| `Tests`, `TestSupport/oracle` | Package regressions and Go adapter oracle |
| `Scripts/build-ghostty-vt.sh` | Optional reproduction of the pinned xcframework |
| `Scripts/generate-protobuf.sh` | Optional protobuf maintenance command |

The two additive `internal/termemu` snapshot changes expose invisible, overline, and underline-color metadata for oracle parity.
They do not change the server's HTTP APIs or WebSocket protocol.

SwiftTerm and Ghostty MIT notices are in
[`Sources/PhiSwiftTermSpike/THIRD_PARTY_NOTICES.txt`](Sources/PhiSwiftTermSpike/THIRD_PARTY_NOTICES.txt).
The preview copies that notice into its SwiftPM resource bundle.
Keep that bundle beside the executable when you move the build products.
