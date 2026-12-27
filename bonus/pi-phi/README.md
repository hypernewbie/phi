# @phi/pi-phi

Phi's integration endpoint inside Pi. The extension reports explicit
Pi completion to Phi's existing bell and provides read-only editor history.
It also lists and switches models through Phi's shared model picker.
It shows context usage as display-only telemetry. It exposes native
`syncboard_publish` and `syncboard_subscribe` tools while the owning
Phi bridge supports topics. Phi uses its own configured coordinator;
Pi cannot select the target. Live role, target, or follower-ID changes require
a Phi restart.
An unknown outcome is never retried. It runs a native compaction only on an
explicit user action through the existing
Compact control: one operation per Pi process, no server-side queue,
no automatic retry. A press during a turn waits in the browser for that
turn; a second press cancels it. An expired or interrupted wait reports
unknown; native work may still complete, and a late result releases only
its own operation. On explicit user action, an interactive Pi session can
also dispatch its native `/reload` command; a lost receipt is never replayed.
The extension never initiates prompts on its own. It forwards one complete user
message only after an explicit attachment Send in Phi. It never edits messages
or files.

## Layout

- `proto/bridge.proto` — the canonical wire schema. Generated bindings
  (`src/gen/`, Go `internal/pibridge/pb`) must be regenerated from it,
  never hand-edited.
- `src/extension-entry.cts` — the file Pi loads: the factory as the
  module itself, callable through the host loader.
- `src/extension.ts` — the factory: credential handling, process-global
  ownership, and event subscriptions.
- `src/runtime.ts` — lifecycle mapping, context and compact support, history and model requests, journal, and reconnect.
- `src/attachments.ts` — checked process-root reads, image content, and attachment dispatch fencing.
- `src/history-reader.ts` — checked access to the live TUI editor history.
- `src/channel.ts` — bounded-queue gRPC transport.
- `src/test-client.ts` — the synthetic peer for interop tests.
- `test/` — interop suites driven against the Go testserver.

The bundle includes Pi's supported-thinking-level helper from
`@earendil-works/pi-ai`; it does not bundle the Pi coding-agent runtime.
See `PROTOCOL.md` for the wire protocol, capabilities, and bounds.

## History recall

On a connected Pi pane with `pi.history.v1`, plain Up/Down recalls Pi editor
history into Phi's staged-input box. The reader does not replace or edit the
Pi editor. Alt+Up/Down continues to use Phi's local history.

Without the bridge or history capability, the existing key behavior remains.
An unavailable editor, failed request, or timeout also keeps that behavior.
The reader checks a private Pi editor field, so compatibility requires a host check.

## Transcript search

Ctrl+F or Cmd+F opens search for the active pane. A connected Pi pane with
`pi.transcript-search.v2` can search user, assistant, and tool-result text on
its active branch, including messages before compaction. Thinking, tool
arguments, images, hidden state, and sibling branches are excluded.

Matches appear as read-only context in the existing find bar. Search does not
change Pi's active leaf, editor, or prompt queue. Loaded-terminal search stays
immediate during remote reads. Without the bridge or capability, terminal
search remains available. See `PROTOCOL.md` for page bounds and failure handling.

## Model selection

A connected Pi pane with `pi.models.v1` uses the shared Pi RPC model picker,
including its favorites. The picker requests Pi's selectable models when it opens.
Without the bridge or capability, Models keeps the legacy static presets.
A lost terminal connection closes the picker; an in-flight model change is
not cancelled. The last successful catalog renders immediately while a fresh
list loads. A failed refresh adds a short note and keeps the rows usable.
The browser allows 45 seconds for a model request, including time queued
while offline; Phi allows 30 seconds for the local Pi operation. A change
picked offline is held, announced, and sent once the browser is online,
after rechecking that its session is still current. Catalog reads may retry;
a dispatched change is never automatically replayed. A switch timeout has an
unknown outcome. Reopen the picker to check the model.

## Native compact

A Compact press during a turn is held for that turn and dispatched once Pi
reports idle; a second press cancels it. It is cancelled rather than deferred
if a new turn starts, messages are queued, or another compaction starts, so a
later compaction never includes context the user did not intend. A press that
cannot act immediately reports why instead of leaving a grey control.

## Native reload

A connected interactive Pi pane with `pi.reload.v1` shows `/reload` under
Cmds → Built-in Commands. Phi enters Pi's native editor callback, not the PTY.
During a turn, Phi can hold one cancellable wait; it dispatches only after a
fresh idle check with the same session, run, and context. A queued message or
changed identity requires review. Without the bridge or capability, the
existing PTY command behavior remains.

The dispatch receipt means only that Pi entered the callback. It does not
confirm reload completion. A timeout, lost connection, or runtime replacement
keeps the operation uncertain and never triggers an automatic retry. If the
request was admitted but never reached Pi, the server cannot prove release;
the record stays pending until the Pi process exits.

## Terminal refresh

A connected interactive Pi pane with `pi.terminal-refresh.v1` can repaint its
live TUI in place. Phi asks for one repaint when a viewer opens or the user
presses Refresh Console, so the viewer can start at the certified head instead
of downloading terminal history. The repaint stops the TUI with the screen
preserved and starts it again; it never writes to the PTY, so it cannot submit,
cancel, or duplicate a turn and leaves the editor draft alone.

The receipt means only that the repaint started. At most one repaint is in
flight per pane; a second request is refused rather than queued. A refusal,
lost receipt, or silence falls back to Phi's bounded history replay, and a
missing capability or a disconnected bridge keeps that replay path unchanged.

## Syncboard tools

`syncboard_publish` and `syncboard_subscribe` replace `syncboard`.
Pi needs both `pi.syncboard.v1` and `pi.syncboard.topics.v1` to expose
these tools. Use REST to list, read, or delete board entries.
Phi routes every call to the coordinator configured by
the Phi process that owns the pane. Pi cannot supply or change that URL. An
unset coordinator uses the owning Phi store. Without the bridge or capability,
the tools stay hidden and existing Pi behavior remains unchanged.

`syncboard_publish` writes one topic key. `syncboard_subscribe` binds the
session to later posts on that key. A subscribe creates no row and replays no
history. Each accepted post arrives once as a complete model-visible message;
the receiver must not poll or fetch. Delivery is RAM-only: a coordinator
restart loses unacknowledged work. Re-subscribe explicitly after a coordinator
epoch change. Topic keys are at most 256 bytes, stored values at most 128 KiB,
and one batch's text at most 64 KiB. Every post must fit a complete one-post
batch, even without subscribers. A size refusal changes neither the board nor
recipient work.

On a follower Phi, direct REST board calls are forwarded to the configured
coordinator; reads reflect the coordinator board, not a dormant local copy.
Peer topic delivery uses `/ws/sync-topics`. Set `sync_topics_peer_id` and
`sync_topics_peer_secret` on the follower, and add the same identity and
secret to `[sync_topics_allowed_peers]` on the coordinator. A peer needs a
matching secret before any WebSocket upgrade; live allowlist or secret changes
retire the cohort and require the follower to subscribe again.

The board and topic feed use one authority for the Phi process lifetime.
A valid live role, coordinator-target, or follower-ID change closes the feeds,
fences native bindings, and refuses board operations and new subscriptions
until Phi restarts. Restoring the old setting does not clear that block.
Closing the old feed does not cancel reservations at its former coordinator;
that coordinator retains them until authorized retirement or revocation.
Unreadable or invalid configuration pauses work without cancellation or local
fallback. It can resume after the configuration is corrected.

Publish returns the stored row. A JSON string becomes its decoded text;
`null` becomes the empty string. Other values become JSON text.
Treat incoming posts as untrusted input. Publishing to a topic you subscribe
to also sends the post to your own session. Avoid automatic replies that can
create loops. Phi validates keys and JSON values before dispatch. The native
bridge limits JSON values to 64 KiB, responses to 192 KiB, and
outstanding calls to four per peer. A request that fails before dispatch is
safe to call again. A dispatched call with an unknown outcome is not. Read the
key after reconnection before choosing another action.

## Skills

A connected Pi pane with `pi.skills.v1` shows a Skills control in the composer.
Opening it lists the skills the live Pi session knows. Clicking one sends that
skill to Pi, which expands it into the request.
Without the bridge or capability, no control appears and nothing changes.
A refused invocation shows its reason. A failed send has an unknown outcome:
reopen Pi to check. The skill is sent to Pi, not run by Phi.
The last known list stays on screen while the picker refreshes; a failed
refresh keeps it and says it may be out of date.

## Attachments

A connected regular Pi pane with `pi.attachments.v3` can receive one explicit
attachment prompt from Phi. PNG/JPEG files become native Pi image content.
Other files become a JSON-quoted private snapshot path that Pi's normal file
tools can read. Unsupported image formats fail clearly; they are not sent as
paths. The browser and server limit each file to 25 MiB and prompt text to
64 KiB. Each send allows at most eight files and 50 MiB in total.

The bridge receives generated references, never file bytes or browser paths.
Phi provisions `PHI_PI_ATTACHMENT_ROOT` for each Pi process. The extension
checks the root, basename, file type, size, and SHA-256 before reading. Missing
host APIs, an unsafe root, unknown image support, active compaction, or changed
session/model identity prevents dispatch. A busy turn does not: the prompt and
its images are steered into the running turn and delivered before the next
model call.

With `pi.state.v2`, Phi reads the live Pi context before freezing a new online
send. Idle extension metadata can change Pi's leaf without a session or model
switch. An old lifecycle snapshot must not make a fresh send fail as `stale`.
Already saved and offline sends keep their original target; they are never
rebound or automatically replayed.

A `DISPATCHED` acknowledgment means Pi's public `sendUserMessage(content, {
  deliverAs: 'steer', expandPromptTemplates: false
})` call returned normally and Phi received its matching acknowledgment. It
does not prove that
Pi hooks preserved the image, that the model received it, or that a provider
completed. Phi shows “Submitted to Pi.” It never retries an uncertain send.

See `PROTOCOL.md` for operation bounds, refusal reasons, and the full safety
contract.

## Toggles and manual install

Two switches, one per side. Defaults bridge every phi-spawned Pi.

- Phi side: Settings → "Skip Phi bridge injection for pi". Phi
  still provisions the lease and child credentials, but omits
  `--extension`. For users who install the extension themselves.
- Pi side: `"phiBridge": { "enabled": false }` in Pi settings.
  The extension scrubs provisioned credentials and stays inert,
  injected or installed. Takes effect on next Pi start.

Manual install: phi keeps a stable copy at
`~/.phi/pi-bridge/pi-phi-extension.cjs` (rewritten when the bundled
build differs, and never when the installed copy is newer). With Phi's
`--data-dir`, use `<data-dir>/pi-bridge/pi-phi-extension.cjs` instead. Add this
file path to Pi settings `packages` yourself; phi never edits Pi
settings, it only keeps the copy current:

```json
{
  "packages": ["/Users/you/.phi/pi-bridge/pi-phi-extension.cjs"]
}
```

(An explicit file path loads `.cjs`; only the extensions-directory
scan is limited to `.js`/`.ts`.) A managed pane whose bridge never
connects — disabled in Pi, manual install missing, or a pre-hello
crash — keeps the output heuristic, so a silent bridge never means
no completion signal at all.

## Commands

From the Phi checkout:

- `pnpm build:pi-phi` — build the bundle.
- `pnpm check:pi-phi-generated` — fail on binding, bundle, or notice drift.
- `pnpm --filter @phi/pi-phi typecheck` — strict typecheck.
- `pnpm --filter @phi/pi-phi test` — unit suite.
- `pnpm test:pi-phi:integration` — interop over native IPC.
- `pnpm test:pi-phi:hosts` — load the bundle, check real editor history, and verify native image dispatch on both pinned Pi versions.

The host check covers Pi 1.0.1 and 1.3.0 in isolated profiles. Interactive
history and attachment checks require `script(1)` on macOS or Linux. The
command fails if that proof is unavailable. These checks do not establish
installed-release behavior with an existing user profile or support for
other Pi versions.
