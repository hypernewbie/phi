# Phi Changelog

All notable changes to phi are documented here. Newest versions first.

## Unreleased

## v0.42.2 — 2026-12-27

### Added
- **Provider and thinking icons in the desktop bottom pickers** (`ed6647f2`). Desktop model and thinking triggers now render the compact picker's provider icon or thinking glyph before the value (`<icon>: <value>`) instead of text labels, sharing the mobile mark rendering while preserving provider-specific marks for bridged Pi/Psi and Pi RPC, the fast-mode badge, and action/menu fallbacks. Mobile remains icon-only.

### Changed
- **Terminal mode switch uses an arrow icon** (`5e335927`). Replaced the text glyph with a single inline SVG arrow that points down when collapsed and flips up when expanded; the button's labels and `aria-expanded` state update together with the arrow.

### Fixed
- **Agy sessions follow native names without pinning previews as renames** (`828bb08d`). Default names resolve from agy's plain-text metadata (native title, then preview, then a short first prompt from the same conversation's history). Only explicit renames are pinned; generated names stay out of the rename field so later native titles can replace them. Restoring an exact agy conversation uses the resolved name only for untitled or generated tab labels, and a failed resume keeps the original label.

## v0.42.1 — 2026-12-25

### Added
- **OpenAI Fast mode toggle, header badge, and downgrade warning over the Psi bridge (`psi.fast-mode.v1`)** (`573e36db`). Added the optional `psi.fast-mode.v1` bridge capability (`SetFastModeRequest`/`SetFastModeAck`, `StateSnapshot.service_tier` + `service_tier_applies`, `FastModeDowngraded`, and `POST /api/pi-bridge/fast-mode`). On Psi panes that negotiate the capability, the Model picker sticky header exposes a live Fast mode switch that takes effect on the next provider request (including mid-run) without a session mutation; the Model trigger button (desktop and compact mobile), Model picker header, and `phic` bridge footer display a `fast` badge when enabled on an applicable GPT model, keep the toggle on with a "Saved · GPT models only" hint without a `fast` badge on non-GPT models, and surface standard-tier provider downgrades once per turn as a transient status toast. Real Pi panes without `psi.fast-mode.v1` stay completely unchanged.

## v0.42.0 — 2026-12-25

### Added
- **Agy 1.6 model catalog, locked read-only model list, and updated CLI discovery/sessions** (`5fded7c6`). Updated the Antigravity (`agy`) catalog to the 23 current models reported by `agy models` (Gemini Neon, Carbon, Helium, and Hydrogen, Orchestrator Neon/Carbon, and Claude Opus/Sonnet 5.5) and dropped retired slugs. Agy models are now fixed to the verified catalog — stored or imported JSON/TOML entries are ignored, `/api/config/models` rejects mutations for `agy`, and the Agy Models dropup renders read-only in canonical order with bounded scrolling and a sticky header on desktop and mobile. `ResolveCommand("agy")` now checks the current official install locations (`~/.local/bin/agy` and `%LOCALAPPDATA%\agy\bin\agy.exe`) ahead of the legacy path, and Agy session listing reads `cache/conversation_metadata.json` to filter out internal subagent/swarm `.db` files, decode `WorkspaceURIs`, and show real titles/previews while preserving custom renames.
- **Per-tab Agy Auto-Enter toggle and settings** (`da8c9245`, `4f388372`). Agy tabs (including custom Agy backends) gain a per-tab Auto-Enter toggle beside Send (and in the collapsed direct-input bar) with configurable interval (`agy_auto_enter`, `agy_auto_enter_seconds`) in Settings. Also fixed Electron's persistent embedded partition serving cached `phi-app://app/*` assets across updates, Go config cache cloning for `*bool`, and cross-window Settings sync under v2 auth.
- **Start and reopen Pi sessions as Psi from web tabs and `phic`** (`87534cca`, `da253c7d`). Right-clicking an open Pi tab in the web client now offers **Open with Psi/Pi**, and `phic` supports `--psi` for new and resumed Pi sessions plus an interactive Pi/Psi toggle in the startup picker and console sessions sidebar.
- **Two-line bottom-right status log** (`2dbefa4e`). Replaced floating popup toast cards with a compact two-line bottom-right status log.
- **Wider macOS Dock safe-area trim on desktop** (`2b099f33`). Widened the macOS desktop bottom trim from 24px to 36px so the composer and rail add button sit clear of an auto-hiding Dock.

### Fixed
- **macOS hostname stays on `LocalHostName` instead of DHCP PTR junk** (`f5f5e844`). On macOS when static `HostName` is unset, `ReportedHostname` now prefers SystemConfiguration `LocalHostName` over transient DHCP reverse-DNS PTR records (such as `unknown<mac>.attlocal.net`) while still honoring an explicit `scutil --set HostName` or `hostname_override`. Desktop config sync also strips trailing `.local` so `profiles.json` stays write-churn-free across polls.
- **Desktop server identity kept in `profiles.json` with no `.custom` sidecar** (`73857ada`). Stored `customName` and observed `hostname` directly on profile rows, migrating and removing the legacy `.custom` sidecar and seeding identity on macOS window-session rebuilds as well as cold start.
- **Desktop focus/wake redials dead tabs without showing a manual reconnect banner** (`2f19f8d8`). Wakes the active view across tray/dock/hotkey foreground, show/restore, focus, resume, and screen-unlock events, and no longer counts automatic slow-retry probes toward the manual "Reconnect all" banner.
- **PTY redraw nudges diff-rendering TUIs to repaint** (`b418b9d4`). Equal-size resize redraw requests now nudge the PTY grid by one row and restore on reply so diff-rendering TUIs (`psi`, Ink, ratatui) emit a full frame after attach, reconnect, or reload.
- **Plain `Up` preserves live drafts in Pi/Psi history recall** (`d779f124`). Plain `Up`/`Down` on non-empty input moves the caret natively; `Shift+Up` forces history recall while keeping the live draft at the newest end of the cycle.
- **Uncapped CLI transcript line reading** (`53b8df1d`). Replaced `bufio.Scanner`'s 64 KB limit with uncapped `readLines` in Claude title extraction and Agy history sync so large tool-result lines no longer abort metadata parsing.
- **Durable Pi bridge extension path** (`8b8e6da6`). Moved the injected `pi-phi-extension.cjs` out of `$TMPDIR` into a content-addressed file under `<PhiDataDir>/pi-bridge/` so OS temp cleaners cannot break later Pi launches.
- **`phic` pane titles and rail click targets** (`92c4266b`). Ignored OSC path titles when a pane already has a title or the OSC string is a path/prompt, matched web fallback title precedence, and unified the server rail renderer and hit-test geometry.

## v0.41.4 — 2026-11-30

### Added
- **Staged slash-command autocomplete for Pi, Psi, and RPC chat** (`dfcbc538`). The composer now suggests slash commands the way the native menus do: Psi built-ins and embedded commands appear, native argument hints are restored, and menu selection stays separate from submission so highlighting a row never sends it. The composer rises above the terminal while suggestions are visible so rows can be clicked, and suggestion rows survive unrelated catalog updates and RPC chat refreshes.

### Fixed
- **A web reconnect no longer needs a fresh page** (`3b80c830`, `750240af`). Only the automatic retry path refreshed an expiring bearer before dialing; every manual Retry, Reconnect all, and Reload terminal dialed the same stale token, was refused again, and left the red banner and its retry button failing forever — while a page reload, which bootstraps a new credential, worked. Every dial now passes the same credential gate, automatic and manual alike, and a restart waits for it too. Recovery also no longer ends when the ten rapid attempts are spent: one slow probe keeps trying while the page is visible, so a long outage heals without a click. A pane the server no longer has becomes "Session expired" with Restart instead of an endless redial loop, a socket opened by any path clears the dead marker and the banner, and hiding the banner clears its stale count. A restart owns its tab until the replacement pane exists: duplicate Restart clicks during the credential wait issue one spawn, an older reconnect wait cannot dial the old pane after the POST starts, the pane probe never expires a restarting tab, and an expired marker no longer blocks its own rebirth.
- **Pi and Psi panes reopen from their exact session files** (`11e0dd2e`). After a server restart, Pi and Psi panes resume the exact sessions they left — including on the bounded lookup path — instead of landing on an approximate match. A valid resume hint wins, and a legacy path still overrides it.

## v0.41.3 — 2026-11-29

### Added
- **Congressional toast discipline: no new toast without a ballot and a vote.** Every transient popup now anchors bottom-left, notification-style — top-right is forbidden, so popups never cover the tab/session controls. Structurally: `web-src/toast-registry.ts` is the ballot (every key needs a >=24-char justification), and `test-js/toastDiscipline.test.js` freezes the 162 `showToast` call sites (adding one requires registering a key and bumping the count — that bump is the vote). Term limit: the same key (or same unkeyed title+message) twice within 2s is dropped in production and throws in tests — a global vitest setup arms strict mode for every test file, with an afterEach backstop, so the offending test fails no matter which suite it lives in.
- **Quota snapshot v1: a generic format any aggregator can emit** (`docs/quota-format.md`). The overlay no longer needs per-provider client code: backends declare labels, amounts, direction (`remaining_percent` vs `used_percent` vs `used`+`total`), and reset times, and Phi pretty-prints them. A runnable stdlib-only template lives at `examples/quota-aggregator.example.py` with JSON Schema at `docs/quota-schema.json`. Pre-v1 provider-dict snapshots keep rendering through a deprecated shim.

### Fixed
- **A switched-back server keeps the workspace you left it on** (`e75ab67e`). The selection restore worked, but the revalidation that follows a switch rewrote it from the last project saved in the picker, so a backend came back under an older project and its worktree tabs came back under that project too. A live selection now outranks the saved preference; the preference still seeds startup and stands in when the remembered project is no longer configured.
- **A backend switch keeps each backend's workspace, and the phone keeps its own error surface.** The embedded shell captured only the active cwd and then restored the workspace from whatever the previous server had selected, so a worktree tab could return under another project and a fresh server could inherit the old one until its config landed. Selection is now captured and restored per backend, before that backend's cached config refines it, and an empty backend starts empty. Both shells run the same vectors from `testdata/backend-switch-contract.json`: the Android shell never lets a late load result from the server switched away from clear or replace the active server's error view, and it no longer destroys a retained WebView while another profile still uses that origin. The phone destroys retained views only when the activity really finishes. The round trip is pinned for every tab, not only the active one: tab order, the active pane, each pane's draft, and each pane's cached preview return with the server, and a server that reuses another server's pane IDs inherits none of them.
- **Kanban credential and proxy safety.** Concurrent vault initialization no longer overwrites the machine key; changing credentials discards an in-flight old login; session responses no longer reveal a token prefix. Upstream rate-limit cooldowns survive credential saves, delayed board responses remain readable, and oversized requests are rejected rather than truncated. The proxy no longer follows redirects to unconfigured targets and validates local DNS results when connecting.
- **A terminal that outruns its history window keeps its history** (`961dda68`). A pane that produces faster than the retained window holds evicts the prefix a viewer asked for. The server refused that prefix and named the floor it could still serve, but the floor moved again while the viewer's request was in flight, so the viewer was always one round trip behind: it gave up on the history, showed live output only, and only a terminal resize — which reconnects the socket — brought the scrollback back. The certified floor is now a promise: the server keeps those bytes servable while the viewer comes back for them, so the refused read is followed by a served one. The promise is bounded (one window of waiting bytes, ten seconds) and a pane that nobody claims releases it.
- **Reduced stalls in the enlarged pretty diff on generated files** (`b759ccf8`, `4c5eec00`). A single very long line could stall opening, scrolling, and resizing the viewer. The viewer shows up to 4,000 characters per long line, skips word highlighting on previews, and preserves merge-diff line types and numbers. **Copy full patch** copies the original patch.
- **The Kanban board asks the server for its session, and the board survives a backend switch** (`4e9ae88a`, `9459bd6b`, `816a6923`). The board used to log in to Vikunja from the browser: one login per view, four logins for one board open when the token was stale, and three clicks enough to reach the instance's ten-logins-per-minute limit — which the user saw as `Saved login failed: {"message":"Too Many Requests"}`. The session now belongs to the server. One login per backend serves every client of that backend (the desktop, the web app, the tablet), the browser never holds a credential, a 401 asks for a new sign-in instead of logging in again, and a rate limit is a sentence with the wait rather than a raw JSON envelope. The board also keeps its place across a backend switch: the switch used to detach the tab like every other tab and the detach deleted the board's open flag, so the board was gone — and stayed gone after a reload.
- **The Kanban password is sealed with a machine key** (`816a6923`). The vault key shipped inside the binary, so anyone holding the binary could decrypt every saved password. The key now lives in a `0600` file next to the config, and a vault written under the old key still opens: it is re-encrypted with the machine key the first time it is read. The password also no longer leaves the server.
- **`/api/proxy` only reaches the operator's own peers** (`4e9ae88a`). The proxy accepted any URL, so a phi with access protection off was an open proxy into the network behind it. It now serves the configured Kanban instance and the configured sync coordinator, and it never copies an upstream cookie into phi's origin.
- **The desktop bottom row clears an auto-hiding Dock on macOS** (`f9c747e8`). With the Dock set to auto-hide, the composer and the rail's add button sat against the window's bottom edge, so pointer travel toward them grazed the Dock's trigger strip and the Dock slid over the row mid-click. The macOS desktop now injects a fixed 24px blank trim under the app column (padding, never a resize: the page keeps its viewport and the terminal grid keeps its rows). The trim spans the body views — embedded shell and legacy servers, single- and multi-tab — and the rail, re-arms after every navigation and reload, and is static layout that low power mode cannot affect. The stylesheet is author-origin (the page's `* { padding: 0 }` reset would beat a user-origin sheet) and scoped to the desktop-hosted page marker, so the shipped web bundle never contains it and a browser never matches it; other desktop platforms get no trim.

## v0.41.2 — 2026-11-18

No user-facing changes since v0.41.1.

## v0.41.1 — 2026-11-18

### Fixed
- **A published phi-cmd reports its release** (`cbc1f0e7`). The command client had no version flag, and the release build set a variable the linker could not reach, so every published copy answered `dev`. `phi-cmd --version` now prints the release and its commit, like `phi` and `phic` do.

## v0.41.0 — 2026-11-18

### Added
- **phi-cmd: a command client for driving Phi from scripts and agents** (`bb66ee67`, `1cafe492`, `8f3d5365`, `dc98fe8f`, `59dedfeb`, `252e4294`). A new binary ships in this npm package as `phi-cmd`. It lists the configured backends, reports what each is doing, prompts a chat session, types into a live pane, switches models, reads diffs, and runs a command on a backend — with no second UI and no server changes.

  It links no terminal emulation, so it stays a pure Go binary everywhere the server builds, and every answer it renders is bounded.

  `phi-cmd servers` shows every configured backend with its health, reported hostname, live session count, and whether it needs a password. `phi-cmd status` and `phi-cmd tabs` show live sessions, panes, and the coder roster. `phi-cmd send "…"` prompts a session and streams the turn as NDJSON, including the assistant's tool calls. `phi-cmd input` types raw bytes into a pane. `phi-cmd model set` switches a model through the control surface, the Pi bridge, or a backend's own recipe, with the browser executor's exact bounds. `phi-cmd git`, `run`, and `raw` cover the read-only surfaces.

  Every command takes `--json` for one stable document, and the exit codes are a contract: `0` success, `1` error, `2` usage, `3` not found, `4` authentication, `5` timeout. `--max-bytes` and `--tail` bound the output.

  It reads the same saved servers as the desktop client, and a login is shared: phic's remembered access session is replayed, and a password login in either client is remembered by both.

- **phic speaks the Pi bridge control surface** (`013b989f`, `721c8b78`, `f86c9794`). The native terminal client consumes `TerminalBridgeState` and `TerminalSettlement` pushes instead of dropping them as browser hints. The footer leads with the same Pi segment as the web header: model, thinking level, and context fill. `Ctrl-] P` opens a Pi controls panel with `[1] Models`, `[2] Thinking`, `[3] Skills`, plus `c` compact and `r` reload. One bounded load fetches all three lists. Enter applies the selected row and echoes the process-origin stamps that the server requires. Compact and reload send only published snapshot stamps. Both refuse locally while the origin is missing. Replies use the server's safe outcome vocabulary. Stale tickets and generations are dropped.
- **The phic compose box recalls Pi prompt history** (`6f8dfdf1`). Up from an empty staged-input box on a Pi pane walks the pane's Pi prompt history, newest first. Down walks back and restores the saved draft past the newest entry. This matches the web composer's cursor semantics. The fetch is bound to the pane and its bridge generation. Non-Pi panes and unavailable history leave the box as it was. A mid-cycle edit resets the cycle without losing the text.
- **phic gains a sync board panel** (`2b653465`, `2fc56f29`). `Ctrl-] Y` opens a native reader and writer for the server's addressed key/value messages. It uses the same REST surface as the web Syncboard. The list shows key-sorted one-line previews. Enter reads the full message with scrolling. `n` and `e` write through a two-field editor; the key is locked on edits. `d` pressed twice deletes. Every mutation reloads the ticketed list. Stray replies are dropped.

### Fixed
- **The legacy phic relay treats a refresh receipt as a hint** (`37b37613`). A `TerminalRefreshResult` on the relay transport is ignored next to title, bridge state, settlement, and notification, instead of faulting the live loop with a protocol error. The relay never requests a repaint, so the receipt can only be a stray browser-style hint.
- **The phi-cmd roster shows each server's own authentication state** (`59dedfeb`). The backend probes finish in any order, and the authentication column was spliced onto the rows in the wrong order: one server's requirement could appear on another's row. Each row now carries its own answer.
- **A mid-turn repaint no longer fails the browser test** (`59dedfeb`). The streaming screen is read once after a poll succeeds, but the spinner keeps painting, so the read could land mid-parse and report nothing. The read now waits for a moment between spinner writes.

## v0.40.0 — 2026-11-16

### Added
- **Custom backends can declare model-switch recipes** (`8d19fce0`). A file in `~/.phi/backends/` can declare a recipe such as `"model_switch": [{"send": "/model {model}\r"}]`. Phi replaces `{model}` with the selected preset. `delay_ms` adds a pause between steps, and `model_switch_disabled` takes precedence. The server and browser reject malformed recipes. A recipe can contain at most 8 steps, 256 bytes per step, and 5 seconds of total delay.

  Phi does not guess a `/model` command for an unknown backend.

### Changed
- **Compact Pi tabs show provider and thinking icons** (`efc89156`). On a phone or narrow window, the model button shows the active provider's logo in the current theme color. The logo appears immediately. Examples include the DeepSeek whale and the MiniMax mark. High-contrast mode uses system colors. The robot icon appears only for an unknown provider.

  The thinking button shows a brain that grows with the level, and a galaxy at the highest level. Wide layouts keep text labels.

### Fixed
- **The Antigravity (agy) Models button works** (`a5672b51`). The button was disabled with "Model selection not supported for Antigravity" despite the verified model catalog and `/model <slug>` recipe. The button now opens the preset menu. A selected preset sends `/model <slug>` to the pane whose button was clicked.

- **Agy presets match the installed CLI** (`f78a357c`). The verified catalog includes the Gemini 4 Hydrogen family (`gemini-4-hydrogen-high`, `-xhigh`, `-medium`, `-low`) and the orchestrator model. These match the output of `agy models`. Phi rejected Hydrogen slugs on preset save. The slugs now validate and save.

- **The desktop workspace manager opens from the header** (`469d66e8`). The desktop shell now sends the workspace manager action to the active body view. The dialog receives keyboard focus.

- **The mobile keyboard no longer resizes the terminal grid** (`75daacc4`). On visual-only keyboard occlusion, the terminal moves up by the overlap while the shell keeps its previous height. The keyboard path no longer fits the frozen grid.

- **Fast-mode surfaces stay readable without backdrop blur** (`f8c51920`). Panels, menus, and overlays use opaque backgrounds or darker overlays. These reduce bleed-through from terminal text.

## v0.39.0 — 2026-11-15

### Added
- **Workspace manager with live root folders and batch add/remove** (`c3339049`). A new `…` control opens one dialog for every workspace while the header's `-` keeps its one-click remove of the active workspace. **Projects** lists the registered workspaces and removes them in one batch, and each **Rest of `<root>`** section lists the immediate child folders of a configured root read live from disk. Roots are configuration only: `workspace_roots` never expands into `workspaces`, a root child becomes a project only when it is selected, and removing a root keeps its projects. Batch writes send one `{paths:[...]}` request to the existing endpoint (the single `{path}` form is unchanged), every mutation is one locked read-modify-write of the latest on-disk config, and a failed save reports 500 instead of a partial write. Writes apply locally first, roll back on an HTTP error, queue exactly one never-sent change while offline, and never resend a request that may already have reached the server. A local filter narrows both sections without network calls.

### Changed
- **A fresh Psi pane no longer gets a forced session ID** (`cc924ddd`). Phi used to pass `--session-id <uuid>` to every fresh Psi launch, which made Psi look the ID up in its session store and scan every session file in the workspace before it could start. A fresh Psi pane now launches as `psi` plus its configured arguments only, Psi picks its own ID, and the ID Phi saves is the one Psi reports on its built-in bridge, so a restart still resumes the same conversation. Psi's explicit resume is unchanged and still uses `--session <id>`. A pane whose bridge never connects still accepts input, but Phi cannot resume it by ID until Psi reports one.

### Fixed
- **The terminal composer keeps its height when sending** (`386a0a31`). Draft autosizing is replaced by a fixed, manually resizable composer: the chosen height persists, is clamped to the available terminal rows, and scroll anchoring survives each resize. Keyboard-only viewport changes no longer force a panel fit, ordinary observations queue without a forced repaint, and live pane frames are held until delta replay completes on same-epoch reconnects so replay bytes stay ordered before new output.
- **A server can no longer poison another server's sidebar identity** (`48bc8718`). Profile names were inferred from whatever hostname the live server reported, so switching servers could rename the wrong profile, duplicate a name across servers, or lock a user rename out of the discovery path for good. Custom names now persist in their own sidecar, discovery never overwrites one, and the shell clears the previous server's hostname and theme before a cold profile paints so no name or color leaks across servers.
- **Mobile composer rows use one font-relative control height** (`c3339049`). The two bottom rows mixed fixed 24px actions with 44px and 48px touch targets while the preset chips scaled with the UI font, so the rows drifted out of alignment. Both rows now share a 2rem metric (34px at the 17px mobile default), icon-only controls are square at that size, and the collapsed footer keeps its 48px touch floor. The two rows are shorter overall even though each control is larger.

## v0.38.3 — 2026-11-10

### Fixed
- **Vikunja proxy upstream credentials and reauth loop** (`48aa9e21`). The `/api/proxy` endpoint protects against credential collision between Phi's own server access authentication and upstream target services like Vikunja by transmitting upstream tokens in `X-Phi-Upstream-Authorization` and tagging upstream responses with `X-Phi-Upstream: 1`. Upstream 401s no longer trigger spurious Phi session invalidations, login spam, or reconnect overlays.
- **Desktop single instance gating and Windows credential store fsync** (`37ca9645`). Secondary app launches are gated behind primary instance checks so secondary instances quit cleanly and delegate deep links to the primary process without running parallel main loops or spawning extra dock/taskbar icons.
- **Single-tab desktop server switch color retention and theme attribution** (`e858c7b8`). Rapid switching in single-tab low-memory mode now fires `onSwitched` upon settlement so the desktop shell reliably records live server identity and colors. Unconfigured or cold servers no longer fall back to unscoped theme colors in local storage, preventing previous server colors from leaking into new servers or polluting `profiles.json`.
- **Worktree auto-selection on tab switch in low-memory mode** (`524d15e1`, `c8e6806b`). Switching tabs in single-tab low-memory mode properly synchronizes worktree lists and highlights the active tab's worktree when tabs are restored from detached cache, clears highlights when switching to tabs without a worktree, and avoids redundant diff refreshes during active tab refocus.


## v0.38.2 — 2026-11-09

### Added
- **/model support for the Antigravity backend** (`20d638e1`, `8b2d071b`). The agent backend supports model switching across the 13 verified Antigravity model slugs, including first-party Gemini 4 Argon (`gemini-4-argon-high`, `gemini-4-argon-medium`, `gemini-4-argon-low`), Gemini 3.8 Flash (`gemini-3.8-flash-high`, `gemini-3.8-flash-medium`, `gemini-3.8-flash-low`), and third-party Claude Opus 5.5 (`claude-opus-5-5-high`, `claude-opus-5-5-medium`, `claude-opus-5-5-low`), Claude Sonnet 5.5 (`claude-sonnet-5-5-high`, `claude-sonnet-5-5-medium`, `claude-sonnet-5-5-low`), and GPT-OSS 120B (`gpt-oss-120b-medium`).
- **Server names and colors persist across desktop restarts** (`01613103`). The desktop profile store records observed hostnames and colors into `profiles.json` upon discovery, preventing new windows from starting in an unknown state. Custom user renames are preserved and protected from being overwritten by auto-discovered hostnames.

### Fixed
- **Dead tabs reconnect immediately on focus and wake without input toast spam** (`29cf4f03`). Focus and wake events cancel any active backoff delay timers to redial disconnected tabs immediately, matching manual Reconnect behavior. Terminal input during in-flight or pending reconnection suppresses repeated "Tab is disconnected — input not sent" toast notifications while preserving the reconnect overlay.
- **Low-memory mode resets diff and filetree panels on backend switch** (`01bdd680`, `cfe03040`, `4dd1fad1`). In single-tab low-memory desktop mode, switching between backend servers resets diff controllers, filetree managers, and active working directories, preventing diffs or file listings from previous machines from remaining rendered.
- **Desktop backend routing and password persistence across rapid switches** (`b09ee297`, `0c8478af`, `ca8d0f2f`, `d79ac5d2`). The internal routing pointer follows the page rather than premature navigation clicks, title bar attributes the live server accurately, and proven credentials persist before body re-installation.


## v0.38.1 — 2026-11-06

### Changed
- **The server no longer emulates a terminal** (`d58494df`). The daemon kept a screen snapshot for every pane, so it linked a native terminal engine, needed CGO to build, and shipped a virtual terminal inside the server. It now records the raw PTY byte stream with ordered resize markers and serves it through the bounded `/replay` endpoint: the server computes nothing about what those bytes look like, and the client terminal decodes them. The daemon builds as pure Go, the release archives no longer need a C compiler or the zig cross toolchain, and a Windows ARM64 build is new. The retired `/state` and `/recording` endpoints keep answering 426, the server-side journal import is gone rather than restored, and the server stays bounded: the RAM replay window, the replay page cap, the journal expiry, and every client send keep their explicit byte limits.
- **The native console replays through the bounded replay endpoint** (`7341a8b2`). `phic` asked the retired endpoints for a rendered screen, so a pane whose history was served as raw bytes could not be recovered. The relay follows `/replay` pages now: it carries the epoch, the byte position, and the geometry ordinal together in one event cursor, fences every request with the cursor it was certified with, adopts a certified expired floor instead of guessing at the span it can no longer have, and recovers a gap past the attach head from a head the server captured itself. The remembered frontier of a pane keeps its cursor, so the next attach resumes at the exact certified byte and grid. Every recovered page stays inside the server's byte cap, and the client keeps its own bound on what it asks for.
- **`phic -s` opens the console with the sessions panel focused** (`7341a8b2`). The flag selects the same view as the `Ctrl-] s` shortcut, and it does not shadow `--server`.

### Fixed
- **The event cursor keeps its version prefix** (`c9809705`). The server wrote cursors as `1.7.42.3` instead of `v1.7.42.3`, and every client checks the prefix: the web page refused the attach head as a malformed frame and the native console rejected the fences it sent, so a pane opened as a dead tab. The version is `v1` again, the length bound is back to 128 bytes, and a test pins the cursor shape against the web client and the native client so the server cannot drift from them again.
- **The desktop shell falls back to its own app when the backend is too old** (`4ec3f8a7`). The capability probe accepted a server that did not advertise the terminal protocol, so the shell loaded its cached embedded page against a server that refuses the attach, and every terminal stayed dead. A missing or mismatched protocol sends the shell back to the bundled web app, which speaks the protocol its own server does, and a contract test pins the protocol version across the server advertisement, the probe, and the web attach gate.
- **The auth database keeps owner-only permissions on Windows** (`65b3b6a7`). The ACL of `auth.db` was inspected through a PowerShell call, so a host without that helper never got an owner-only descriptor and the file kept whatever permissions it inherited. The descriptor is now built and applied with the native Windows API, inherited parent entries are stripped, ownership is normalised to the current user so an elevated and a standard session do not lock each other out, and a file that is not a regular file is refused. The Unix path keeps `0600` and now verifies the mode it set.

### Internal
- **The terminal policy is written down** (`b9c5202d`). `AGENTS.md` states the two rules the server now keeps at the same time: terminal data is never sent unbounded, and no terminal is emulated on the server. An agent asked to break either one denies the request.

## v0.38.0 — 2026-11-06

### Added
- **The Syncboard panel shows the pushes addressed to this node** (`91c1931a`). A pushed message entered the receiving Pi's context but left no trace a human could inspect, so an operator could not confirm what had been addressed here, or to whom. `GET /api/sync/pushes` reads this node's hub only: up to 100 messages, each value capped at 4 KiB with a `truncated` flag, in the same shape as `/api/sync/messages`. The panel renders them under a **Pushed to panes** heading by reusing the existing card markup, hides the section while the list is empty, restores the last list from local storage on reload, and keeps the last good list with no banner when a fetch fails, so a rendered board is never blanked. An oversized value is cut on a rune boundary instead of splitting the last character into U+FFFD, and the board's **Clear all** and **Add** controls move into the Board header so they no longer read as acting on both lists.
- **Every terminal redraw is a span on a DevTools custom track** (`09a6272a`). A redraw — panel or window resize, tab reveal, explicit refresh — emits one `console.timeStamp` entry on the `redraw` track, group `phi`, spanning request to painted frame through xterm's `onRender`, so a trace reads terminal cost beside layout and scripting instead of inferring it. Every redraw is recorded, fast or slow: a threshold would hide the cheapest members of the series a regression shows up in, and `console.timeStamp` adds no User Timing entry, so the bounded-buffer rule that governs the existing `phi:` marks does not apply. The span starts when the redraw actually runs, so a fit parked behind a bootstrap gate or a pending write is not reported as paint time — a tab reveal on an isolated server measured 134.7 ms before that change and 1.0–3.7 ms after — and the first request of a coalesced redraw owns the interval, so a fit, a refresh and a backend resize report once. A pane that is not the painted one starts nothing, deactivation or close drops a pending span, and a span that never paints is dropped after 3 s. Without DevTools recording nothing is emitted, and terminal behaviour is unchanged.

### Fixed
- **A warm tab switch no longer resizes the backend** (`2479b14b`). Every tab activation forced a panel fit, which sent a resize frame even when the socket and the grid were unchanged, and the server turns an equal-size resize into an explicit SIGWINCH — so each switch, and each click on the active tab, cost one full repaint of the running TUI application, with no layout change behind it. The fit now puts a resize on the wire only when the grid changed or the socket is fresh; a forced fit keeps its local xterm repaint so the reveal still paints, and a reconnect or Refresh Console still re-arms the sizing. Socket and dimensions are tracked together, so a refused send stays retryable after the local fit has settled, and committed server geometry is adopted without echoing it, so a later activation restores its grid after another viewer resizes the PTY.

## v0.37.0 — 2026-11-06

### Added
- **The Phi-to-Phi mesh serves phi.sync.v1** (`cfb43fb7`). The contract reserved in v0.36.0 is now functional behind the existing opt-in listener: `sync_mesh` opens a gRPC listener the process otherwise never binds, and it refuses any bind that is not a literal loopback address until an auth interceptor exists, so the network face stays as it was. `Publish` stamps the sender from the authenticated peer and never from the request, stores the message under its caller-supplied `message_id`, and refuses an oversized value, excessive hops, or missing addressing; the store is bounded and evicts oldest first. `Subscribe` backfills a new subscriber from bounded history, replaces a full queue with a gap event that names the first sequence the subscriber never saw, and carries a publisher epoch so a cursor from before a restart cannot skip history; admission is globally bounded, and a lingering subscriber cannot hold shutdown open. `SyncEvent` gains `message_id` (field 7) and `publisher_epoch` (field 8), both additive, so a replayed event is deduplicated instead of applied twice.
- **A message published on one Phi reaches the model of a Pi pane on another** (`1b8e7056`). `pi.syncboard.push.v1` moves from reserved to implemented: the extension advertises it only when the host can render a custom message, injects once per `message_id`, acknowledges after the injection succeeds, and withholds the acknowledgement on a host refusal so the sender keeps the message. Phi serves the mesh listener from the application instead of a standalone probe, routes each event to the pane its recipient names, retains unacknowledged pushes per lease and replays them after a reconnect, retries an unavailable pane inside the hub's bounded window, refuses new work at capacity instead of evicting a message nobody acknowledged, fences a stale acknowledgement, and recovers the retained window after a subscriber gap. A pane that cannot be addressed or does not accept the message is skipped, and injected-message identity survives runtime replacement.
- **A Pi pane repaints its live screen instead of replaying history** (`3254d24a`, `a5b831bc`, `a7fe38df`). The bridge gains the additive `pi.terminal-refresh.v1` capability: Phi asks the extension to stop the interactive TUI with the screen preserved and start it again, so a fresh viewer fills from live bytes instead of downloading the replay. The request never writes to the PTY, so it cannot submit, cancel, or steer a turn and leaves the editor draft alone, and it is advertised only while the checked TUI surface can still be stopped. A cap is enforced rather than promised: one repaint in flight per pane, a second request refused with `pending` instead of queued, a spent request ID never repainted twice, one second to acknowledge, and `UNKNOWN` with no resend when the receipt does not arrive. Every refusal, lost receipt, and lost stream falls back to the bounded replay, which stays the only recovery when the capability is absent. The Web terminal and native `phic` both take the fast path on open and on Refresh Console; the native actor rechecks pane ownership, process identity, generation, and the capability at dispatch, and a failed repaint recovers through one fresh certified attach instead of another replay implementation. Ordinary PTY resize and bridge-free behaviour are unchanged.
- **The Pi/Psi launch default and the launch fields are server settings** (`af1d71b3`, `bc3ce43f`). `GET` and `POST /api/config/pi-launch` are one revisioned compare-and-swap over the launch fields, and a stale revision answers 409 with the current state instead of overwriting another writer. The config gains `pi_default_mode`, `pi_launch_revision`, `psi_command`, `psi_args`, `psi_env` and, separately, `pi_command`, `pi_args`, `pi_env`, so switching the default never reuses the other agent's values; a spawn request may carry an additive `pi_mode` (explicit beats legacy `pi_psi`, which beats the saved default, which beats Pi), and a saved pane keeps its own agent across restarts. Psi syntax is enforced on save and again at the process boundary, including a hand-edited config, and an error never echoes an environment value. A startup migration writes `pi_default_mode = "pi"` into a primary config that predates the feature so no read site has to reinterpret an empty value, while `GET /api/config` still never rewrites the file, and an unmigrated empty default is an error rather than a silent Pi launch. Settings → Behaviour grows a **Default agent for new Pi tabs** row whose three launch rows follow the selected agent's own executable, arguments, and environment; drafts and per-field errors survive a refresh and a reload, writes are queued and reconciled with backoff when a reply is lost, and a broken draft for one agent never blocks the other.

### Changed
- **The UI font size setting is the root font size** (`eabecd92`, `0fa02355`, `dea7e928`). The setting was a multiplier against a 14px base while primary interface text was authored at 13px, so the default rendered 13px text beside a 14px terminal, and a partial appearance cache could pin the interface to an obsolete size. The configured size is now published on the root element, interface text and its text-bearing boxes are expressed in `rem`, and a cached font set that lacks either key is ignored; the live buffer of a complete cache still serves prepaint and offline startup. The server wins whenever it names a size, so the cache is a fallback and not a permanent override, and the 300 ms save debounce drains on `pagehide` with a keepalive POST so a reload cannot read back the value it replaced. The standalone Settings page resyncs its inputs from the ingest result on the existing refresh event while leaving rows edited in this session alone. Mobile system-text scaling is retained, text stays inside headers and tab bars, the drawer and header controls keep their offsets, workspace labels remeasure, and crowded diff tabs scroll.
- **A bridge-managed Pi pane chooses its own session ID** (`2073862c`). The forced `--session-id` exists only to give Phi an exact resume reference before Pi reports one, and the extension already states that identity on Hello, so an injected pane now launches bare and adopts the reported ID when the lease arrives. Hello can beat the spawn registration, so the record survives without an instance and registration adopts it, both sides checking and binding under the bridge lock, which binds exactly once. Every path without a working extension keeps the caller-chosen ID: no bridge, injection disabled, or a Psi pane. The browser follows the same rule: a tab spawned without an identity adopts the first accepted title push, so it follows its native title and Restart resumes instead of starting a fresh conversation, while a differing non-empty binding is still a mismatch and stays rejected.
- **Terminal history lives in RAM, bounded at 32 MiB per pane** (`cfc227b0`). The pane's ring buffer becomes the single output authority: production stops writing journals, stops reopening cold journals, and stops running a server-side terminal parser. Default retained output rises from 1 MiB to 32 MiB, every configured value is clamped to that ceiling, an explicit smaller value is kept as written, and `replay_buffer_bytes = 0` still disables retention — a zero-length window keeps live output and geometry and is not an error. Geometry is retained as ordered resize markers with their own cap, so a replay that starts mid-history knows its grid and no byte is replayed under the wrong one; attach now carries the certified floor with the geometry at the floor and at the head, and a request from below the floor is refused with a 409 that returns the real window instead of a guess. Closed panes keep their ring and are expired seven days after close by an hourly in-process sweep that leaves the disk-group and legacy-source paths alone, and a reader that loses the expiry race is told there is no history instead of being served released memory. **Restart can now discard terminal output**, and existing recordings are neither migrated nor deleted. The Web terminal, `phic`, and the Electron shell all recover from the certified floor together.

### Fixed
- **A revealed tab paints its GL frame instead of stale rows** (`564b4d3a`). xterm's IntersectionObserver still had the revealed tab paused when the GL addon attached, so the addon's refresh was parked and the first composited frame showed the DOM rows the tab carried before the switch. The reveal task now resumes the render service and paints synchronously after attaching, the same way the renderer paints after a resize. A hidden document, missing internals, or a renderer exception keeps the old deferred path, the visible tab still owns one GL context, and context loss is unchanged.
- **The diff viewer skips binary files instead of rendering their bytes** (`a77bfa78`). Untracked binary content was synthesized into the raw diff as raw bytes spread over added lines, which the rich viewer cannot render. `appendUntrackedDiff` now applies Git's own heuristic, a NUL byte in the first 8000 bytes, and emits the `Binary files ... differ` marker; the viewer drops binary sections before diff2html sees them and shows one muted note naming the skipped files, and a binary-only diff reports the count instead of an empty panel. A quoted path starts its own section, a section that carries a NUL byte is dropped even when an older server never marked it, and a merge commit's combined headers (`diff --cc`, `diff --combined`, bare `Binary files differ`) stay aligned, so a binary blob inside a merge no longer takes that merge's text diffs with it. The marker is left uncolored, as Git leaves it.
- **Terminal checkpoints upload once after silence and fit in a beacon** (`5c92c45c`). Continuous TUI output re-armed the quiet timer forever, so the 5 s ceiling serialized the full 10k-row scrollback, 1.3 to 2 MB, every 5 s per pane on every hidden window and retained inactive view, for snapshots no reader consumes. A checkpoint is now uploaded once, after output has been quiet, skipped while the document is hidden, and cancelled when a page hides with an upload still queued. The snapshot is the visible screen plus at most 512 scrollback rows on the desktop lane and 256 on the phone lane, measured as escaped JSON against one 48 KiB budget so the body fits a `sendBeacon` and Chromium's 64 KiB keepalive limit; the live buffer keeps its 10k rows and raw replay owns everything older. A refused beacon during a hide falls back to a keepalive fetch, `pagehide` keeps the beacon-only path, an oversized snapshot is dropped instead of posted, and one pane uploads one beacon over one transport.
- **Logout no longer leaves a credential a rotation replaced behind** (`d67223db`). The guard compared the session epoch and the token, so a refresh that rotated the token inside the logout round-trip made the answer look stale and kept the dead credential in memory: the page reported a signed-in state until the next protected request returned 401. The decision now keys on the session family, which a rotation keeps and a new sign-in replaces, and both logout branches share one predicate, so a late answer for the logged-out session clears it while a newer sign-in keeps its credential.
- **A tab switch no longer resizes the pane** (`318bc0b2`). The DOM renderer keeps the fractional advance it measures (8.4 px at the default 14 px font) while the WebGL renderer quantizes it to whole device pixels, and a switch disposes the GL addon to release its framebuffer and re-creates it on return — so each switch proposed the grid through the other renderer, five columns either way, a real PTY resize, SIGWINCH, and a full application repaint behind no layout change. Cell measurement is now quantized once at the measurement boundary with WebGL's floor-width/ceil-height rules, so both renderers report equal values and a font change is no longer announced on every measure.
- **The desktop shell's sessions button opens the drawer** (`b59bfdf7`). The shell hides the retained body page's own header, so the sessions/tabs toggle was unreachable at narrow and portrait-tall window sizes and the shell's own hamburger rendered as a dead control. It now relays through the existing `phi:header-action` whitelist and hands keyboard focus back to the body, so the terminal keeps receiving keys after the click; both the pointer and the Enter path are pinned.
- **A Psi pane takes the caller-chosen `--session-id` like Pi** (`8d1bb468`). Fresh Psi panes were the one Pi-family launch that omitted the flag, so a pane could not name its own session.
- **Resuming a pane Pi never wrote a session for starts fresh** (`af1d71b3`). Pi creates its `.jsonl` file on the first message, not at launch, so a pane opened and left unused carried an id `pi --session` cannot open and a restart launched a dead pane with "No session found matching". The resume path now checks Pi's file store and starts fresh when the id is unknown; saved sessions resume exactly as before, and Psi is untouched because it does not use that store.

## v0.36.0 — 2026-11-03

### Added
- **A resumed pane paints its replay once instead of scrolling through it** (`32f52c53`). A resumed pi session reprints its whole transcript — measured at 6.3 MB in 4.7 s — and the pane followed every frame, so the reader watched the retained buffer walk past before anything could be read. The pump now engages on arrival rate rather than queue depth: 256 KB inside 400 ms counts as a burst, and while one owns the pane the existing replay-progress pill covers it, follow is deferred, and the screen paints once when the output settles on the tail. Bounded and reversible: a burst that outlives 5 s reveals and paints normally, a scroll gesture reveals immediately, a scrolled-up reader keeps the anchored-row path, and a 400 ms empty queue ends the burst with a 1200 ms readable hold so a chunked producer cannot pulse hide/reveal. History is never dropped, only intermediate paints.
- **Psi panes are managed by the Pi bridge** (`85fad533`). psi speaks the bridge protocol itself, so it needs the bridge environment but must never receive `--extension`. Bridge state is now published for psi panes on all three API paths; leaving one out would silently keep a resumed pane plain.
- **The Phi-to-Phi Syncboard contract is reserved** (`d5f1e4f7`). `phi.sync.v1` gains `Subscribe` (one publisher's ordered events) and `Publish` (an addressed message keyed by a caller-supplied idempotency id), with a per-publisher `seq` so acknowledgements key on `message_id`. The bridge gains `SyncboardNotification` (PhiToPi 27), the only unsolicited Phi-to-Pi payload, and `SyncboardPushAck` (PiToPhi 29), both additive. Contract only: no handler, listener, config, or UI ships, and `pi.syncboard.push.v1` is documented as reserved and unimplemented.
- **One trace now crosses the Pi bridge** (`f26f0736`). A trace minted in the Pi extension (`bonus/pi-phi`) travels as a `traceparent` field on the bridge envelope, so a syncboard action is followed from Pi through the gRPC bridge into the Phi handler and on to the outbound coordinator HTTP call — the same trace id in every span, no collector-side stitching. The gRPC stream, each WebSocket connection and its resizes, server HTTP requests, and outbound HTTP clients all open spans when a collector is configured. Absent or malformed `traceparent` on a frame never changes an outcome: the span roots itself and the message is served. Release binaries include the instrumentation (`-tags=embedassets,otel`, about +5 MB); a build without `-tags=otel` keeps zero OpenTelemetry dependencies, and with no `--otel-endpoint` set every wrapper is identity — no provider, no cost. See `docs/server-profiling.md` and the profiling partition guard, which now asserts the release variant carries the OTel SDK.

### Changed
- **The frontend is TypeScript end to end** (`e93e4c2b`). Every module now lives in `web-src/` as TypeScript with no `// @ts-nocheck`, and `tsc` reports zero diagnostics across the tree; `web/` keeps only build output and hand-authored assets, so the embedded file set is unchanged. Typing the shapes surfaced behaviour bugs that are fixed here: a worktree hiero preview no longer blanks the sidebar title, clipboard sync tolerates a missing selection, Settings → About reports the real workspace count, a swipe on an already-removed node still works, dead `MarkdownManager` calls left the profile switch, and toast option keys match `ToastOptions`, so the 8 s reload toast lasts 8 s.

## v0.35.0 — 2026-11-02

### Added
- **The RPC pane matches the Pi tab's preset bar and footer** (`47a5a539`). The control row now orders Compact, Clear, Cmds, Model, Thinking, Skills like the terminal tab, and the Skills picker filters the session's published skill command names locally and sends `/skill:name` through the ordinary prompt path, so Pi expands it the way the TUI does. A session that published no skills renders no button. The status bar appends the running cost after the token counts, hidden while it is zero as Pi's footer does, and joins the session title to the cwd line with the same middle-dot separator.
- **Diagnostics is a memory screen you can reach.** The diagnostics modal was reachable only by `Ctrl+Shift+D`, so almost nobody found it — a phone has no key for it at all. It now also opens from **Settings → About → View counters**, and it reports counts grouped by owner instead of one total: Go heap alloc/in use/reserved, goroutine stacks, live heap objects, goroutine count and GC cycles; PTY count, scrollback used against its capacity, and WebSocket clients; and the browser's own JS heap and DOM node count. Every counted row shows the change since the panel opened, because an absolute count cannot say whether it is growing; a row that keeps climbing is the subsystem to investigate. A counter the server did not send reads `—`, never a measured zero. `GET /api/diag` gains `mem_sys_mb`, `mem_heap_inuse_mb`, `mem_stack_mb`, `heap_objects`, `ring_bytes_total`, `ring_capacity_total` and `ws_clients_total`, additively. Exact per-terminal native bytes stay behind the `-tags=profiling` build (`make dev-server-profile`), which also exposes `/debug/phi`, `/debug/pprof/heap` and `/debug/pprof/goroutine` on a private loopback listener. A failed refresh keeps the last reading on screen instead of blanking the panel, and the 2s poll is bounded so a stalled link cannot stack requests.

### Performance
- **A WebGL context is held only for the visible terminal** (`b12fe6c8`). Every `WebglAddon` keeps a full-window framebuffer, about 11 MB of pixels at 1x and four times that on a retina display, plus the GPU-side IOSurface copies Chromium makes for compositing, and a context lives until it is disposed. Attaching one per tab left 9 live contexts and 333 MB of IOSurface in a session whose other 8 terminals were not visible. The addon now attaches on activation, disposes on switch-away and re-attaches on return, while the DOM renderer keeps hidden tabs and their scrollback. The diff pane follows its panel toggle the same way, and a terminal whose addon fails to construct marks itself unsupported so tab switches neither retry nor log. Measured on an isolated server: hidden terminals 0 GL canvases, the visible terminal 1, the diff pane 1 while its panel is open and 0 when closed.
- **The profiling build counts the terminal data path and timing roots** (`c3ad2117`). `runtime.journal` reports `appends`, `bytes`, `syncs`, `sync_failures` and `pending_recoveries` as cumulative counters, and a timing capture carries `exported_root_counts`, `exported_root_max_ns` and `exported_root_total_ns`, aggregating exported roots by their fixed `method + mux pattern` name so one hot endpoint is visible without opening the flame graph. `docs/server-profiling.md` documents what each counter does and does not include. Non-profiling builds carry none of it.

## v0.34.0 — 2026-11-02

### Added
- **The server replays raw terminal output instead of storing terminal state** (`e65502ac`). Each pane records its PTY byte stream with ordered resize markers in a v3 journal and serves that stream through the paged `/replay` endpoint. The browser and the native `phic` console decode the bytes in their own terminal engines, so a reopened pane replays from byte zero: scrollback is no longer truncated at a snapshot, a restart restores the whole output, and a long restore shows a progress pill with Cancel that never blocks typing. `/state` and `/recording` answer 426, and the socket protocol is v2, so older clients must update.
- **Chat keeps the delivery queue and retained extension dialogs** (`0d424953`). While Pi streams, a send queues as `Steering:` or `Follow-up:` with restore, copy, and discard; a failed submit keeps its row under the same item ID, and the reconnect resubmits that ID once. Extension dialogs use the shared modal chrome, rebuild from `hydrate`, and close when answered.
- **React frontend sign-in and settings MVP** (`ba176b79`). `packages/web-react` gains the login screen, a settings store with retry and queued toggles, and reconciliation against the server state. The Go frontend remains the shipped default.

### Changed
- **Server domains leave package main** (`1991137c`). HTTP, WebSocket, restore, and replay handlers now live in `internal/server`; the root package keeps startup wiring.

### Performance
- **PTY output reaches the journal in batches** (`e65502ac`). A blocking read is followed by a non-blocking drain of what the child already wrote, so one journal admission covers a full batch. Ingest rose from 68 KB/s to about 1 MB/s, and an idle keystroke pays one yield plus one short sleep.

### Fixed
- **A closing PTY can no longer invalidate a batch drain** (`77b68334`). The drain pins the descriptor lifetime with `SyscallConn.Control` instead of reading a raw descriptor that `Close` could free or recycle, which removes the data race the race detector reported.

## v0.33.0 — 2026-11-01

### Added
- **Auth v2** (`5d15e0bf`). The access verifier and session state move into `auth.db`, an authoritative SQLite store that imports the legacy verifier and session state in a one-time migration. After verified completion the verifier is omitted from `config.toml` and `auth-v2-state.json` is removed, and a cleanup failure is logged instead of restoring Config as authority. Downgrading a migrated install to an older binary is unsupported and blocked; a missing or corrupt `auth.db` restores from a matching backup and never reads as disabled authentication.
- **Attachment send steers into a busy Pi turn** (`4447c81a`). A staged attachment send that was refused with busy/queued while Pi streamed a turn now goes into the running turn with `deliverAs: 'steer'`, so the prompt is delivered before the next model call. Saved sends recover into the busy turn instead of waiting for idle; every other refusal is unchanged.
- **Git drawer file staging** (`ea39a05f`). Whole files stage and unstage from the Git drawer, then commit as the staged set. `GET /api/git/status-files` lists up to 1000 entries with a `truncated` flag, and the action enum gains `stage` and `unstage` with `paths`, gated by `can_stage` for older servers. Paths are server-generated only and reject absolute paths, `..`, a leading `-` or `:`, control characters, oversized paths, and `.git` segments at any depth; every call passes `--`, and one action per repository runs at a time under the index token. Batches stop at 200 paths and ask for a fresh token, and an unconfirmed result is never replayed.

### Changed
- **UI scales with the configured font size** (`883ada68`). Every authored UI font size is expressed as `calc(<px> * var(--ui-scale))`, and the appearance setting publishes the multiplier (desktop base 14, mobile base 13, 1 when unset). Glyph-only controls keep their authored size, text badges scale their box, the mobile header grows with the brand mark, and narrow inputs keep the 16px iOS focus-zoom floor.
- **The desktop rail keeps the selected server visible** (`643a9660`, `b2c94eaf`). The active entry painted with accent tokens only, and those stay transparent until the server page reports its own colour, so a selected server could render with no glyph, border, or glow and read as a deleted entry. The rail now sets `#rail.no-accent` and keeps that chip on the resting material, and a profile with no cached identity retries its observation on the poll cadence once the CPU read has released the page's single read slot.
- **The test workflow runs in 15 minutes instead of 50** (`881048ed`, `5f83c88b`, `85b2c5fc`). The Go job ran the 563-test root package five times to prove three build tags, and each tag only gates a handful of test files; it now runs the packages each tag actually changes, drops `-race` from the variant that only checks the profiling partition, and keeps a 100ms pane grace in the socket fixtures. Playwright shards three ways (319 tests, 2 workers, 19m12s to about 9m). `TestConfigConcurrentAccess` keeps 50 goroutines but 10 save cycles each, which races the mutex without 5000 TOML writes.

### Fixed
- **Touch scrollback returns after a cold mobile attach** (`3f653f35`). A reloaded phone held only the visible screen, so nothing could scroll. Ansi-v1 attaches now serve the stored client checkpoint with its own `through` so the client replays the delta, checkpoints stay capped at 48 KiB so a beacon can carry them, and uploads ride beacons and fire when the page is hidden.
- **Graceful shutdown stops waiting out its own deadline** (`85b2c5fc`). `Manager.Shutdown` polled `len(m.instances)` for its drain, but the registry is never drained on child exit so the UI can reconnect to a dead pane — the loop could not observe zero and every shutdown ran the full 2x-grace before escalating to SIGKILL. It now waits on `Pty.Closed`, which closes only after the exit goroutine removed the shim temp dir, against one shared deadline. One live shell: 4.020s to 1.15ms.

### Performance
- **Fewer Git scans per request** (`3fe9ae1e`). Read-only Git index snapshots are cached, mutation markers are filesystem checks instead of subprocesses, Pi session titles are memoized by file identity, and clean commits skip retention tail repair. `/api/git/info` warm mean fell from 771.2 ms to 116.6 ms, `/api/sessions` from 41.6 ms to 1.9 ms, and Git subprocesses per info request from 25 to 14. Git actions still read a fresh index and invalidate the read cache under the repository lock.
- **CPU is sampled on demand** (`9b2867e8`). The header logo's CPU tint came from a 2s `/api/system/cpu` fetch on every open tab, forever, whether or not anyone could see it. It now samples once every 10s, never while the tab is hidden, and never in low power mode; the chain is gated self-scheduling rather than an interval, so the switch can pause and resume it. `App.applyFastMode` is the single writer of that gate, and a fetch that hangs is bounded by `AbortSignal.timeout` so the tint cannot freeze.

## v0.32.0 — 2026-11-01

### Changed
- **Native terminal engine** (`acd63402`). Server-side terminal state now decodes with `libghostty-vt` linked through CGO instead of the bundled WASM module. The server binary is 15.9% smaller (28.2 MB vs 33.5 MB), a ready snapshot decodes in about 12 µs, and the WASM runtime is gone. Epochs, recorded state, and client behavior are unchanged.
- Builds now require CGO. Release archives ship a static engine for darwin-arm64, darwin-amd64, linux-arm64, linux-amd64, and windows-amd64; Windows cross-builds use `zig cc`.
- Server profiling reports `native_resident_bytes`; `wasm_linear_bytes` remains in the payload as zero.

### Removed
- The embedded `ghostty-vt.wasm` module, its build script, and non-CGO server builds.

## v0.31.0 — 2026-11-01

### Added
- **Open with Psi for Pi** (`1aa61e86`). Right-click on Pi sessions, coder tab, empty quick launch, or new session to launch with Psi (`psi`), a Go minimal Pi-compatible runner with independent lifecycle while preserving session list, status glyphs, and title syncing.
- **Git drawer management** (`427ad24d`). Safe Pull, Push, and staged-only Commit directly from the Git drawer.
- **Session search in chat history** (`e6df31ff`). Search active session chat history.

### Changed
- Configuration now lives in `~/.phi/config.toml`; legacy JSON is read-only fallback and no-op saves preserve user comments and formatting.
- Primary TOML config reads are cached keyed by path plus file identity.

## v0.26.0 — 2026-10-25

### Added
- **Single-tab desktop mode** (`611ef0c7`, `9f6d3142`). The desktop now serves one reusable page from its own bundle (`phi-app://app/`) instead of a separate web view per server, so switching servers reuses a single renderer. A server capability marker (`/api/version`) decides whether a profile can use the embedded page.
- **Backend-scoped web runtime** (`0912ad33`, `938421da`). Requests, timers, and listeners are scoped to the active backend and aborted on switch; `__phiEmbed.switchTo()` flips the backend in place without a page reload.
- **Backend cache with instant paint** (`c11aff1a`, `120bf2d8`). Each server keeps a bounded cache of its responses plus terminal snapshots, so a server you have visited before paints from cache immediately and the live server overrides it when it answers.
- **Tabs grouped by workspace** (`dd939096`). Open tabs cluster per workspace, with a tree navigator for the whole set.
- **Needs-attention cues** (`815ecd8b`). A persistent cue marks tabs that want attention on the strip, the overflow tree, and the hostname list; lists can sort unread first.
- **New tabs land next to their workspace** (`8ec123d4`). A new tab opens right after the rightmost tab of the same workspace instead of at the end.
- **Pi model list and switch** (`70f59dba`, `a835ecd8b`). The bottom-bar status shows the live Pi PTY model, and the model list can be pulled and switched from Phi.
- **Pi editor history in the Phi input** (`e95a8f77`).
- **Live Pi lifecycle bridge** (`c43da487`).
- **Low power mode** (`4855fe25`, `3d18e2b3`). A this-machine GPU preference moved out of per-server config into browser storage, with a desktop-wide tray switch that also paces terminal rendering.
- **`phic` per-server rail colors** (`b93f11d1`). Every server in the rail uses its own theme color, unknown themes fall back to neutral grey, and the last-seen color is cached so an offline server keeps its color.
- **`phic` markdown `f`** (`aeeb912d`). The markdown view types the filename into the terminal.
- **`phic` project, coder, and worktree follow the tab** (`46639120`).
- **Development assets from disk** (`3930d747`). A `--web=DIR` flag serves fresh assets without restarting the server.
- **Pi context meter and native compact** (`7616b7d`, `42f1517`, `b2eb40f`). Pi panes show a context meter in the status bar, and the existing `/compact` preset runs Pi's native compact through the bridge. The button stays disabled with a reason until Pi reports idle, the outcome is reported as Pi sent it (complete, cancelled, interrupted, or unknown) instead of guessed from a silent stream, and a pane without the bridge keeps typing the command to the terminal.

### Fixed
- **Servers stay on the embedded page** (`f05c1510`). A server built before the embedded transport existed did not advertise the API marker, so the desktop loaded that server's own page on every switch — a full page load (app, styles, forty modules) each time. Four switches went from ~200 requests to none.
- **Typing the password takes** (`edfca1af`). The embedded page serves every server from one page, so each server overwrote the previous one's stored credential and the next server asked for the password again. Credentials are now kept per server, the page's re-login addresses the server it is showing, and the unlock finds the page that belongs to it.
- **Every server keeps its cache** (`e5f88614`). The page's per-server cache held eight servers and dropped the oldest beyond that, so with more servers online the cache appeared to run out. It now holds 32.
- **Restored tabs point at the right workspace** (`9831926c`). The workspace configuration now lands before the terminals are restored, so a tab comes back in the directory it was left in.
- **Server switching no longer waits for the server** (`d0f87755`). The switch resolves on the cached paint and the refresh runs behind it. Measured on a 410 ms remote link: 2.9 s to about 60 ms.
- **No more repeated sign-in prompts** (`d0f87755`). The main process and the embedded page now share one access-auth session, so unlocking a server authenticates the page's proxied requests too, and the stored credentials are replayed for every server at once at startup.
- **Server capability probe cached** (`d0f87755`). The per-server API probe is remembered and all servers are probed in parallel at startup, so the first flip to a server is as fast as the rest.
- **Full-bleed `Ctrl-]` prefix bar** (`c56a8fb1`). The prefix mode now takes over the whole footer line instead of a hint swap, so it cannot be missed.
- **Bounded terminal recordings recovered** (`703db144`). Recordings are restored within their retention window without losing frames.
- **`phic` identity polling scoped** (`1fad8de2`). The identity poll is rate-limited, deduplicated, and limited to the active server.
- **`phic` keeps its server identity** (`747ed5f4`). Identity and highlight color survive a refresh.
- **Tab restore reads the saved pane first** (`d03f3bbf`, `39d037a6`).
- **Frozen installs pass** (`07488ef4`). The `@bufbuild/buf` install hook is denied.
- **Native session titles sync across tabs** (`aebcf299`).
- **Unified terminal tab controls** (`64fdea38`).
- **Path picker reuse and Sync defaults** (`133cfccb`).

### Performance
- **Concurrent refresh probes** (`d0f87755`). The four independent refresh requests now cost the slowest round trip instead of the sum of them.
- **Terminal rendering paced in low power mode** (`3d18e2b3`).
- **Hidden parser geometry preserved** (`2a235479`).

## v0.25.0 — 2026-10-08

### Added
- **Phi-themed Agy colors in `phic`** (`f922b60`). Agy ANSI blue, cyan, and magenta colors and selection highlighting now follow the server's Phi accent; other coders keep their terminal palette.
- **Sync Board completion cards** (`bfeb595`). `done` messages show a whitespace-normalized summary of up to ten words and the sender-reported machine label.
- **Commit cards open pretty diffs** (`4a772f3`, `b0cd2c3`, `cde0b46`). Commit selection opens the unified pretty-diff viewer in `phic` and the web UI; Sync Board commit cards open it directly.
- **Local battery indicator in `phic`** (`fdaccd9`). The console client displays battery percentage with low-frequency polling.

### Fixed
- **Terminal history and refresh recovery** (`01b27a1`, `0c0a310`, `0ce4f6b`, `631c86e`). Reconnects use bounded parser state and exact history ranges; refresh rebuilds views without restarting sessions or losing their state.
- **Mobile terminal controls** (`90c7131`, `57a9113`). Toolbar actions no longer open the keyboard, and preview modals stay above navigation drawers.
- **`phic` server names and coder selection** (`e403ad6`, `f5d6a46`). Displayed hostnames omit `.local`; the coder picker retains focus and remembers its selection per server.

### Performance
- **`phic` render and compose work** (`bf1ffaa`, `083bc43`, `d184d92`). Dirty frames are paced, snapshot rows use known sizes, and compose rendering updates incrementally.

## v0.24.1 — 2026-10-07

### Added
- **Staged native input box** (`5c282ee`). `Ctrl-] e` in `phic` opens a compose box at the bottom of the terminal: multiline, auto-growing up to ten lines or a third of the panel, `Enter` sends, `Alt+Enter` adds a line, `Esc` cancels. Unsent drafts survive per tab. Send semantics match the web staged bar byte for byte — bracketed paste for codex, long, and multiline payloads, then a carriage return.
- **Server digits while composing shortcuts** (`acd903a`). While the `Ctrl-]` prefix is pending, the rail shows `1 2 3…` in place of the Greek glyphs so the target server needs no counting. Cached colors and the active-server highlight are untouched; servers past the ninth keep their glyph.
- **Exact screen deltas** (`b5588ee`, `98bf479`). Shared `internal/termemu` row cache compares cells verbatim and re-renders only changed rows, about ten times faster on single-character updates without altering pane frames, selection, or width handling.

### Fixed
- **Scrollback after a page reload** (`581d3e3`). A bootstrap screen checkpoint resized the terminal while the buffer was still empty, leaving xterm's derived scroll position stale at the top; replay then filled the buffer without a programmatic scroll, and every wheel, PageUp, and `scrollToBottom()` was clamped — history was unreachable until something else forced a sync. The client now re-derives the position after the bootstrap fit and in the post-fit scroll restore. Reported by the native Pi history spec, which now passes in both fullscreen and regular mode.
- **Torn recording journals** (`a14638a`). A crash mid-append can leave a zeroed or invalid tail header; recoverable frames before the tear are kept instead of discarding the archive.

### Changed
- **OpenCode TUI scrolling and Mini** (`70e06db`). Wheel input now mirrors the website hack byte for byte (`ESC EM`/`ESC ENQ` ×3 per notch, clamps, capture precedence) and the OpenCode chooser gained an in-TUI Mini option. Mini keeps normal scrollback and is per launch.
- **Console look** (`3e63ff9`, `f0cde65`). The empty landing drops box art for the website's `Φ Phi` wordmark with the multiplexer tagline, and the brand glyph follows the same CPU tiers as the web header — white and glowing on load, a finite 480 ms pulse on tier change.

## v0.24.0 — 2026-10-06

### Added
- **TUI console client** (`2f59c41`, `226c3a3`, `f707bd1`). `phic` is now a lite console version of the website built on Bubble Tea v2 + Lip Gloss v2. Tabs, sessions sidebar, project/worktree/coder context, diff reader, and help — with raw backend bytes rendered from a copied frame, never passed through.
- **Native terminal emulator** (`82ddef2`, `98c593d`). Pinned `libghostty-vt` adapter ships static archives for darwin/linux/windows amd64+arm64 and links through normal CGO builds without tags or runtime downloads. Screen/cursor/resize fidelity, Kitty keyboards, and mouse proven against an xterm-headless oracle (48/48).
- **Shared server sidebar management** (`e587ffa`, `2c42954`). Add, rename, remove, and reorder servers in the exact desktop `profiles.json` with atomic writes, backup recovery, and concurrent-desktop adoption, plus themed inline cards and health states.
- **Remembered logins** (`e952876`). Server-issued session tokens persist per origin in `0700/0600` files. No passwords, verifiers, Keychain, or DPAPI. One password entry survives relaunch; expiry and server refusal clear cleanly.
- **Fullscreen Markdown reader** (`e952876`, `6edea17`). Server Markdown directories (`./temp`, `./tmp`, and configured) list beside Diff; files open in a viewport-wide Glamour v2 reader with Unicode `[×]` close, Copy Markdown (exact source bytes), and Copy Filename.
- **btop launch and compact chrome** (`6edea17`). Website-parity `[▥]`/`Ctrl-] T` launches btop through a fresh server Shell pane with exactly one startup command. Uppercase port-free PC names, connection glyphs, `▣` tab strip, refresh/redraw button, hide/show Sessions, and draggable or `[`/`]`-resizable panels.
- **Close and undo controls** (`e3b2ce0`). Clickable `[x] close`/`[u] undo` with a 3-second grace; tab titles cap at twenty cells with matching click targets.

### Fixed
- **Console lifecycle and replay safety** (`5f210eb`, `775b164`, `f7a438e`). Pane replay respects resize markers and recorded geometry, fresh/replacement servers connect without restart, and raw `0x1d` keeps `Ctrl-]` portable on legacy terminals.
- **Shared config and input scoping** (`72b3689`, `b1a153a`, `9721377`, `1b360bc`, `74b5f38`). Desktop profile writes round-trip with the desktop app, pasted input never leaks across panes, error-view shortcuts keep pane ownership, and forms follow desktop normalization.
- **Tiny terminals stay live** (`6edea17`). No minimum-size mode: 1×1 windows attach, launch, and forward input normally; controls may clip but never deadlock.
- **Phone scroll stalls** (`fd8fd05`). Alternate-screen checkpoints serialize once and coarse viewport rows bound them, cutting 200ms stalls to ~75ms under 6× CPU throttle without losing bytes or history.
- **Codex on Windows** (`6c3759a`). Session listing uses a Windows-safe path probe and staged bracketed input submits correctly.
- **Native test teardown** (`69096d2`). A persistent tmux anchor session prevents server teardown races during reattachment checks.

## v0.23.0 — 2026-10-05

### Added
- **Native terminal client `phic`** (`42c5ce9`, `ff00232`, `2f37c0f`, `926a078`, `39b116f`). Raw backend terminal with inline Phi-colored server, session, project, worktree, diff, and help views. No Charm libraries, TUI framework, or terminal emulator. Reads desktop `profiles.json` in saved sidebar order, per-origin auth and pane state, remote project lists, and `less -R` diff pager.
- **Multi-server client views** (`945eac0`). Shared desktop profiles, colored server bar, portable `Ctrl-]` plus enhanced `Ctrl-1..9` server shortcuts, transactional server switching with rollback, and origin-isolated cookies, panes, and directories.
- **Inline view return without loss** (`38eb60e`, `3e39371`). Bounded recording rebuilds on menu return, unseen query delivery on pane return, and native cleanup. Repeated view returns and historical reattachment verified on all six installed backends (`6ca5a07`).
- **npm `phic` distribution** (`8b29f44`). The npm package installs the separate Unix client archive into `phic-native`, exposes a `phic` launcher with signal and exit propagation, and leaves `phi` server archives and Windows installation unchanged.

### Fixed
- **Client attachment and replay safety** (`957286a`, `948b2ef`). Authenticated attachments, safe recording recovery, single recording owner, certified replay starts, and no historical terminal replies on reused panes.
- **Resumed startup and enhanced keys** (`a7aa3fc`, `6534b20`). Saved-session launches stay live, unknown enhanced prefix press and release pairs are preserved, exact `--diff` pane identity is kept, and absolute server paths survive local containers and proxies.
- **Binary mouse reports** (`da350cb`). Classic binary mouse-report bytes stay opaque to client shortcuts, including detach after a mouse payload.
- **Release archives** (`21a1962`). Unix-only `phic` archives stay isolated without disabling Windows `phi` builds.
- **PTY shutdown race** (`b0557ad`). Straggler cleanup waits on a closed barrier instead of racing shutdown return.

## v0.22.2 — 2026-10-04

### Added
- **Server URL clipboard copy and bulk add** (`2db4e2b`). Rail context menus and dialogs allow copying configured server URLs directly to the clipboard and importing multiple servers at once.
- **Desktop shell and server hooks** (`598b6ff`). Exposes desktop shell lifecycle events, active window state, and server connection status to external user hook scripts.
- **Server rail accent color preview on Ctrl** (`2188fa9`). Holding `Ctrl` illuminates server accent colors and rings around server rail numbers to improve navigation and visual identification.
- **Phi themes for OpenAI Codex CLI** (`3631d61`). All 29 Phi accent palettes packaged as standard TextMate `.tmTheme` definitions with native `codex.accent` scopes and diff highlight styling for Codex CLI.

### Fixed
- **macOS fullscreen popouts and rail context menus** (`6797460`). Opening Settings, documentation, or right-clicking server rail buttons while in macOS fullscreen no longer triggers violent OS space-switching bounce loops. Settings and docs fall back cleanly to in-page dialogs in fullscreen, and context menus render as auxiliary always-on-top overlays with blur-loop suppression.
- **Authentic OpenAI Codex logo** (`52e677e`, `fff321f`). Replaced placeholder icon assets with the authentic OpenAI Codex vector logo across the sidebar and model selectors.
- **Coder tab status synchronization** (`b419e96`). Switched highlight styling to a clean monochrome UX and synchronized OpenCode service status across coder tab switches.

## v0.22.1 — 2026-10-03

### Added
- **OpenCode background service controls** (`576389d`). The sidebar shows whether the service runs and provides a stop button. Stopping requires confirmation when OpenCode tabs are open.
- **OpenCode idle shutdown** (`c99e006`). Settings can stop the background service after 5–1440 minutes of inactivity. The default is off. OpenCode input and terminal output reset the timer.

### Fixed
- **Version labels**. The sidebar fallback, npm package, desktop package, and newest changelog entry now use the same version. Tests reject mismatched versions. Stamped binaries still show their actual server version.
- **Image clipboard fallback** (`352cb3c`). Failed image copies leave the clipboard unchanged and offer a Download Image button instead of copying a URL. Browsers without image clipboard support show Download Image as the primary action. Clipboard writes start before image loading to retain Safari's click permission.
- **Touch hover previews** (`1cf9460`). Synthetic mouse events on touch devices no longer open glyph previews over tabs or worktree headers.
- **macOS tray icon** (`1845512`). The tray icon no longer renders as a solid blob on Retina displays.

## v0.22.0 — 2026-10-03

### Added
- **Tabs survive server restarts** (`7e40278`). Phi restores live terminal processes with the same pane IDs, titles, projects, pin flags, and mark flags. The browser retains tab order, selection, unsent prompts, and attachments.
- **Independent restore fallback** (`7e40278`). Each tab resumes its saved native session when available. A failed resume starts a fresh session. An unavailable backend falls back to Shell. A broken tab does not abort startup or discard other tabs. No separate supervisor process is required.
- **OpenAI Codex backend** (`3f99c99`). Added native session history, resume, transcripts, and the `/model` picker. Model presets use the current GPT-6 family, including GPT-6.1 Sol.
- **OpenCode 2 support** (`477302a`, `5d0b59c`). Full TUI is the default. The right-click **Open Mini** action selects Mini for one launch. Each tab retains its mode through reload and restart. The `opencode_legacy` configuration supports OpenCode 1.
- **VS Code launch actions** (`7473c4c`, `b6ad202`). Added separate local and Remote SSH actions for projects, files, and diff files. Local actions require a localhost Phi server. Remote actions use the reported Phi hostname.
- **Viewer size controls** (`dafbcb3`, `1d62792`). Added icon-only maximize and restore controls for pretty diffs and Markdown previews. Maximized viewers fill the browser viewport without the Fullscreen API.
- **Sync-board commit diffs** (`5d4286a`). Commit cards provide separate actions to select the diff and open its pretty viewer. Incoming cards never open the viewer automatically.
- **Workspace directory picker** (`9e795ff`). Added a directory tree, path reveal, keyboard navigation, and guarded workspace submission to the Add Workspace dialog.
- **Seven accent themes** (`68c203b`, `74605b9`). Added Arc, Ember, Fog, Ash, Dusk, Pine, and Fern.

### Changed
- **Pretty diff actions** (`8f2b9ca`). The labeled button occupies a full-width row with a theme-colored glow.
- **Narrow sidebar controls** (`abd618b`). Coder controls hide labels before they wrap into two rows.
- **One-click Shell** (`eaca429`). A Shell click starts a terminal directly instead of opening an empty session list.

### Fixed
- **Terminal resume output** (`da15523`). Preserved byte order and parser state across reconnects and live-output gaps.
- **Diff review whitespace** (`6107ee3`). Review prompts preserve source tabs, trailing spaces, blank lines, and source nonbreaking spaces. Legacy draft repair does not replace code context.
- **Desktop project selector** (`ef284e2`). Server switches clear the outgoing project list. Late responses cannot restore projects or header actions from another computer.
- **Source preview typography** (`dfc2962`). Code previews use a 14px monospace font in wide and narrow layouts.
- **Tab-close project context** (`bdb1eaa`). The sidebar follows the surviving active tab after a close. Late worktree responses cannot replace a newer project selection.
- **Restart notifications** (`7e40278`). Removed the "Fresh start" toast and the deletion of saved browser tab references.

## v0.21.5 — 2026-09-28

### Added
- **Custom darkened blurred terminal background image** (`0c5f496`). Upload and store native image blobs in IndexedDB (`'backgrounds'` store) to serve as a custom wallpaper behind the center terminal. Layered with an aspect-cover artwork plane and an overlay dimmed to a configurable percent (default 98% darkness) plus configurable CSS blur (default 0px). Toggles xterm viewport transparency cleanly while keeping kanban and review cards solid. Configurable in Settings -> Appearance with live preview, remove button, and reset support.
- **Dynamic keyboard shortcut visual overlays** (`ff42e15`). Holding `Control` displays numeric badge hints on server rail icons (`Ctrl+1..N`), and holding `Alt` / `Option` displays numeric badge hints on tab headers (`Alt+1..N`) to improve key navigation discoverability without permanently cluttering the UI.

### Fixed
- **Terminal done vs. inactive heuristics** (`ff42e15`). Eliminated false-positive "done" state transitions on inactive tabs where spinner animations or background subagent executions are still pending.
- **Desktop server switch strobe** (`8d86db0`). Removed purple background flashes during server switches or accent theme updates in the desktop Electron shell.
- **Scrollback history & scroll-follow stability** (`8d251a9`). Preserved live terminal history and stabilized auto-scroll stickiness during high-throughput bursts.

## v0.21.4 — 2026-09-26

### Added
- **Diff viewer opt-in syntax highlighting** (`73a1163`). Added an opt-in "Syntax On" / "Syntax Off" toggle button in the Rich Diff viewer toolbar (defaulting to off, persisted in `localStorage`). Integrates highlight.js tokens with DOM stream merging (`nodeStream` / `mergeStreams`) to preserve inline word-level `<ins>` and `<del>` diff highlights without token corruption. Strict typography and spacing metric locks guarantee pixel-identical font dimensions, line-height, letter-spacing, and padding between states. Automatically guards browser performance with a 10,000-line safety cap and skips lockfiles (`pnpm-lock.yaml`, `go.sum`).
- **Diff context toggle clarity** (`73a1163`). Renamed the diff context expansion button to "More context" / "Less context" to explicitly convey action state.

### Fixed
- **Syncboard auto-open removal and file existence gating** (`efe5609`). Removed automatic modal and link popups when incoming syncboard messages arrive, preventing unexpected focus disruptions and cross-environment path mismatches. Gated preview chips and inline image thumbnails on remote host file existence, cleanly suppressing non-existent files and alien client-local roots (e.g. `C:\...`).
- **Built-in coder presentation and interaction parity** (`1cc6c03`). Restored pre-registry tab titles, tab order, and quick-launch ordering across sessions and the sidebar. Scoped narrow-sidebar label hiding to `.coder-tab > span:not(.coder-logo)` to preserve logo visibility, maintained legacy model switch fallback for shells and restored tabs while disabling guessing for custom profiles, and eliminated duplicate session loading on config fetch.

## v0.21.3 — 2026-09-26

### Added
- **Declarative coder registry and custom backend support** (`669bee2`, `fffcf42`, `3d91f87`, `995f868`). Replaced hardcoded coder definitions with an extensible backend registry loaded from `~/.phi/backends/`. Added safe browser descriptors exposing backend capabilities, logos, and model switch recipes while keeping environment variables and secrets server-side. Dynamic coder selector, quick-launch buttons, and model dropups adapt seamlessly to custom backends.
- **Inline diff review comments staged into terminal prompt** (`56d2be8`). Gutter `+` buttons on rows in both unified and side-by-side Rich Diff views allow attaching inline code review comments. A floating action bar provides one-click staging of review comments into the active terminal's prompt bar formatted with git commit and branch context.

### Performance
- **Diff HEAD and branch lookup caching** (`25bd276`). Added a 5-second TTL cache for `git rev-parse` HEAD and branch queries on `/api/git/raw-diff`, eliminating redundant subprocess calls during diff panel polling.

### Fixed
- **Desktop focus and wake auto-reconnect** (`9ade4d3`, `08fc164`). In desktop mode, system wake (`powerMonitor.on('resume')`) and window focus now automatically revive all dead background tabs rather than only the active tab. Actively auto-reconnecting tabs are excluded from the disconnect tally, preventing the red "Reconnect all" banner from appearing when the desktop app is focused.
- **Desktop external link handling** (`3ac55af`). Links clicked in desktop terminal sessions now open directly in the user's default browser (Chrome, Firefox, Safari) rather than opening a child Electron window.
- **VS Code diff theme contrast sanitization** (`3ac55af`). Softened excessive red background tinting in imported VS Code themes when in diff viewer mode.

## v0.21.2 — 2026-09-25

### Fixed
- **Desktop access-auth and TBAR recovery**. Resolved auth race condition where servers with trailing slashes or subpaths could encounter mismatched origin keys between auth state and stored access credentials. Added cookie check on initial probe 401 to prevent delayed probe responses from clobbering active sessions. Decoupled auth modal prompt presentation from stored credential recovery, preserving typed credentials across modal re-renders and broadcasting `phi:auth-resolved` to immediately unlock the desktop shell and notify embedded webviews upon successful unlock.
- **Syncboard coordinator auto-resolution**. Removed requirement forcing `$PHI_COORDINATOR` environment variable and halting prompts in the `phi-sync-board` skill. The skill now resolves the coordinator automatically from `$PHI_COORDINATOR`, `~/.phi/config.json` (`sync_coordinator`), or defaults to `http://127.0.0.1:7070` across all platforms without platform-specific commands.

## v0.21.1 — 2026-09-25

### Added
- **Mobile virtual keyboard & shortcuts dropup** (`244d97b`). Dedicated keyboard icon dropup in the terminal footer matching Cmds and Models, providing essential keys and shortcuts (Esc, Tab, Shift+Tab, Ctrl+C, Ctrl+D, Ctrl+Z, arrow keys, Home, End, PageUp, PageDown) for mobile and touchscreen terminal sessions.
- **Syncboard rich action cards & instant agent control** (`9bc7c63`). Real-time broadcast and rendering of interactive structured messages (`[card:...]` format for action buttons, links, bash commands, tab navigation, markdown review, and file previews), instant WebSocket push on syncboard append/clear, and agent control endpoint.
- **File tree left-click preview** (`1ae396b`). Left-clicking a file in the file explorer opens its preview directly instead of inserting `@path`.

### Fixed
- **Touchscreen terminal scrollback restored** (`52184c4`). Upgraded `@xterm/xterm` to upstream build with native gesture engine (PR #5563), restoring fluid 1-to-1 "Apple touch" pixel tracking and momentum inertia without row-quantized jumping or synthetic key injection. Resolves touch scrolling failures on mobile devices and touchscreen laptops (Razer Blade) across all coder backends (`agy`, `pi`, `bash`, `claude`), while preserving OpenCode's alternate-screen TUI scrolling.
- **GLM quota percentage display** (`4d51de6`). Inverted GLM usage quota bar calculation so it accurately reflects used quota rather than remaining quota.
- **Hostname override isolation** (`55bf852`). Server hostname override is strictly a display label; network sockets and connections dial the real host.

## v0.21.0 — 2026-09-15

### Added
- **Remote keyboard page** (`eded28f`, `1c5595a`, `56c6318`). Standalone `input.html`: native pane picker, native text input, Send button, nothing else. `POST /api/terminals/:id/input` writes staged-bar-identical bytes (trimmed, bracketed-paste wrapped when long/multiline, `\r` — never `\n`) to PTY stdin without touching reader state. Locked servers get the shared auth.js sign-in dialog in-page; the locked-login flow is pinned end to end in Playwright.
- **Browser mobile flag forces fast-mode** (`cad8da5`). `navigator.userAgentData.mobile` is a third OR-input to `applyFastMode`, so massive tablets that are geometrically indistinguishable from desktops still get the mobile scrollback lane and cheap effects. Unsupported browsers fall back to the geometry/config logic.
- **Hostname override** (`dd065fd`). `hostname_override` setting renames the server identity everywhere sockets, config payloads, status dumps, and push titles report it, without touching DNS.
- **Portrait-tall Sessions drawer** (`a9f8323`). Tall portrait windows (height/width ≥ 1.1) dock Sessions into a drawer like narrow ones do, so the terminal keeps a usable grid.
- **Lazy preview vendor bundles** (`7309b53`). Viewer.js, Plyr, and json-viewer load on first preview open instead of every page load (one cached inject per bundle); PDF.js was already on-demand. A Playwright spec pins zero eager fetches and single fetch on reopen.

### Fixed
- **Quick-commands paste accepts what copy produces** (`2e49f97`). The cmds split taught the server three prefixes but the client's paste gate still demanded legacy `PHICMDS:`; `_doImportConfig` now takes the server's full prefix set.
- **Add-server picker / rail menu close crash** (`f978baf`). The `closed` handlers read `webContents` off the destroyed window; the WebContents is now captured at creation. Pinned by tests that fail on the old code.
- **Ignored dirs list fully, not just markdown** (`c23e53d`). Browsing into an ignored dir (temp/, build/) shows everything — png, pdf, everything — instead of only `.md` files. Root-level gitignore filtering is unchanged.
- **Terminal correctness batch** (`c666144`, `e307282`, `a6a2325`). Architect block (watermarks, UTF-8, resize retry, callback guard), stale gate-waiters dissolve instead of double-patching, dead-tab callbacks release drain waiters.

## v0.20.6 — 2026-09-14

### Added
- **Recording hash-cache negotiation** (`19ff0b3`). Reconnects declare cached recording chunks (`have=start:end:hash`); the server skips verified prefixes and answers 204 when the client already holds the range. Stateless per request, FNV-1a/64 pinned identical in Go and JS.
- **Mobile-only scrollback setting** (`0cce971`). `mobile_scrollback_rows` shrinks xterm history under the fast-mode gate only (0 = full, server-clamped 500–10000, new tabs). Desktop keeps the full 10000 rows unconditionally.
- **Write-sweep harness** (`9f35547`, dormant unless `PHI_SWEEP=1`). Headless-xterm throughput per payload shape and batch framing, with a byte-identical-rows corruption guard.

### Fixed
- **Full live scrollback restored** (`9c82b4b`, `72bdd97`). The 512-row cap hid history behind an overlay; scroll-up shows the full 10000-row buffer again and the sidecar pipeline is removed. Open-path speed comes from the hot-v1 live-only attach plus checkpoint bootstrap, not truncation.
- **Bootstrap and gap races** (`0e43cea`, `c712f7f`, `70c0731`, `5b183c8`). Ordered delta-before-live release, stale-socket guards, overlapping bootstraps converge on the newest generation, small live gaps heal instead of dropping.
- **Same-dims fits are free** (`72bdd97`, `cca70da`, `4f27c17`). Unchanged geometry skips reflow, scroll capture, and timers; fresh sockets still get one backend size sync.
- **Write pump cannot brick** (`dc0ba3b`). A flood-throwing xterm write drops its batch instead of stalling the pump.
- **Epoch safety for JSON clients** (`4fbc90c`, `f3d6fb5`). Epochs stay inside the double-safe integer range; malformed attach heads redial (`0256cc1`).
- **Compression pinned on** (`0cce971`). The production upgrader keeps `EnableCompression`; no benchmark gets a vote on the wire format.

## v0.20.5 — 2026-09-13

### Fixed
- **Terminal-first layout on constrained screens** (`096cd30`, `e6dd6e3`). Sessions yields into a drawer below 1024px and Diff below 1280px; docked columns are each capped at 25vw. Terminal font size is now a preferred reading scale resolved from FitAddon's measured grid instead of phone/desktop buckets, so tablets and narrow windows keep a usable column count. Old Chromium falls back to `innerHeight` when `visualViewport` is absent or stale, so the input bar can no longer be cut off.
- **File tree folder clicks rebuild-free** (`4832c04`). Expanding a folder fetches only that directory and inserts its rows in place; collapsing is pure DOM removal with no fetch. Re-entering the tab swaps new content in without a Loading flash.
- **Desktop Config popout closes its window** (`6ed9edf`). The standalone Config close button used to unmount its only overlay, leaving a black child window; it now closes the owning native popup.
- **Desktop foregrounding & tray fallback** (`7b140ec`, `c83036b`, `cf96d3c`). Unconditional foregrounding on launch, guarded `setZoomMode`, unpacked tray assets, plus regression tests.

## v0.20.4 — 2026-09-13

### Added
- **File tree right-click context menu & Open in Explorer** (`df08d61`). Right-clicking files in the Files tab now opens the context menu instead of immediately launching Explorer. Added "Open in Explorer" directly below "Preview", allowing users to reveal the file or directory on desktop hosts.
- **Claude Code CLI themes** (`37234d8`). 22 matching themes for the Claude Code CLI (`bonus/claude_themes/`) mirroring all Phi accent colours.
- **Opt-in Agy terminal ANSI theme harmonisation** (`433d98d`). Configurable option (`agy_theme_ansi`) to harmonise Google Antigravity terminal colours with Phi's active accent.
- **macOS tab navigation shortcuts** (`47becd0`). Support for Cmd+1..9 and Option+1..9 tab switching on macOS.
- **Desktop fullscreen & zoom** (`26e40a4`, `8367a1a`, `e9d50d7`). Persisted global content zoom (Ctrl/Cmd+=, -, 0), View > Toggle Full Screen menu, and macOS Ctrl+Cmd+F fullscreen shortcut.

### Fixed
- **Auth derive performance & UX** (`984679b`, `20ea43b`, `e41050b`). Native WebCrypto PBKDF2 verifier derivation for instant sign-in, progress indicators on slow pure-JS fallbacks, and streamlined 'Signing in' state.
- **Mobile layout geometry** (`85666d3`, `faca3ae`). Separated input modality from layout geometry and ensured opaque sidebar fallback when fast mode disables blur.
- **PTY lifecycle cleanup** (`52371af`). `ListActive` cleanly skips dead-in-place corpses.

## v0.20.3 — 2026-09-12

(Same content as the never-published v0.20.2 attempt; the v0.20.2 release
run failed on GoReleaser's dirty-tree check and no artifacts were
published, so the release number moved to v0.20.3.)

### Added
- **File-tree inline preview** (`a20381a`, `da53759`, `5f86077`, `5e8d052`). Click `⋯` on a file-tree entry → "Preview" opens the file in the existing markdown modal. Image (PNG/JPG/GIF/WebP/SVG/AVIF/BMP/ICO) via vendored **Viewer.js 1.13.0** with zoom/pan/touch/fullscreen. Video (MP4/WebM/MOV/M4V/OGV/MKV) and audio (MP3/M4A/OGG/WAV/FLAC/Opus) via vendored **Plyr 3.8.4** with full controls. PDF via vendored **pdfjs-dist 5.4.149** (wrapper.html → PDFViewer UI + worker, 194 vendored files including CJK cmaps, standard Type 1 fonts, JBIG2/JPEG2000 image decoders). Markdown via existing marked+DOMPurify. Code (40+ languages) via existing hljs. JSON via vendored **@alenaksu/json-viewer 2.1.2** (collapsible/filterable tree). Text/log/csv via `<pre>`. Everything else (zip, exe, archives) → Download button. Lifecycle: every viewer returns `{dispose()}`; closeModal and replacement both dispose so Plyr audio context and Viewer.js back-references release cleanly.
- **`/api/file/asset`** server endpoint (`da53759`). Cwd-relative resolver mirroring handleFSList's gate (EvalSymlinks + HasPrefix containment); http.ServeFile provides Range/HEAD/If-Modified-Since for video scrubbing and large-image lazy-load. Active-content extensions (HTML/JS/CSS/XML/XSLT/WASM/MHT) forced to `text/plain` + `Content-Disposition: attachment` so the browser never renders them as same-origin active documents — safe-representation allowlist, not executable blocklist.

### Fixed
- **`/static/.mjs` MIME override** (`5e8d052`). Windows `mime.TypeByExtension` returns `text/plain; charset=utf-8` for `.mjs`, which Chromium refuses to load as an ES module. mimeOverride forces `text/javascript; charset=utf-8` for `.mjs` and `application/wasm` for `.wasm` regardless of platform. Identity-encoding fix: serveStatic's identity path now pre-sets Content-Type so the override reaches the browser (FileServer would otherwise re-detect). `.mjs` added to compressibleStaticExts (gzip ~70%).
- **Plyr CDN URL** (`a20381a`). blankVideo config points at the vendored `web/vendor/plyr/blank.mp4` so the player never reaches `cdn.plyr.io`.

## v0.21.0 — 2026-09-02

### Added
- **Desktop Low Memory Mode — 1-tab aggro** (`bd19d72`, `26c70ac`, `1745a4a`). Tray checkbox `Low memory mode (1 tab)` (default off, auto-on when `<10GB` RAM on fresh store). Keeps only active `WebContentsView` alive, `hibernateInactive()` destroys all others (`12→7` PIDs, `2230→1023 MB` for 1 open; stays flat when opening a bunch). Live toggle + every `active-changed` re-hibernates, `mostRecent` fallback keeps correct tab.

### Fixed
- **Desktop cold-render for inactive terminals** (`web/cold-render.js`). Inactive tabs release `xterm`/`WebGL`/`fit` but keep `PTY`/`WS` + draft + `writeBuffer` (`_coldPending`), rebuild via `_buildXterm` + replay `2k` lines on activate. `earlyOutInactive` shared helper for `diff`/`markdown` non-terminals.
- **Obsidian blank for reloads** (`45002aa`). `WebContentsView.setBackgroundColor('#08080a')` on profile + rail views so `loadURL`/`did-finish-load` doesn't flash white for 1 frame. `BrowserWindow` already `#08080a`.
- **Desktop never mobile** (`4f14428`). Bottom bar (`#presets-container` + `.input-actions`) was stuck in `768px` mobile mode inside `?desktop=1` views (hidden width `0` at hibernate). `isMobile = !isDesktop && innerWidth<=768` + `window resize` listener clears `--vv-height`.
- **Electron 43.4.1 → 44.1.1** (`bd19d72`).

## v0.20.1 — 2026-08-31

### Fixed
- **Desktop access-auth silent recovery & TBAR synchronization** (`fb9f2797`, `c6bd058e`, `7b961f98`). Resolved an unlock modal race condition on password-protected remote origins where the desktop host Node process hit `401 Unauthorized` while the body view was already authenticated via `localStorage`. `DesktopHost` now automatically recovers stored PBKDF2 verifiers (`phi_access_credential_v1`) from the body view, silently authenticates its own session, clears pending unlock states, and keeps the TBAR (`hostname`, `workspaces`, active project, and theme accent) synchronized across launches and profile switches without redundant password prompts.
- **`webContents.isDestroyed()` lifecycle null-guards** (`b8b3897f`). Protected all `isDestroyed()` accesses across `pollCpu`, `ProfileViewManager`, `observeProfileIdentity`, `pushRailState`, and IPC handlers against transient `undefined` views during view lifecycle transitions.
- **Cross-window configuration broadcast channel** (`af241913`). Real-time synchronization of theme, font, and appearance settings across popouts and standalone configuration windows.

## v0.20.0 — 2026-08-31

### Added
- **Pi RPC UX polish — statusline, presets, thinking, themes, compact** (`7e8b5891`..`e067c743`). Statusline moved above input (one-line terminal-bg, preset-sized `11px`→`12px`), presets `Compact · Clear · [Show/Hide thinking] · Cmds · Models · Thinking`, collapsible `Thinking...` with dots + `var(--line-height)` margin + global toggle, `1ch` border moved to `.review-chat-wrapper` wrapper only, F5 persistence via `phi_pi_rpc_tabs` localStorage, exact per-theme pi colors (22 `data-theme-color` palettes `amber`→`white` via `--accent*` sweep, `web/style.css:9998-11517`), robust compact keep (dimmed old + `— Compacted N→K —` divider + summary, dedup by `id` not text, lazy file on-demand from session `jsonl` for new incognito, window math `combinedLength`/`getNewestStart`).
- **VS Code themes for all 22 phi accents** (`91866179`, `0ad53939`, `40196804`). Bonus themes under `bonus/vscode_themes/`, rail diamond preserves per-server accent.
- **Signed optional desktop pet overlay** (`7366e2a2`, `8d84c833`, `d565f348`). Vendored `dsh-pet` assets + ed25519-signed `phi-pet-*.tar.gz` attached to release.

### Fixed
- **Kanban tab icon now white, matches any accent** (`f4b33f1c`, `9d5ccaa3`). Was fixed purple `kanban.png`; now `brightness(0) invert(1)` so it stays neutral against green/amber/etc.
- **Markdown single-file paste works on insecure http (Linux)** (`2cd71210`). `navigator.clipboard.readText()` is blocked on plain `http://` LAN; now falls back to a user-gesture paste capture modal (`_readClipboardViaUserPaste`) that reads `clipboardData.getData('text')` from `paste` event, preserving the `# rel/path.md` header contract. Updated `test-js/markdownPasteFromClipboard.test.js` (15 tests).
- **Markdown watcher, reconnect, pty, and config pill fixes** (`n0mad-awx/#11`, `80028d0`, `e643bc8`, `6553d14`, `b95700a`, `d0a18ad`). fsnotify debounced per-dir, silent refresh on same cwd, attention toast “Go to tab”, reconnect exponential backoff, WebGL fallback, `/model` picker routing, etc. (see v0.15.x range).
- **Lint: vendored Pi vars exempted from kebab-case** (`d3aa4579`). `stylelint-disable custom-property-pattern` around theme sweep and `--thinkingText`/`--panelAlt`.

### Changed
- **Tab bulk actions → icon-only, shortcuts documented** (`ef7624e1`, `947dede1`).
- **Terminal pi-rpc border + font** (`0ff770aa`..`83f0e6d2`). Exact terminal metrics (`applyTerminalFont`), `1ch` inset shadow, `pre/code` inherit.

## v0.19.2 — 2026-08-13

### Added
- **Desktop F5 page refresh** (`7d81bb7`). Pressing F5 (or Ctrl+F5 / Shift+F5 for force reload) now reloads the active desktop view, popups, and main window.
- **Window-focus auto-reconnect** (`7f4db12`). Focusing the Phi window or clicking into Phi Desktop immediately revives dead terminal sessions without waiting for retry timers.

### Fixed
- **Popout theme & typography fidelity** (`87a1dea`). Unified `ACCENT_COLORS` into `web/theme.js` and extracted `web/prepaint.js` across `index.html`, `md.html`, and `config.html`, fixing font loading and purple color flashes in markdown popout windows.

## v0.19.1 — 2026-08-12

### Fixed
- **Active server rail highlight** (`e2d681c`). Hovering another server no
  longer demotes the currently selected server's highlight.
- **Desktop runtime assets** (`e2d681c`). `phi-client` installers now package the icons,
  tray assets, and alarm sound required at runtime.

## v0.19.0 — 2026-08-12

### Added
- **Electron desktop client for Phi** (`2240b34`). A native Windows, macOS,
  and Linux client with a Discord-style server rail, retained per-server
  views, native window controls, tray integration, deep-link routing, protocol
  registration, global shortcuts, taskbar state, notifications, and the same
  vendored Phi header as the browser.
- **Protected-server desktop login** (`00ee611`). The desktop unlocks an
  access-protected body view with a one-time challenge/proof flow. The
  password and verifier stay in the host process; the body receives only its
  own same-origin session, with persisted credentials protected by the OS
  keychain.
- **Desktop release packages** (`6136bff`). Release CI builds separate
  Windows, Linux, and macOS installers and attaches them to the GitHub Release
  as `phi-client` artifacts.
- **Desktop interaction parity** (`14c7f7f`, `da688ff`). Plain F11 works on
  every desktop-owned surface, and the main header follows the selected
  server's workspace without stale cross-server repaints.

### Fixed
- **Server rail accent feedback** (`e65f02a`). Hover now gives every saved
  server its own faint accent treatment while the add button remains neutral.

## v0.18.1 — 2026-08-06

### Added
- **Optional `claude --dangerously-skip-permissions` flag** (`08b0413`). Mirrors
  the existing `pi --offline` opt-in: a per-coder boolean in `~/.phi/config.json`
  (`claude_dangerously_skip_permissions`, default `false`) that, when set, makes
  the next claude spawn pass `--dangerously-skip-permissions`. Scoped to claude
  because the flag is claude's own and other coders would reject it. Applies at
  exec time, so an already-running claude tab is unaffected. Surface is a new
  settings row in the Behavior group, **"Start Claude with
  --dangerously-skip-permissions (new tabs only)"**, that POSTs to
  `/api/config/claude-dangerously-skip-permissions`. `buildCoderArgs` gained a
  sixth parameter; the existing `pi --offline` plumbing was not touched. New
  tests pin off-by-default, scope-to-claude, no-registry-mutation, coexistence
  with `--resume`, save/load round-trip, and independence from the `--offline`
  flag (turning claude on does not leak `--offline` onto a claude spawn, and
  vice versa).

- **Paste clipboard text into a new markdown file** (`994ee2b`). A new
  **📋 Paste** button in the markdown tab's manage row reads plain text from
  the OS clipboard via `navigator.clipboard.readText()` and opens a modal that
  lets the user name the new file (default `pasted-YYYY-MM-DD-HHmmss.md` in
  local time) and pick a target markdown directory. When the browser blocks the
  clipboard read (insecure context, missing API, permission denied) the modal
  opens with an empty editable textarea and a contextual hint, so the user can
  paste by hand. The static modal markup reuses the generic
  `.modal-overlay / .modal-content / .modal-body / .modal-footer` classes, so
  it inherits the 2026-07-27 mobile-keyboard-aware fixes automatically — the
  Save button stays pinned above the on-screen keyboard on iOS without any new
  CSS in the `@media` block. The manage row gets `flex-wrap: wrap` so four
  buttons (Export, Import, Paste, Add Dir) fit on narrow sidebars. 409
  responses transition Save → Overwrite without closing the modal; editing the
  filename resets the conflict state so the user can change the name and try
  again without an overwrite. Every `focus()` call uses `{ preventScroll: true }`
  per the scroll-contract rule. 16 new test cases in
  `test-js/markdownPasteFromClipboard.test.js`.

### Dev tooling
- **Replaced the hand-rolled `pkg/lint` CSS/HTML linter with stylelint +
  html-validate.** The 581-LOC Go linter (brace-balance check plus a
  `media-too-large` size heuristic) is gone; `.stylelintrc.js` and
  `.htmlvalidate.js` extend `stylelint-config-standard` /
  `html-validate:recommended`, with every default-fighting rule disabled and
  justified inline against the real files' conventions (legacy `rgba()`
  color notation, BEM `--modifier` classes, inline `style=` attributes, and
  so on). Both run via `pnpm run lint:web`, wired into the advisory
  pre-commit hook (`web/style.css`, `web/index.html`, `web/md.html`) and
  into CI's `test-ts` job on every push/PR — restoring the enforced
  guarantee the old `go test ./pkg/lint` gave. Caught and fixed along the
  way: a duplicate `box-shadow` declaration and an invalid `group: hover`
  property in `web/style.css`; two missing `aria-label`s on `<aside>` panels
  and one unescaped `&` in `web/index.html`. One capability is lost with no
  replacement: the old heuristic flagged an `@media` block whose closing
  brace lands hundreds of lines later than expected while still
  brace-balanced (e.g. `@media block opened at line 3487 spans 620 lines —
  suspiciously large`); neither stylelint nor html-validate has an
  equivalent check. The largest legitimate `@media` block in the file today
  is 428 lines, for scale.

## v0.18.0 — 2026-08-02

### Added
- **Release binaries ship precompressed, minified web assets** (`40a2cc3`). Release
  builds (`-tags=embedassets`) embed a build-time mirror of `web/`: first-party
  JS/CSS minified with esbuild (per-file, module graph untouched; `vendor/` stays
  upstream-minified), then brotli-q11 compressed where it shrinks, decompressed once
  at startup (~10 ms) into an in-memory tree. The runtime brotli encoder from
  v0.17.0 never runs in release — clients get the build-time q11 bytes verbatim, so
  the ~200 ms first-hit encode spikes are gone. Measured: binary 15.24 → 13.53 MB
  (−1.71 MB); `app.js` travels 108 KB → 11.2 KB; the four heaviest assets 694 KB →
  64 KB of wire (~11×). Dev builds are untouched — `go run .` still embeds raw
  `web/` with no generator step and vite serves readable sources; the dev-only lazy
  encoder drops q11 → q6 (~60× faster encodes, bodies ~12% larger). ETags stay
  derived from the bytes actually served; `serveStatic` is one code path in both
  modes, and CI now smoke-tests the tagged build.

### Fixed
- **Control keys are forwarded to the PTY when the terminal is focused in
  non-direct mode** (`b8eebd0`).

## v0.17.0 — 2026-08-02

### Added
- **The web UI now caches and compresses its assets** (`94644ec`). Embedded assets
  shipped with no validators at all — `embed.FS` reports zero mod-times, so responses
  carried neither `Last-Modified` nor `ETag` and every page load re-downloaded ~2 MB.
  Each asset now gets a startup-computed strong ETag with `Cache-Control: no-cache`,
  so a warm reload revalidates instead of refetching: measured live, 716 KB of content
  arrives over 10.5 KB of wire (~300 bytes per asset). Responses also negotiate gzip
  or brotli per `Accept-Encoding`, compressed once per process and cached in memory —
  cold-load text drops ~74% (`xterm.js` 283→55 KB, `style.css` 200→31 KB over brotli)
  and the 152 KB bell chime travels at 49–70 KB. woff2 fonts (already brotli inside)
  and images are served as-is. Brotli only reaches Chromium-on-localhost and
  TLS-proxied clients; plain-HTTP LAN browsers negotiate the gzip floor. New
  `compression_enabled` setting (default on, config-file only) hands compression to a
  reverse proxy like nginx or varnish; ETags stay on either way. The trade-offs, plainly:
  the brotli library adds ~1.05 MB to the binary, partially offset by relocating the
  425 KB vikunja swagger test fixture out of the embedded tree (net +646 KB), and the
  "session done" chime now reuses one `Audio` object instead of constructing a fresh
  one (and a fresh 152 KB fetch) per chime. `help.md`/`changelog.md` fetches drop
  their `cache: 'no-store'` and revalidate like everything else.

### Fixed
- **`go test -race` no longer flakes on a leaked sync debounce timer** (`a2b7cfb`).
  `TriggerSaveSyncStore`'s 500 ms `time.AfterFunc` resolved the store path when it
  fired, reading `testSyncPath` while a later test rewrote it — roughly one full-suite
  run in three failed on whatever test happened to be running at the time. The timer
  now captures its path at schedule time; debounce semantics are unchanged.

## v0.16.2 — 2026-08-01

### Changed
- **The UI stops animating when nothing is happening** (`392f797`). The always-on animations cost about 1.4 cores on the idle screen and 0.7 in normal use, to produce motion that could not actually be seen. Measured by ablation on the real shell, as % of one core against a 10.7% floor: idle screen 146; with `backdrop-filter` disabled but animations kept 135; with animations disabled but `backdrop-filter` kept 11. Individually, the brand at `cpu-critical` 98, at `cpu-moderate` 70, the activity blink 35, the input focus glow 12. Afterwards: idle 11.8, typical use 10.9, critical load 11.2 — non-fast mode is now within noise of fast mode.

  Static shadows are free; animating them is billed every 16.7ms forever. So each CPU tier's glow is baked in from the peak of the keyframes it replaces — the brand now sits at full intensity rather than averaging toward the trough — and motion is kept only where it carries information: a finite burst when the tier changes, a one-shot wake when the activity indicator lights up. Both stop by themselves. The activity blink expressed roughly 1.2 changes a second but was billed 60 times a second; the glyph already swaps between a bar and a dash, so the wake plays once. The chromatic split, nuclear glow, hieroglyph registers, torchlight and empty-logo glow are all unchanged, and every spinner tied to real work still spins.

  This also removes a perverse incentive: `cpu-critical` previously cost the most CPU exactly when the machine was already under critical load.

### Fixed
- **Correction to the v0.16.0 entry below.** It claimed the idle CPU burn came from the header's `backdrop-filter` being recomputed, and credited compositor promotion with taking 100.5% down to 30.3%. That diagnosis was wrong. Ablation puts the blur at ~8% of the cost and the animations at ~99%, and on a blank page with no blur anywhere a single opacity animation on a 24px square still costs ~2.4ms per frame — twenty squares cost ~2.9ms. The charge is per frame for having any animation running at all, not per pixel and not for the blur. The promotion shipped in v0.16.0 measured as nothing, and its `will-change` hints are now scoped to the finite bursts that actually animate transform. The 30.3% figure was measured against a different implementation than the one released.

## v0.16.1 — 2026-08-01

### Added
- **Option to start pi with `--offline`** (`319d851`). New `pi_offline` setting under Settings ▸ Behaviour, off by default so existing configs are unchanged. When on, the pi coder is spawned with `--offline` to skip its startup network calls — useful on airgapped or metered hosts. Scoped to pi, since the flag is pi's own and other coders would reject it, and applied at spawn, so it affects new tabs rather than a running session.

### Fixed
- **npm publish no longer fails on the pnpm pin** (`9e48b54`). `setup-node`'s dependency cache is on by default; it read the repo's `packageManager: pnpm` and shelled out to pnpm, which the publish job does not install. That job only publishes the `npm/` wrapper and installs nothing, so the cache is now disabled there. The v0.16.0 release hit this after goreleaser had already cut the GitHub release, leaving npm a version behind until it was re-cut.

### Internal
- **Coder argv assembly extracted to `buildCoderArgs`** (`319d851`). It also copies the registry's `Args` slice instead of appending onto it. `coders.Registry` is process-wide, and the previous `append(c.Args, ...)` was safe only because those slices are zero-length — giving any coder default args would have leaked flags between spawns.

## v0.16.0 — 2026-08-01

### Added
- **Markdown files can pop out into their own window** (`ecf3d65`). "Open in new window" on the markdown list's context menu opens the file in a standalone popup (`web/md.html`) so the main UI stays free while you read. The popup shares the session cookie, live-refreshes when the file changes on disk — via a new listen-only `/ws/md-events` WebSocket that carries the existing fswatch broadcast — reconnects after a dropped connection, and preserves scroll position across refreshes.
- **Local images referenced by markdown now render** (`ecf3d65`). `![x](./img.png)` never worked: relative srcs resolved against the page URL and no endpoint served image bytes. A new `/api/markdown/asset` endpoint serves png/jpg/jpeg/gif/webp/svg confined to the workspace roots (symlinks resolved, direct navigation neutered with `script-src 'none'`), and the client rewrites relative image srcs against the markdown file's directory. Modal and popup both benefit.

### Fixed
- **Markdown rendered unsanitized HTML** (`ecf3d65`). Three call sites fed `marked.parse()` output straight into `innerHTML`, so a `<script>` tag or `onerror` attribute in any .md file or agent chat message executed with the page's session. All markdown-derived HTML now flows through one shared DOMPurify helper. The fswatcher also fires on in-place writes now, so external edits refresh the panel and popup reliably.

### Internal
> **Correction (v0.16.2):** the performance note that shipped with this release
> attributed the idle CPU cost to the header's `backdrop-filter` recompute and
> credited compositor promotion with a 3.3x win. Later measurement showed the
> blur was ~8% of the cost and the animations ~99%, and that the promotion
> changed nothing outside noise. See the v0.16.2 entry.

- **JS tooling moved from npm to pnpm** (`6d701d4`). `package-lock.json` is replaced by `pnpm-lock.yaml`, `packageManager` pins `pnpm@11.18.0`, and CI plus `.githooks/pre-commit` invoke pnpm. Contributors need pnpm on PATH — `npm i -g pnpm@11.18.0` works without admin rights, where `corepack enable` may not.

## v0.15.6 — 2026-08-01

### Added
- **Fast mode** (`e8f2d8a`). A setting that disables the idle-capable infinite animations and the always-visible backdrop blurs. Coarse by design — any single running animation is enough to keep the 60fps repaint pipeline alive.

### Changed
- **Idle UI animations no longer force the header blur to recompute** (`928f3b1`, `f9948f1`). `.app-header` carries `backdrop-filter: blur(20px) saturate(180%)`, and the brand, the terminal activity indicator and the logo glow all animate inside it. Without their own compositor layer each repaint dirtied the header layer and re-ran that blur for the whole strip, 60 times a second. Measured on one core: animations off 5.3%, breath + blink 100.5%, the same two with their own layer 30.3%. A pure opacity blink cost 121.3% on its own — as much as a text-shadow breath — which is the tell that the cost was the backdrop-filter recompute rather than the property being animated. Every animating descendant of the header is now promoted; promoting only some of them buys nothing. The layers are released under fast mode and `prefers-reduced-motion`, so none is parked while nothing animates. No visual change.

## v0.15.5 — 2026-08-01

### Changed
- **Fonts and coder logos are vendored; phi no longer contacts a CDN** (`d20391b`). Two remote asset references were shipping: Google Fonts for Inter and JetBrains Mono, and `google.com/s2/favicons` for all six coder logos. Both were hard dependencies on the public internet for something the UI needs to render — on a LAN-only or airgapped install you got fallback fonts and broken logos — and both disclosed every page load to Google. The fonts are now 13 local woff2 files (320K) generated from the css2 response with every gstatic URL rewritten; all unicode subsets are kept, because the greek subset renders the activity indicator's Φ/ϕ glyphs in the UI font. `//go:embed all:web` picks the new directories up automatically, and the binary serves them with correct content types. `test-js/noExternalAssets.test.js` fails the build if a reference to any known asset CDN reappears.

## v0.15.4 — 2026-08-01

### Fixed
- **macOS `.local` suffix no longer shows in the UI** (`cfd32dc`). macOS reports its hostname with the mDNS/Bonjour suffix attached, so the sidebar header, the empty state, the browser title and Settings ▸ About all read `studio.local` — the last of those uppercased into a shouty `.LOCAL`. phi labels a single machine, so the suffix carries no information. Display only: the raw hostname is unchanged everywhere it identifies the host. Case-insensitive, handles the fully-qualified trailing dot (`studio.local.`), strips only a trailing segment (`local.example.com` and `host.localdomain` are left alone), and never reduces a hostname to an empty string.

## v0.15.3 — 2026-07-31

Patch batch covering every commit since v0.15.2: three contributed features, a Kanban reliability pass, and four fixes found while testing.

### Added
- **Automatic browser reconnects** (`80028d0`, #16). The active tab revives on visibility return, network restore, and bfcache restore, with full-jitter exponential backoff (20s cap, 10 attempts). `auto_reconnect` defaults to `visible` and has a Settings toggle. Kanban and review panes are excluded — they have no PTY to redial.
- **File tree panel with per-coder `@path` insertion** (`90422b9`, #18). Browse the workspace and insert a path into the active coder's input, honouring `.gitignore`.
- **`Insert @path` in the markdown panel** (`d0a18ad`, #17). Context-menu action mirroring the same insertion behaviour.

### Changed
- **Kanban edits no longer reload the board** (`2ef4e85`, `aebc6a6`). Renames, priority, due dates, done toggles, deletes and subtask changes repaint the card or roll-up they touched; the board stays on screen and keeps its scroll position and active filter. Full reloads remain for first paint, project switches, and bucket changes, which are structural. A rejected write rolls back and re-reads the task, so the cache cannot keep a value the server refused — task writes send the whole object, so a stale cached field would otherwise be persisted by the next save.
- **Stats is board-wide, not feature-only** (`3a370c9`). The view was gated on feature parents, so a board of plain tasks showed an empty state and no charts. Every metric and chart now covers all tasks: completion, velocity, forecast, and filed-vs-done flow. Features remain as one secondary card, omitted when the board has none.

### Fixed
- **Kanban task creation on a fresh origin** (`44a9032`). Quick-add read the project id straight from `localStorage`, which is per-origin; on a host where the project dropdown had never been touched the key was absent, so the request went to the literal path `/projects/NaN/tasks` and Vikunja answered an opaque `400 Invalid model provided`. It now uses the resolved project id, and unresolved ids are refused before reaching the network.
- **Expired Kanban sessions recover themselves** (`1be0324`). Vikunja's JWT expires while the board sits open. Only board load recovered, via the saved-vault login, so the board returned but the next click — opening a description, saving, dragging — died with `Session expired`. Re-authentication now happens per request, with one shared login for parallel failures and a single retry.
- **Reconnect refreshes the terminal instead of stacking artefacts** (`e643bc8`). The server replays its whole ring buffer on every attach, so a reconnect appended a second copy of the scrollback. It now resets on the first replayed byte. The `[Connection lost]` / `[Reconnected]` buffer writes are gone — the overlay, banner and toast already report it without leaving permanent scrollback.
- **Terminal recovers from a lost WebGL context** (`6553d14`). The renderer was only guarded against failing to construct; a context lost at runtime left the addon drawing into a dead GL context, rendering garbage that never recovered. Most visible on mobile, where GPUs drop contexts under memory pressure. Disposing falls back to the DOM renderer.
- **Ctrl-C shuts the server down promptly** (`702d2a4`). Interactive shutdown waited up to 10s for PTYs and a further 15s to drain HTTP; a comment claimed a tty was unaffected, but that only ever applied to the drain delay. With a terminal attached both graces are now 1s. Separately, `Manager.Shutdown` documented a SIGKILL escalation for children that ignore SIGTERM and never performed one, so those children were orphaned when the process exited — it now escalates for real, which is what makes the shorter grace safe. `PHI_SHUTDOWN_PTY_GRACE` and `PHI_SHUTDOWN_GRACE` still override, and non-tty (k8s, systemd) shutdown keeps the original 5s/15s.
- **Auto-reconnect no longer flaps** (`c984174`). `reconnectAttempts` was cleared in the socket's `onopen` handler, so a connection that opened and immediately died counted as a success and the counter could never climb past 1. The exponential backoff therefore never engaged and the 10-attempt cap was unreachable, leaving a flapping pane redialling forever at roughly half-second intervals — which presents as constant disconnects during active use. The reset now runs from a 5s stability timer that is cancelled if the socket dies first, and every redial has a 1s floor (full jitter alone could return near-zero).
- **Websocket teardowns say why** (`dd9077c`). Both `WritePump` exits discarded the error, so a dropped socket and a clean client close produced identical output: nothing. Write failures now log the error, frame size, queue depth, and whether the `writeWait` deadline was what fired.
- **pi model selection commits the identifier, not the autocomplete's pick** (`d1a34ee`). Typing `/model` opens pi-tui's command autocomplete, which consumes Enter to accept its own highlighted entry. The sequence is now `/model <id>` → pause → Esc → pause → Enter: Esc dismisses the dropdown so the Enter commits the typed line. Three sends instead of four, 400ms instead of 600ms.
- **File-tree path guard is consistent across platforms** (`b95700a`). `filepath.IsAbs("/etc")` is false on Windows, where an absolute path needs a drive letter or UNC prefix, so the traversal guard did not fire there. Containment still held, so this was guard consistency rather than an escape.

### Tests
- `test-js/vikunjaRequestContract.test.js` (new) — validates every Kanban mutation against the vendored Vikunja swagger: path, method, body fields and types, plus unresolved ids. Derives the mutation surface from the code, so a new call site without a contract case fails the build.
- `test-js/kanbanIncremental.test.js` (new) — card and roll-up patching, delegated actions surviving a repaint, optimistic rollback, and refresh preserving scroll and filter.
- `test-js/kanbanReauth.test.js`, `test-js/reconnectReplay.test.js` (new) — session recovery and replay handling.
- `pkg/pty/manager_test.go` — `TestManagerShutdown_GracefulTerminatesAndCleansUp` polls for the asynchronous cleanup instead of asserting the instant `Shutdown` returns; it was failing CI intermittently at exactly the 4s bound (`ab846bf`).

## v0.15.2 — 2026-07-31

Patch bump for current Pi and Claude model-switch behavior.

### Changed
- **Pi saved-model picker** (`0e18ebc`). Model selection now follows Pi's current four-step interaction: `/model`, Enter, identifier, Enter, with a short pause between each state transition.
- **Claude model presets** (`f16aa57`). New configurations start with the compact aliases `fable`, `opus`, `sonnet`, and `haiku`.
- **Claude cache-warning confirmation** (`f16aa57`). After a Claude model command, Phi waits briefly and sends a final Enter to dismiss the CLI's model-switch cache warning. The delayed input stays pinned to the tab selected at click time.
+
### Tests
- `test-js/sendSlashCommand.test.js` — Pi picker ordering and Claude warning-confirmation routing, including cross-tab protection.
- `main_test.go` — exact default Claude preset list.
+
+## v0.15.1 — 2026-07-26

Patch bump. Kanban gets three new capabilities and one rendering fix; the access-password UX gets one CSS-specificity fix.

### Added
- **Feature portfolio stats** (`51bf080`). Kanban panel now shows aggregate counts of phi-native features by status (Active / Completed / Backlog) and by priority, alongside the existing Vikunja columns. Uses the same hierarchy-fetch path that landed in v0.15.0; failures are additive — Vikunja columns still render even when the feature fetch fails.
- **Project health chart** (`8f06312`). A small inline SVG chart on the Kanban panel shows the breakdown of phi-native features (active vs completed vs backlog) plus per-priority counts. Pulls from the same feature cache. Empty projects show a clean "no features yet" placeholder rather than a broken chart.

### Fixed
- **Kanban shared-task HTML descriptions render as HTML, not escaped text** (`da6f818`). Vikunja tasks marked as shared have HTML descriptions intended to render inline; the previous code escaped them, which broke shared task formatting. Now renders with a sanitization pass (script tags / event handlers / javascript: URLs stripped) so shared content stays safe to render while preserving its intended formatting.
- **Access-password Confirm remove was rendering in big red despite `el.hidden = true`** (`fce0ef9`). The HTML `hidden` attribute applies via the user-agent stylesheet (`[hidden] { display: none }`), but `.btn { display: flex }` has higher specificity (author > user-agent) and won. Switched to phi's existing `.hidden` class convention (which uses `!important`) — the button now actually disappears. Regression net added.

### Tests
- `test-js/kanbanFeatures.test.js` — extended with portfolio stats cases (counts by status, by priority, empty-state placeholder).
- `test-js/kanbanHealth.test.js` (new) — chart render cases (active/completed/backlog slice, per-priority slice, empty placeholder, data update on project switch).
- `test-js/kanbanSharedDescription.test.js` (new) — HTML render path with sanitization: tags preserved, `<script>` stripped, `onerror=` stripped, `javascript:` URLs stripped.
- `test-js/settingsModal.test.js` — +1 case pinning the `.hidden`-class convention over the `[hidden]` attribute.

## v0.15.0 — 2026-07-26

Minor bump for two user-facing fixes that together make phi feel less like raw infrastructure: the access-password UX rework and a Kanban fetch bug that was silently dropping bucket state.

### Changed
- **Unlock prompt copy** (`003b881`). "Phi is locked" → "Sign in to Phi" + "Unlock" → "Sign in" + new subtitle "Enter your password to continue." Industry convention over emergency-speak.
- **Settings password section rebuild** (`003b881`). Single primary button ("Set password" / "Update password") properly sized with padding and `min-width: 140px`. New + Confirm fields with inline validation ("At least 8 characters." / "Passwords don't match."), error clears on input. State indicator is now a colored dot (gray off / accent-glow on) instead of a text badge. Remove password is a quiet text-link + two-step inline Confirm button — replaces `window.confirm()`. Session cookie authorizes the action server-side; no API change.
- **Toast copy**: "Access password saved" → "Password updated", "Access password disabled" → "Password removed".

### Fixed
- **Kanban board: cards lost bucket state when the project had subtasks** (`cdb529a`). Vikunja's `?expand=subtasks` query parameter changes how it responds on Kanban views — cards were coming back without the authoritative bucket assignment, which made the board render cards in the wrong column whenever any task in the project had children. Fix: fetch the board unexpanded (preserves bucket state) and fetch the project tasks separately for the hierarchy; merge only the `related_tasks` relation map onto each board card. Features remain additive — if the hierarchy fetch fails the board still renders, just without phi-native subtask indicators.

### Tests
- `test-js/accessAuth.test.js` updated for the new copy.
- `test-js/settingsModal.test.js` — +4 cases for the new flow: short-password blocked, mismatch blocked, typing clears error, two-step remove confirm.
- `test-js/kanbanFeatures.test.js` — +2 cases pinning the subtask-merge behavior: cards retain bucket state when project has subtasks, hierarchy-only failures fall back to the board without features.

697 vitest pass (was 692 at v0.14.4; +5: 4 settings flow + 1 kanban subtask).

## v0.14.4 — 2026-07-25

Patch batch covering every commit since the v0.14.3 tag. Two user-facing features (optional access password, kanban feature roll-ups), a kanban black-screen fix, and three input-routing refactors that close a long-standing cross-tab race.

### Added
- **Optional access password** (`9c538aa`). A new `auth.go` middleware gates the HTTP API and a per-tab WebSocket auth handshake gates live panes. When no password is configured, behavior is unchanged; when set, the browser prompts for it on first load and the session cookie keeps the user signed in. Password is stored as a salted hash (Argon2id via `pkg/vendor/noble-hashes`); the Settings modal exposes the controls. README updated with the safe-default-binding note.
- **Kanban feature roll-ups** (`522e805`). The Kanban panel now surfaces native phi task features alongside Vikunja items — a feature roll-up row appears at the top of every column showing the count of phi-native items in that bucket, clickable to filter. New `web-src/kanban-features.ts` module owns the roll-up logic; CSS adds the roll-up chip + collapsed/expanded states. Two new test files (`kanbanFeatures.test.js`, `vikunjaContract.test.js`) lock in the roll-up math and the Vikunja shape contract.

### Fixed
- **Kanban panel black screen on first click** (`929d938`). `KanbanManager.initTabContainer` used to overwrite `termContainer.className = 'term-container kanban-panel'`, which silently dropped the `.active` class that `createTab → switchTab` had just added. The kanban container's children rendered correctly but `.kanban-panel` without `.active` is `display:none`, so the panel showed only `--bg-base` (black on dark theme). Subsequent clicks hit `switchTab`'s `activePaneId === paneId` early-return, which never re-adds `.active` — the black screen was permanent until hard-refresh. Fixed via `container.classList.add('kanban-panel')` so `.active` survives.

### Changed
- **Slash-command input routing** (`3cd9f3a`, `29c414a`). Two new primitives on `TabManager`: `sendToTab(tabInfo, payload)` (thin wrapper over `sendInput` + scroll follow-up; does **not** re-resolve the active tab) and `sendSlashCommand(tabInfo, cmd)` (one atomic bracketed-paste write carrying both the slash command and Enter — replaces a 200ms split that re-resolved active tab in the delayed callback). Three sites collapsed to atomic: desktop coder presets (`terminal.js:4023`), mobile `renderSlashDropup` (`terminal.js:4155`), and the model dropup pi branch (`terminal.js:4454`). The opencode picker chain (4-send puppet sequence) keeps its timing but now also routes through `sendToTab`. Commit 1 carries the pinning + cross-tab regression test; commit 2 carries the atomic collapse + atomicity tests.
- **Pi model dropdown routed through the picker** (`de9562e`). The previous `/model <name>` exact-match relied on pi 0.81.x's `findExactModelReferenceMatch`, which is flaky: sometimes switches, sometimes opens the picker prefiltered, sometimes filters to nothing. Manual finger-typed `/model <name>⏎` exhibits the same flakiness; the picker (search + arrows + Enter) is reliable per user report. Defensive fix: route the model dropdown through pi's picker with a 3-step sequence (open / type filter / select), pinned to the click-time tab via `sendToTab`. ~900ms total instead of the previous single atomic write. Same shape as the opencode branch above.

### Tests
- **Frontend (vitest)** — 692 tests, +32 since v0.14.3:
  - `test-js/accessAuth.test.js` (new) — 11 cases: login flow, session persistence, expired-session re-prompt, websocket handshake, password hash round-trip.
  - `test-js/accessPasswordSave.test.js` (new) — 4 cases: settings modal save/clear, password validation.
  - `test-js/kanbanFeatures.test.js` (new) — 8 cases: feature roll-up counts, filter toggles, collapse/expand states.
  - `test-js/vikunjaContract.test.js` (new) — 1 case: Vikunja shape contract pinned.
  - `test-js/kanbanTabInteraction.test.js` (extended) — +3 BUG-5 cases: first-open `.active` preservation, second-open re-init, click-tab-element preserves `.active`.
  - `test-js/sendSlashCommand.test.js` (new) — 12 cases: atomic paste+Enter, picker-routing shape, cross-tab regression, WS-drop mid-chain, default-coder unchanged, non-paste-eligible preset unchanged.
- **Backend (Go)** — `auth_test.go` (new) — 9 cases: middleware allow/deny, hash round-trip, session cookie, websocket auth handshake.

## v0.14.3 — 2026-07-24

Patch batch of three PRs from `n0mad-awx` (Franklin He) since v0.14.2: a CI/release workflow fix that builds the frontend before GoReleaser, a customizable terminal font (size + curated family + local custom-font upload via IndexedDB), and a vendored-xterm scroll-sync fix for streaming output.

### Added
- **Customizable terminal font** (`#12`). `TerminalFontSize` config field (8–32, clamped server-side; 0 is the responsive-default sentinel), curated `Terminal font` dropdown in Settings mirroring the existing UI font control — six mono families (JetBrains Mono, Fira Code, Hack, Iosevka, Cascadia Code, Source Code Pro), all with starship/powerline glyph coverage. Pre-existing free-text `terminal_font_family` values survive via a `Current: …` option so custom configs aren't lost.
- **Custom font upload (local-only).** Drag-drop or pick a `.ttf`/`.otf`; the bytes stay in IndexedDB and are registered via `@font-face`; the family becomes available in both the UI-font and terminal-font dropdowns. Never sent to the server.
- **Appearance now persists to `localStorage` too** (browser-authoritative, survives a server `config.json` reset). An inline pre-paint script applies the saved values before the first paint, so there's no flash of unstyled content on reload. New `Reset` button in the settings modal clears the browser-side overrides.
- **CI: build UI before release.** `.github/workflows/release.yml` now runs `npm ci && npm run build:web` immediately before GoReleaser, so the embedded `web/` (via `//go:embed all:web`) reflects the current `web-src/*.ts` rather than whatever compiled JS happened to be committed. Keeps release artifacts authoritative.

### Fixed
- **Vendored xterm scroll desync during streaming** (`#13`). Two related bugs surfaced under sustained PTY output: (1) the DOM scroll area went stale so wheel-up jumped to a stale coordinate and wheel-down clamped before the real bottom; (2) the public `onScroll` was suppressed for user wheel/scrollbar input so the jump-to-bottom button and follow re-engagement never heard real user scrolls. Fix: sync the scroll area after each write batch; drive the button and follow state from the DOM `scroll` event in capture phase (rAF-coalesced); add a wheel-down escape hatch for a stale-clamped viewport.

### Dev tooling
- **Advisory pre-commit hook** at `.githooks/pre-commit`. Mirrors the CI frontend checks locally so drift, type errors, and syntax slips are caught at commit time instead of at push. Runs `node --check` on staged `web/*.js`, runs `typecheck + build:web` drift guard when `web-src/*.ts` changed, and `go test ./pkg/lint` when `web/style.css` or `web/index.html` changed. Enable once per clone: `git config core.hooksPath .githooks`. Bypass with `git commit --no-verify`. CI is still the enforced backstop.

### Tests
- **Frontend (vitest)** — 657 tests, +11 since v0.14.2:
  - `test-js/settingsModal.test.js` — font dropdown change handlers, font-size clamp on input.
  - `test-js/scrollSync.test.js` (new, `#13`) — 8 cases: DOM sync during streaming, `scroll` event capture + rAF coalesce, wheel-down escape hatch.
  - `test-js/terminalActivityChrome.test.js` — write-completion callback assertion updated for the new argument.
- **Backend (Go)** — `appearance_handlers_test.go` adds `terminal_font_size` to the persist-and-read round-trip.

## v0.14.2 — 2026-07-22

Patch batch covering everything shipped between the v0.14.1 tag and now: two PRs merged directly into main by the maintainer (`n0mad-awx/#10`, `n0mad-awx/#11`), the config-pill UX fixes, the sync-board "Clear all" button, the ctrl+shift+x chip strict-subset refactor, and the git-stderr-spam fix. The version button / index.html display version is bumped by this commit.

### Added
- **fsnotify-backed markdown watcher** (`n0mad-awx/#11` — landed between v0.14.1 and v0.14.2 as a direct merge). New `pkg/fswatch` — generic, reusable directory-watching infra (debounced per-dir callbacks, a 15s rearm ticker that arms directories created after boot, pluggable per-file `Filter`) over a real OS-level watcher (`fsnotify/fsnotify`). The markdown panel is its first consumer: it watches the resolved markdown dirs of every live pane's cwd with `ExtFilter(".md")`, and on a `.md` create/remove/rename the server broadcasts a new WS frame `0x07 md-changed {"dir"}` to every connected pane. The watch set is recomputed after markdown-dir config changes and new pane spawns.
- **Attention-toast "Go to tab" action** (`n0mad-awx/#10` — landed between v0.14.1 and v0.14.2 as a direct merge). The idle-attention toast (`Session X is waiting at a prompt.` / `completed execution.`) now carries a Go to tab action button that switches to the originating pane, mirroring what the OS-level notification onclick already does. Reuses the existing `showToast`.
- **Sync "Clear all" button.** New chip in the sync panel header (next to `Add`) that confirms, then DELETEs every key on the current coordinator sequentially. No bulk-delete endpoint exists in `pkg/phi-skills/phi-sync-board`; we iterate the listed keys. Sequential DELETEs keep the coordinator modest; each failure is logged + counted but doesn't abort the rest. Final toast: `Cleared N messages` on success, `Cleared; K deletes failed (see console)` on partial. New keys landing mid-drain (from another machine) intentionally survive to the next refresh.

### Fixed
- **Markdown panel stale when clicking between same-context tabs** (`n0mad-awx/#11`). `switchTab`'s final branch (workspace/coder/cwd unchanged, e.g. two agent tabs on one repo) used to refresh nothing; now does a silent, non-flickering refresh. Root cause of the "even a forced refresh looked stale" half: `MarkdownManager` cached `lastRefreshCwd` and skipped re-fetching for an unchanged cwd even though directory *contents* change constantly — removed in favor of a content-diff silent mode (`refreshFiles({silent:true})` skips the re-render, not the fetch, when the fetched list is byte-identical to what's shown).
- **Config-pill UX** — the v0.13.0 settings-modal commit replaced the `<span class="pill-label">Config</span>` with a `<button class="pill-btn pill-label-btn">Config</button>` that forced 22×22 icon-button sizing on a text label. Restored the span; wired click on the parent `.header-config-pill` div with an early-return when the target is an export/import sub-button; `cursor: pointer` + a glassmorphism hover lift (6% white tint + 1px accent edge + outer accent-glow + inner accent-trace + `backdrop-filter: blur(8px) saturate(160%)`); unhovered state stays byte-equivalent to the v0.2.2 `ba8a290` original.
- **Settings modal layout** — `.settings-swatch-grid` had `flex: 1 1 auto` + `justify-content: flex-end`, which grew the grid to fill the row then packed its 8 swatches to the right of the grown container, leaving ~150 px of empty space between the "Highlight color" label and the swatches. Changed to `flex: 0 0 auto`; dropped the `justify-content: flex-end`. `.settings-modal` now carries `overflow: hidden` so body scrolling stays inside the rounded border.
- **Diff/status/log no longer dumps git stderr in non-git workspaces.** A 5–10 ms workspace-level `git rev-parse --is-inside-work-tree` probe (`pkg/gitutil.IsGitRepo`) short-circuits the raw and streaming git endpoints before any `git diff` / `git status` / `git log` subprocess runs. Raw endpoints emit body `NOT_GIT_REPO`, the streaming endpoint emits `{"notGitRepo":true}`, and the diff panel detects either sentinel and writes a single muted-gray line — `Not a git repository — the diff/status/log is empty for this workspace.` — instead of a giant red error toast. Other git errors (corrupt `.git`, permission denied, etc.) still surface as 500 with stderr.

### Changed
- **Ctrl+Shift+X shortcut chip is now a strict subset of preset-btn** (`web/terminal.js`, `test-js/piShortcutChip.test.js`). The chip used to carry `id="pi-shortcut-send-btn"`, a `title` attribute, and a verbose `Ctrl+Shift+X · send` label with mixed casing + separator — all properties that no other `preset-btn` in the row has. Now: bare `preset-btn` class, `innerText = 'ctrl+shift+x'` matching the existing binding convention (`ctrl+c`, `ctrl+o`, `esc` — lowercase, no separator, no action-verb suffix), no id, no title. The keyboard binding itself stays global; the chip is pure discoverability. Test was rewritten to find by content rather than by id, with a new case locking in the strict-subset invariant (`chip.id === ''`, no title, `className === 'preset-btn'`).

### Tests
- **`pkg/fswatch/watcher_test.go`** (new) — 7 cases: create/remove `.md` fires, non-`.md` filtered out, a nil `Filter` matches everything, a burst of 5 creates debounces to one event, a directory created after `Start()` gets armed by the rearm ticker, `Close()` is idempotent.
- **`pkg/ws/hub_test.go` `TestBroadcastAll`** (new) — two panes, two clients, one `BroadcastAll` call reaches both.
- **`test-js/mdChangedRefresh.test.js`** (new) — 5 cases: silent skip on identical data, silent re-render on changed data, `onExternalChange` debounce, dir-filter (ignores events outside the browser's own markdown dirs), silent refresh never shows the `Scanning...` placeholder.
- **`test-js/wsMdChangedFrame.test.js`** (new) — 2 cases: `0x07` frame decodes to `onControl({type:'md-changed', ...})`; a malformed payload logs and doesn't throw.
- **`test-js/syncClearAll.test.js`** (new) — 5 cases: renders the button, empty-list short-circuit, non-empty sweeps + refresh, cancel leaves alone, partial failures toast a warning.
- **`pkg/gitutil/repo_test.go`** (new) — 4 cases: real repo via `git init`, empty tempdir, non-existent nested path, empty-string dir.
- **`test-js/diffNotGitRepo.test.js`** (new) — 4 cases: raw-diff sentinel, raw-status sentinel, streaming JSON flag, regression guard on non-sentinel content.
- **`test-js/piShortcutChip.test.js`** — rewritten to find chip by content + new strict-subset invariant case.
- **`main_test.go` `TestHandleRawDiff_CancelledContext`** — assertion updated to "git fatal-stderr never reaches the wire" (covers both new sentinel path and old 500 + ctx-error path).
- **`test-js/attentionToastGoToTab.test.js`**, **`test-js/tabHieroPreview.test.js`**, **`test-js/nonDirectKeyRedirect.test.js`** — landed with their respective PR cherry-picks (not part of v0.14.2 specifically).

## v0.14.1 — 2026-07-22

Patch batch from `n0mad-awx`'s air-updates PR: two tab UX polish items, a terminal input regression, a Vite-based frontend dev live-reload setup, and dev-workflow docs. The batch deliberately excludes the k8s-health, tracing, and claude-detection changes already in v0.14.0; the gofmt + rename-tabs commits in the same PR were skipped because v0.14.0 already has them. Just the new five below.

### Added
- **Tab hover card with busy/idle status.** The tab hover tooltip now shows the full session title (not the truncated tab-label form) plus a small busy/idle glyph so you can see at a glance which tabs are doing work. Falls back to coder name when the title is empty, matching the existing renamer semantics.
- **Vite dev server for frontend live reload.** New `vite.config.js` proxies `/api` and `/ws` from `localhost:5173` to the Go binary on `:7070` (or `$PHI_PORT`). `npm run dev` runs the server; HMR triggers on `web/**` edits and on the `web-src/*.ts → tsc → web/*.js → reload` chain. Dev-only overlay: production remains tsc → committed `web/` → `go:embed`. `vite@^5.x` matches vitest 2.1.8's peer range. README grew an 8-line Dev Workflow section.

### Fixed
- **Tab hiero preview no longer replays on intra-tab mouse movement.** The hieroglyph glyph preview animation used to restart every time the cursor moved inside the same tab strip region, even when the cursor didn't cross a tab boundary. Now the animation only restarts when the pointer actually enters a different tab, so the hiero no longer flickers when the user is dragging the cursor along the tab bar.
- **Terminal: prevent double character on first keystroke after click.** Clicking into the xterm canvas to focus no longer causes the first keypress to be delivered twice — the focus + keydown events used to race into two separate handlers, both sending the character to the PTY. Single delivery now.

### Tests
- **`test-js/tabHieroPreview.test.js`** (new) — asserts the preview animation does NOT restart on intra-tab mouse moves and DOES restart on cross-tab boundary crossing. 194 lines, 8 cases.
- **`test-js/nonDirectKeyRedirect.test.js`** (new) — covers the keyboard-routing state machine for non-direct-mode tabs (staged input redirects the focused-tab's arrow keys to its PTY). 44 lines, 4 cases.

## v0.14.0 — 2026-07-21

Five PRs cherry-picked from `n0madsky`: a gofmt CI gate (without the `.gitattributes` CRLF-forcing), k8s-friendly liveness/readiness probes with a real graceful shutdown, inline-renameable terminal tabs (double-click), a forward-encoding fix for Claude-session discovery that closes a path-decoding lossiness bug, and a 12-commit structured-logging + opt-in OpenTelemetry tracing pass.

### Added
- **k8s-friendly health probes + graceful shutdown.** `GET /livez` (alias `/healthz`) — always-200 dependency-free liveness. `GET /readyz` — returns 503 while `shuttingDown.Load()` is true. New `Manager.BeginDrain()` / `Manager.Shutdown(grace)` reject new PTY spawns during the drain window (with a new `ErrShuttingDown` sentinel) then SIGTERM each child, wait bounded by the grace, and force-kill stragglers. The signal handler routes SIGTERM/SIGINT through a new `gracefulShutdown()` that flips readiness → sleeps the drain delay (env-tunable `PHI_SHUTDOWN_DRAIN`, default 0 so local Ctrl-C is unchanged) → flushes state → broadcasts the WS shutdown frame → terminates PTYs → `Server.Shutdown(ctx)` per listener. The README flags table grows three rows.
- **Rename live tabs by double-clicking the title.** New `Manager.SetTitle` (mirrors `SetPinned` / `SetMarked`: `m.mu` for the lookup, `inst.mu` for the field write, `scheduleSave` for disk persistence). New `POST /api/terminals/:id/title` endpoint with the same 404 / 400 / 200 contract its siblings use. Frontend `openTabRenamer` / `syncBackendTitle` in `TabManager` swap the title span for an inline input on double-click; Enter or blur commits, Escape or an empty value reverts; titles escape through `escapeHtml` at both render sites so a user-typed title can never inject HTML on re-render.
- **Structured logging + optional OpenTelemetry.** Migrates the ~30 `log.Printf` sites to stdlib `log/slog` with a `--log-level` flag (`PHI_LOG` env var) and `PHI_LOG_FORMAT=json`. WebSocket log lines carry a `pane` key; HTTP request log lines carry `route` / `status` / `duration_ms` via a `pkg/obs` façade (otelhttp under `-tags otel`, no-op otherwise). Real spans exported via `--otel-endpoint` when built with `go build -tags otel`. `ctx.Context` is threaded through PTY spawn, DB, git worktree, and clipboard paths so spans have causal attribution across boundaries. New `pkg/obs` (`obs_noop.go` / `obs_otel.go` / `obs_test.go`) and `pkg/obs/{obs_noop,obs_otel}` files compile in their build-tag lane so the shipped binary stays dependency-free. `/api/diag` grew mem/goroutine/PTY snapshots plus frame-trace alloc guard for the WS debug path.
- **gofmt + go vet CI gate.** `chore:` cherry-pick of the gofmt sweep (reformats 31 files; 4 CRLF→LF via gofmt itself) plus `gofmt` and `go vet` steps on the `test-go` job. `.gitattributes` was REVERTED locally — the user prefers no `.gitattributes` enforcement; the standardization happens once via gofmt, then relies on developer discipline and CI from there. CI enforces it for everyone else on every push.

### Fixed
- **Claude session discovery: forward-encoding cwd, not lossy decode.** `ListClaudeSessions` previously reversed `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` back into a path via `decodeClaudePath`, but the encoding is lossy (`/`, `.`, `_`, and `-` all collapse to `-`); a workspace at `/Users/me/code/dot_files` decoded to `/Users/me/code/dot/files` and the cwd filter dropped every session for that workspace. Now: forward-encode the requested cwd via the new `encodeClaudeProjectDir` (Claude's documented `[^A-Za-z0-9] → '-'` rule) and compare with `strings.EqualFold`. The transcript's own `cwd` field is the authoritative displayed path; `decodeClaudePath` is now only the last-resort fallback. Honors `$CLAUDE_CONFIG_DIR` for the new `claudeConfigDir` location.
- **Config-pill button regression.** The v0.13.0 settings-modal commit force-sized the pill label with the icon-button rule, which compressed `Config` into a 22×22 box. Restored the span, wired click on the parent `.header-config-pill`, with an early-return when the target is an export/import sub-button — primary `Config` affordance is unchanged visually, the whole pill just got a `cursor: pointer` + hover ring.
- **`/title` endpoint restored after pr5 clobber.** Each of pr5's 12 commits rewrote `main.go` and `pkg/pty/manager.go` wholesale (last-writer-wins on the file), which dropped PR #3's `/title` endpoint and PR #2's `BeginDrain` / `Shutdown` plumbing. Both were re-integrated as a follow-up commit (`feat(pty): BeginDrain + Shutdown + per-PTY cleanup`) so the k8s-health paths work and PR #3's test exercises the endpoint.
- **Gofmt fallout from the integration commit.** `main.go` and `pkg/pty/manager_test.go` were reformatted immediately after the integration commit so the new `gofmt` CI gate does not fail on this push.

### Tests
- **PR #2 coverage.** 3 tests in `pkg/pty/manager_test.go` for `BeginDrain` (rejects new spawns → returns `ErrShuttingDown`), `Shutdown` (graceful TERM + cleanup), and `Shutdown` against a SIGTERM-ignoring straggler (force-kill within the grace window).
- **PR #3 coverage.** `TestHandleFallback_Rename` covers 404 (unknown pane) / 400 (malformed body) / 200 (mutated).
- **PR #4 coverage.** `pkg/session/claude_detection_test.go` adds hermetic + property + fuzz cases for the new `encodeClaudeProjectDir` and the EqualFold match.
- **PR #5 coverage.** Logging migration smoke tests, `pkg/obs` noop vs otel-build-tag parity, diag-snapshot test, WS `frame-trace` benchmark proving the alloc-free guard stays alloc-free at Info level.
- **gofmt / vet CI gate.** New workflow steps fail the build on `gofmt -l` non-empty output or `go vet` non-clean.

## v0.13.0 — 2026-07-20

A defaults-and-discovery release: phi now binds to your local network (and Tailscale) by default instead of every interface, stores your prompt history with Alt+Up/Down recall, and surfaces everything appearance-related through a new Settings modal.

### Added
- **LAN + Tailnet default bind.** New `pkg/bindaddr.Detect()` walks `net.InterfaceAddrs`, returns loopback + every IPv4 address in RFC 1918 (10/8, 172.16/12, 192.168/16) + Tailscale CGNAT (100.64/10). Phi opens one listener per detected interface; `serveAll` runs them in parallel. The public internet is no longer reachable by default — use `--ip 0.0.0.0` to opt back in. Welcome banner prints each bound URL with a `local` / `LAN` / `Tailnet` label so you know which one to hit from your phone vs your laptop. `--ip lan` is the new default sentinel; `--ip <specific>` retains the single-bind behavior for explicit opt-in.
- **Prompt history with Alt+Up/Down.** `pkg/prompt_history` stores sent prompts to `~/.phi/prompt_history.json` (FIFO-capped at 100, filtered by cwd at recall time, atomic writes). Backend: `POST /api/prompt-history/append` and `GET /api/prompt-history/recent?cwd=…&n=…`. Frontend: `sendStagedInput` fire-and-forgets the append call before clearing the textarea; new `_initPromptHistoryKeydown` listens for Alt+ArrowUp/Down on the staged input and walks the in-memory cache, restoring the pre-cycle draft when you cycle back past the newest entry. Typing any character resets the cycle cursor.
- **Settings modal.** The header `Config` pill label is now a button that opens a centered modal with: a 22-swatch accent grid sourced from `ACCENT_COLORS` (replaces the old `#accent-color-select`), UI font selector (System / Inter / Segoe UI / Helvetica Neue / mono-stack), UI font size (10–24, clamped server-side), terminal font input (live-applied to all xterm instances via the new `applyFontToAllActiveTerminals` — no scroll-timing code touched), a "Reuse shell tab for terminal commands" toggle, and an About group showing the Φ logo + version + commit + hostname + workspace count. Settings are live-applied (no Save button); font changes persist on a 300 ms debounce to the new `POST /api/config/appearance`. Dead DOM removed: `.theme-area` div + select + both CSS blocks.

### Tests
- **bindaddr coverage.** 10 unit tests on `Detect()` and the LAN/Tailnet/public/link-local classification, plus 4 main-package tests for `serveAll` (multi-listener) and the new welcome banner.
- **prompt_history coverage.** 7 store tests (round-trip persistence, FIFO eviction, cwd filtering, n-limiting, empty-skip, missing-file, corrupt-file, concurrent append safety with 8 goroutines × 5 writes) + 5 handler tests + 12 vitest tests for the frontend cycling (Alt+Up/Down, cursor semantics, send-side append).
- **appearance coverage.** 6 Go tests for `/api/config/appearance` (persist, partial update, size clamp boundaries, method enforcement, garbage-body rejection, config-response surfacing) + 16 vitest tests for the modal (swatch count + click → `applyAccentTheme` path, live font apply + debounced persist, close via ×/Escape/overlay, version-block render from cache, dead-DOM regression guard).
- **Race-safe mutex discipline.** `Store.mu` is held across both filter+sort in `Recent()` and across the eviction+persist in `Append()`; the test concurrent-append case pins the invariant.

## v0.12.1 — 2026-07-16

Hotfix: the v0.12.0 default-to-direct focus change was too broad — AI-coder tabs (pi, claude, agy, opencode) lost their staged input bar / attachment strip / presets row, breaking the core phi workflow.

### Fixed
- **Per-coder focus default.** Shell tabs (bash, pwsh) and btop (registered with `coder: "bash"`) now default to focused/direct mode so the terminal gets keystrokes immediately. AI-coder tabs (pi, claude, agy, opencode) keep the staged-input flow as default — the input bar, attachment chip strip, presets row, and Ctrl+Shift+X chip are visible without an extra click. Click the direct-mode toggle to flip either way.

### Tests
- **Session persistence round-trip proven.** New `pkg/session/sessions_persist_test.go` round-trips a 3-entry `SessionMeta` map through `SaveSessionMetaMap` and `LoadSessionMetaMap`, asserts the file lives at `~/.phi/sessions.json`, and covers empty + corrupt file paths. Surfaces and fixes a latent bug: a corrupt `sessions.json` previously returned an empty map with no error, silently wiping the user's prior state on server restart. Now the loader returns `(empty map, error)` so the caller can surface a toast.
- **Tab restoration end-to-end proven.** New `test-js/tabsRestore.test.js` covers `restoreTabsState` against a mocked `/api/terminals` — GETs the endpoint, calls `createTab` once per server entry in order, forwards pinned/marked flags, shows the empty state when the server has zero terminals, sweeps the legacy `phi_tabs` localStorage key, calls `applySavedTabOrder` for user reorder, restores `phi_active_pane`, falls back to the first tab on missing pane, survives a non-OK server response, falls back to the coder name when the entry has no title.
- **Per-coder default pinned.** New `test-js/directModeDefault.test.js` mirrors the production predicate (`bash | pwsh → focused`) so the contract is locked and any new coder defaults correctly.

## v0.12.0 — 2026-07-16

A UI-density release. Tighter hover popovers, fewer layout-shift regressions, and clipboard round-trip for markdown files.

### Added
- **Self-state HUD on hover/focus the Φ logo.** Cartouche-shaped glass popover in the top-left showing hostname, version, sessions, busy, attention, CPU, last activity. Zero network on open or close — every field computed from local state phi already maintains. CPU-driven emphasis glows the cpu line at high load, pulses at critical. Touch users get click-to-toggle; keyboard users get Escape-to-close.
- **Markdown clipboard export/import.** 'Export' button in the markdown panel packs every .md file in the configured dirs into a tamper-detected gzip+base64 blob (PHIMD:…); 'Import' reads it from clipboard (or prompts) and writes files into the first configured markdownDir. Path-validated server-side. Click → clipboard → click.

### Changed
- **Terminal default to direct (focused) mode.** New tabs and restored tabs open with keyboard going straight to the terminal — no separate input bar, no presets row, no file-attach strip visible. Click the direct-mode toggle in the header to opt into the staged input flow. Direct mode is implicit on the workspace landing.
- **Pi Ctrl+Shift+X shortcut chip uses preset-btn shape** instead of the heavy kbd-key+glow aesthetic. Sits flush alongside /quit /resume /model /compact in the presets row.
- **Markdown file-list icon is a standard document SVG.** The 𓏛 hieroglyph that depended on a system font (and rendered as tofu on systems without one) is replaced with a 14 px lucide 'file' SVG. The decorative papyrus-scroll styling moves to the markdown VIEWER modal header where there's room for it.
- **Clipboard-image attachment sweep keeps the 20 most recent files** in `~/.phi/clipboard/` (was 50 — generous for a session's typical attachment load).
- **Rich diff viewer wraps long lines on mobile.** Forced to line-by-line layout already (mobile-only); inside the `@media (max-width: 768px)` block each `.d2h-code-line` now wraps with `white-space: pre-wrap` / `word-break: break-word` / `overflow-wrap: anywhere`. Line-number column pins to `vertical-align: top`. Desktop bit-identical.

### Fixed
- **Terminal scrollbar matches content on PTY output.** xterm's native syncScrollArea leaves the scrollbar stale when only PTY output grows (no layout reflow). A `userFollowBottom` flag now gates an explicit `term.scrollToBottom()` on each output write — the same sync the user accidentally triggered by typing in the input bar. Wheel/touch/pointerdown disengage follow; scrolling back to the bottom re-engages; the existing `Jump to bottom` button is the explicit re-engage path.
- **Paste into the input bar no longer reflows the textarea row.** The attachment chip strip had `width: 100%` inside the same flex container as the textarea, fighting it for row width. The strip is now its own row above a new `.input-bar-row` wrapper for textarea + actions.
- **Brand HUD popover escapes `.app-header`'s stacking context.** Popover reparented to `<body>`, switched to `position: fixed` + `z-index: 9999`, and top/left computed from the brand's bounding rect on every open/scroll/resize. Otherwise `.diff-panel` and `.modal-overlay` were covering it.
- **HUD closes when the cursor enters `.hostname-wrapper`.** Otherwise the HUD and the hostname tab-selector dropdown would coexist visually when the cursor drifted from the logo onto the hostname area.
- **HUD race + white-theme popover.** Click toggle on mouse-driven devices is now touch-only (gated via `(hover: none)` media query). 200ms reopen cooldown after every close — mouseenter/focus within that window is ignored, so cursor jitter doesn't flicker the HUD back open. White-theme overrides removed; popover uses theme-independent obsidian glass so it doesn't collapse into the header on light themes.
- **Drag-drop is page-wide, not just the input bar.** Drop handler moved to document level so dropping on the terminal pane (where the cursor usually is) also captures the file. Skips `.tab` elements (per-tab drop is for tab reorder). Visual feedback (input-bar glow) now shows whenever a file drag is anywhere on the page.

### Notes
- The 10 ms / 300 ms `_spamScroll` terminal stabilization loop remains unchanged. AGENTS.md canonically guards this loop; see the "Terminal scroll stabilization loop — do not infer it away" section.
- The new HUD shortcut chip placement, like all conditional UI changes, follows the "UI action and shortcut contract" section: Send ↵ remains visible for every staged-input coder; the chip is additive discoverability, never a substitute.

## v0.11.0 — 2026-07-16

A content-density release: more visual information at glance, fewer file-finding rituals before asking the agent.

### Added
- **Drag-drop and clipboard-image attachments into the staged input.** Drop a file (or paste a screenshot) onto the input bar to attach it to the next Send. Both paths converge on a single `/api/attachments` endpoint (image/* MIME allowlist, 25 MB cap, server-generated unique filenames, automatic 50-file sweep in `~/.phi/clipboard/`). Vision-capable coders receive paths in their preferred mention syntax: `@/path` for Claude / OpenCode / Antigravity, raw path for pi / bash / pwsh. Send with empty text + an attachment now works — the previous empty-guard was relaxed.
- **Self-state HUD on hover/focus the Φ logo.** Cartouche-shaped glass popover in the top-left shows hostname, version, sessions, busy, attention, CPU, and last activity. Zero network on open or close — every field is computed from local state phi already maintains. CPU-driven emphasis glows the cpu line at high load, pulses at critical. Touch users get click-to-toggle; keyboard users get Escape-to-close.

### Changed
- **btop and shell tabs no longer pin the global "working" indicator.** The curly-Phi ϕ glyph in the browser title and the ▍ indicator in the header now reflect *agent* activity, not *terminal* activity. A running btop can no longer hold the chrome lit forever. Both the global indicator (`getTerminalActivityState` in `web-src/util.ts`) and the sidebar session-row ankh/djed glyph respect the exclusion.
- **Pi Ctrl+Shift+X shortcut chip moved into the presets row.** Sits alongside /quit /resume /model /compact / Cmds ▾ / 🤖 Models ▾ instead of crowding the primary Send ↵ button. Construction is now driven by `renderPresets()` keyed on the active tab's coder, so the chip appears exactly when the user is in a pi session.
- **Rich diff viewer wraps long lines on mobile.** Forced to `line-by-line` layout already (mobile-only); inside the `@media (max-width: 768px)` block each `.d2h-code-line` now wraps with `white-space: pre-wrap / word-break: break-word / overflow-wrap: anywhere`. The line-number column pins to `vertical-align: top` so wrapped rows stay aligned. Desktop CSS and JS untouched.

### Notes
- The 10ms / 300ms `_spamScroll` terminal stabilization loop remains unchanged. AGENTS.md canonically guards this loop; see the “Terminal scroll stabilization loop — do not infer it away” section.
- The new shortcut chip placement, like all conditional UI changes, follows the “UI action and shortcut contract” section: Send ↵ remains visible for every staged-input coder; the chip is additive discoverability, never a substitute.

## v0.10.1 — 2026-07-15

A focused terminal-control reliability release.

### Fixed
+- **User scroll wins over stale restoration.** The established 10ms/300ms terminal stabilization loop remains intact, but a real wheel, touch, or scrollbar gesture now cancels an already-pending stale line restore instead of snapping output back to an earlier position.
+- **Mobile scroll position.** Generic page scrolling no longer resets the document to its origin; only input-focus keyboard handling corrects iOS focus-scroll.
+- **Exact terminal bottom state.** A viewport one line above xterm's live bottom is no longer reported as being at bottom.
+- **Close behavior.** Intentional tab finalization no longer produces a disconnect banner, and the Undo grace after closing a tab is now three seconds.
+- **Staged input.** The visible `Send ↵` control remains available beside the pi shortcut.
+
+### Maintenance
+- CI uses the current Node 24 and matching current GitHub Actions releases.
+
+## v0.10.0 — 2026-07-14

A stability-and-signal release: phi is now clearer about live terminal output,
and the browser client has a durable TypeScript source pipeline.

### Added
- **Live terminal chrome.** The browser title and favicon use `Φ` while every terminal is quiet and `ϕ` while any live terminal is producing output. The header's former passive `—` before the hostname now becomes a subtly glowing terminal cursor (`▍`) during output. The existing leading `●` remains reserved for completion/attention, so combined states read as `● ϕ host`.
- **TypeScript source pipeline.** Seven browser modules now live in `web-src/` as strict TypeScript and emit committed browser ESM into `web/`. CI typechecks, builds, and rejects source/artifact drift, while clone-and-build users still need no Node toolchain.

### Fixed
- **Restart no longer leaves zombie tabs.** Browser-local tab references are cleared when phi detects a new server process, avoiding dead tabs after restart.

## v0.9.2 — 2026-07-14

Polished theme details for the obsidian glassmorphic and Greek-Egyptian visual style.

### Added
- **Focus breathing on input textarea.** Focus glows now pulse gently with a 4s ease-in-out breathing animation, mimicking organic torchlight rather than static digital borders.
- **Active tab inner top light.** Added a subtle radial accent glow to the inside top edge of active tabs, giving them a polished light-catching feel.
- **Header button hover beacons.** Hovering over header action buttons casts a soft radial glow underneath, adding visual depth.
- **Active coder tab accent sliver.** The active coder tab now has a thin accent-colored bottom border to unify it with the main terminal tabs.
- **Session list active indicators.** The active session dot is now the Egyptian Ankh (`☥`), U+2625, indicating "running/active" status. Active session items also receive a deeper inset highlight.
- **Tomb-wall inscription registers.** Replaced the scattered, random empty state hieroglyphs with structured top and bottom inscription registers, lowering opacity to 0.045 and disabling all fade/drift animations for a static temple-wall feel.
- **Chromatic Φ logo.** The empty state hero logo now splits slightly into subtle cyan/rose chromatic drop-shadows at the peak of its breathing cycle.

## v0.9.0 — 2026-07-14

Egyptian theming across empty state landing page, worktree sidebar panels, and close countdowns.

### Added
- **Empty-state decoration.** Landing page features 15 hieroglyphs scattered with irregular scaling, rotation, and staggered entry, backed by a warm radial torchlight flicker.
- **Worktree-header hover card.** Hovering left-panel worktree section headers shows compact hieroglyph preview details.
- **Countdown theming.** Close grace countdown center spinner replaced with active worktree hieroglyphs alongside an animated ellipsis wave.

## v0.8.4 — 2026-07-13


UX-densification release. Two affordances for "scan lots of tabs fast":

### Added

- **Worktree icon on every tab.** Each worktree (cwd) deterministically hashes to one of 12 monochrome glyphs (◆ ◇ ▣ ❖ ⏣ ⏢ ❘ ⌧ ▖ ⏧ ⬡ ⬢) — chosen to be readable at 11px and to avoid already-used shapes (● ◯ ★ etc.). Rendered between the coder favicon and the title, colored in the theme's accent bright with a soft glow so it pops without screaming. Same worktree = same glyph = instant group-by-shape scan without reading any text. Hover tooltip adds `Icon: <glyph>` so users learn the mapping.

- **`+N more` chip at the strip's right edge.** Appears only when tabs overflow horizontally (`scrollWidth > clientWidth`); hidden when everything fits. Click opens a dropdown listing ALL open tabs grouped by worktree glyph (so the icon doubles as a section header inside the menu). Each row has click-to-switch + close. Auto-scrolls to the active tab. The existing `#hostname-tabs-dropdown` in the top header is unchanged — both surfaces share the same mental model, the chip is the discoverable one next to the tabs.

- **Sidebar worktree legend.** One chip per distinct worktree (glyph + label + tab count). Always-visible at the bottom of the left sidebar; built incrementally as tabs are created/closed. Lets you decode the glyph-to-worktree mapping without a legend modal and answers "how many tabs per worktree, right now" at a glance.

- **Edge auto-scroll while dragging.** During a tab drag, when the cursor enters a 48px zone at the left or right edge of the strip, the strip ramps an rAF-driven horizontal scroll. Velocity is proximity-ramped (closer = faster, capped at ~15px/frame) so it's controllable on trackpads. rAF loop self-idles when the cursor moves back to the middle, and is cancelled cleanly on dragend. The strip follows your drag now, so you can drop a tab past the visible end without first scrolling manually.

- **Drop-into-whitespace for the far edge.** When the strip auto-scrolls you past the last tab, there's no tab DOM there for the per-tab drop handler to catch. The container-level `drop` listener fills that gap: drop on whitespace past the right edge → append to end; before the left edge → prepend to start. Without this, auto-scroll gets you there but the drop silently no-ops.

- **Mouse wheel → horizontal scroll on the strip.** Plain-mouse users who couldn't horizontally scroll the strip at all (no trackpad, no horizontal tilt wheel) can now hover the strip and roll the wheel to scrub. Trackpads already worked via `deltaX`; the wheel handler unifies both. Doesn't preventDefault when there's no horizontal overflow, so the page scrolls normally elsewhere.

### Changed

- **Tab tooltip includes the worktree glyph** so users can correlate the tab icon with the worktree label without guessing.

## v0.8.3 — 2026-07-13

Bugfix-only release on top of v0.8.2 — three regressions in the soft-close tab pipeline that were hidden behind the v0.8.2 picker rework.

### Fixed

- **Soft-close tab no longer renders as a "big white XX" (line-through + still-visible ×).** The `.tab.soft-closed .tab-title` rule used `text-decoration: line-through`, which drew a horizontal stroke through the title text. Combined with the × close button — which had inline `style="display:none"` on its sibling `.tab-reopen` so the swap never toggled — the tab looked like an ✗-marked ghost. Now the title just dims to `opacity: 0.7`, the line-through is gone, and the CSS toggle actually hides `.tab-close` while revealing the ↻ reopen button on soft-closed tabs. The strip entry is also slightly more readable (opacity `0.55` instead of `0.45`).

- **Active-tab soft-close no longer auto-switches to a "next" tab.** The `pickNextTab` priority chain from v0.8.2 (same workspace + coder → same workspace → same coder → last tab) was a band-aid: the right fix is not to switch at all on close. Soft-close now keeps the user on the closing tab under a backdrop + spinner ring + countdown so they can still see what they were looking at and undo. Other tabs wait patiently in the strip; the picker is removed entirely. (If the user lets the 5s grace expire and other tabs survive, the most-recent one becomes active then — as a finality, not a surprise on every close.)

- **Undoing a soft-close is possible from the tab strip, not just the toast.** Previously the ↻ button was permanently hidden via an inline style that no CSS or JS undid. Clicking the strip entry now actually undoes the close, since `.tab.soft-closed .tab-close { display:none }` and `.tab.soft-closed .tab-reopen { display:flex }` rule on the same condition.

### Added

- **Countdown pill on each soft-closed tab.** A tiny `5s → 4s → 3s → 2s → 1s` chip next to the title on the strip entry, so users closing background tabs (who don't get the content overlay since they're on a different tab) still see how long they have to undo.

- **Content-area overlay on active-tab soft-close.** Dark backdrop + circular drain-ring that animates 100→0 over the 5s grace + rotating spinner + "Closing in Ns · Click ↻ in the tab strip to undo" text. Removed cleanly on undo or finalize.

## v0.8.2 — 2026-07-12

Small followup on top of v0.8.1 — one tab-management upgrade plus a handful of UX fixes.

### Added

- **Tab soft-close with 5s grace + smart next-tab picker.** Closing a tab now fades it out (`line-through` + 0.45 opacity, × swaps to ↻) and schedules a 5-second finalize. Hit Undo in the toast (or click the ↻) and the tab comes back — PTY was never killed. If you really mean it, click × twice. The "which tab opens next" picker now prefers the same workspace + same coder, then same workspace, then same coder, then the most-recent other tab — so closing a tab in `/projects/foo` no longer jumps to a tab in `/scratch/bar` from four hours ago. Capped at 3 soft-closed tabs at a time so the strip stays readable.

- **Manual "Restart phi" button.** A `↻` icon in the sidebar footer (next to the version pill + help button). Opens a confirm modal explaining what restart does and when to use it (`git pull && go install .`, `npm i -g phi-code`, or replace the standalone binary — whatever your install method is), then POSTs `/api/restart`. The existing WebSocket `0x05` frame handler does the reload dance. Works for every install method. Deliberately no auto-detection of new binaries on disk: the user knows what they did better than we do.

- **Copy button in the diff toolbar.** A 📋 icon next to Refresh + Close. Copies the current xterm selection if there is one, otherwise dumps the entire buffer (with xterm's trailing whitespace-only padding stripped) to the clipboard. Pairs with the new copy plumbing so drag-select / Cmd-C / Ctrl-Shift-C / right-click on git diff/status/log output now works the same as in the main terminal.

### Fixed

- **Git diff / status / log output now copies correctly.** Previously rendered as an "image" — drag-select highlighted the text but Cmd-C produced nothing. Root cause: the diff xterm had none of the copy handlers the main terminal has (`onSelectionChange` auto-copy, Cmd-C, Ctrl-Shift-C, right-click). Ported those handlers from the main terminal; the renderer itself (canvas/WebGL) wasn't the problem. (You can drag-select, Cmd-C, right-click — or just hit the new Copy button.)

- **Clicking the already-active tab stopped snapping the terminal to the bottom.** Previously, clicking on the tab you were already on rerouted the WS reset path and glued the viewport to the row of your last keystroke even if you'd scrolled up to read scrollback. Now clicking the active tab is a no-op.

- **Vendor truncated xterm addons replaced.** Some of the addons shipped in `web/vendor/xterm/` had been truncated mid-file (Firefox and Safari users saw `Could not open session` at launch). Replaced with intact copies; no expected behavior change on a working install.

- **Sidebar version pill no longer flashes `dev` for stamped builds.** When `/api/version` returns the ldflags-stamped version it wins. When it returns `dev` (un-stamped `go run` / dev build), the HTML ships with the latest release tag (`v0.8.2`) and is preserved as-is, so the sidebar never displays a useless `dev` string.

## v0.8.1 — 2026-07-12

Small polish release on top of v0.8.0.

### Added

- **Drag-to-reorder tabs.** Pick up any tab in the top bar and drag it to a new slot. A 2px accent indicator on the target tab's left or right edge shows where the drop will land. Pinned tabs are locked at the front and not draggable; everything else is freely movable. Order is persisted in `localStorage.phi_tab_order` (a JSON array of paneIds) so it survives page reload in the same browser. Stale paneIds (closed tabs, renamed sessions) are filtered out at restore time; new tabs are appended at the end. No backend changes - this is a per-browser preference, no sync.

## v0.8.0 — 2026-07-11

The "phi remembers" release. The focus of v0.8 is **durability**: phi was great while you were watching, but the moment you looked away — closed a laptop, lost WiFi, restarted the server — every tab went dead and stayed dead, with no way to recover the output you missed and no way to know *why* a tab died. v0.8 makes death cheap and recovery lossless.

### Added

- **Replay buffer.** Every pane now has a server-side ring buffer (1 MiB default, configurable via `terminal.replay_buffer_bytes`, set to `0` to disable). When you reconnect to a live PTY — after a WiFi drop, a browser crash, or just closing and reopening the tab — phi replays the buffered output before switching to live mode. You see exactly what the agent did while you were gone, not a blank screen. A `replay-complete` frame (protocol type `0x06`) marks the boundary between replay and live output; clients built against the old protocol ignore it silently.
- **Distinct death reasons.** Dead tabs now tell you *why* they died. A PTY that exited on its own (e.g. the agent ran `/exit`) shows "process exited (code N)" and offers only Restart. A PTY that was killed by the grace-period timer (you were gone too long) shows "session expired (PTY gone)". A plain WebSocket drop shows "connection lost" and offers Reconnect. The server broadcasts a `pty-exited` frame (`0x04`) with the real exit code so the client can pick the right message. No more staring at a red "Connection lost" overlay wondering if the agent finished or the network hiccupped.
- **Disconnect banner.** When one or more tabs go dead, a banner appears at the top of the terminal area: "N tabs disconnected — [Reconnect all] [Dismiss]". Reconnects only the tabs that died from disconnect (not exited processes). The banner re-arms if more tabs die after you dismiss it.
- **Optional auto-reconnect.** A new `auto_reconnect` config option (default `"off"`) can be set to `"visible"` to automatically attempt reconnection on dead tabs — but only for the active pane, only when the browser tab is visible and focused, with exponential backoff (1s, 2s, 4s, 8s, 16s, max 5 attempts). This is opt-in because the user's workflow involves many browser windows controlling the same server, and auto-reconnecting all of them simultaneously would be chaos.
- **Explicit tab click always reconnects.** Even with `auto_reconnect` off, clicking a dead tab (or using Alt+1–9, or clicking an OS notification) attempts to reconnect it. Only passive/programmatic tab switches (boot restore, close-tab fallback) respect the gate — explicit user actions always try to revive.
- **Post-restart tab restore.** Phi now persists a tiny tuple (`coder`, `session_id`, `cwd`, `title`) for each live tab to `~/.phi/tabs.json` using atomic write-then-rename. After a server restart, these appear as ghost tabs in the session list — the PTY is gone, but the tab is there with a "session expired" overlay and a Restart button, so you don't lose your mental map of what was running. Shells restore their `cwd`; coder sessions restore via their existing resume paths.
- **Sync Board persistence.** The AI Sync Board's in-memory message store is now persisted to `~/.phi/syncboard.json` (atomic writes, 500ms debounce). Messages survive server restarts. The coordinator pattern still works — the persisted store is the local one, and remote agents posting to your coordinator hit the same store.
- **Graceful shutdown.** On `SIGINT`/`SIGTERM` (or the `/api/restart` endpoint), phi flushes all persisted state, broadcasts a `server-shutdown` frame (`0x05`) with a reason (`restart`, `shutdown`) to every connected client, waits 200ms for the frames to land, then exits. The frontend polls `/api/version` and reloads when the server comes back (or after a 10s fallback). No more manual browser refresh after a restart.
- **Fleet strip.** Add peer phi servers to your config (`peers: [{name: "zen", url: "http://zen:7777"}]`) and phi polls each one's existing `/api/terminals` and `/api/version` endpoints every 15s (3s timeout, stale after 2 misses). The sidebar shows a compact presence row per peer: name, tab count, busy/idle split, quiet duration, and version. Click a peer to open its UI in a new tab. This is "10% of federation" — presence only, no remote control, zero changes required on the peer side.
- **Self-update (check + badge).** When built as a release binary (`BuildSource=release`, stamped by goreleaser), phi checks GitHub for a newer release on startup (30s staggered) and hourly thereafter (gated by a 24h staleness window + 6h minimum real-check interval, persisted in `~/.phi/phi_update.json`). The sidebar version badge turns into an update indicator; the changelog modal shows the latest version and install instructions tailored to your install method (npm, standalone, go-install, or dev). Update checks can be disabled with `update_check: false` in config.
- **Self-update (one-click staged swap).** For npm and standalone installs, the changelog modal's "Apply" button downloads the new release archive, verifies the SHA-256 against goreleaser's `checksums.txt` (fail-closed if the checksum is missing or mismatched), extracts the binary (zip-slip immune — only the base filename is used, never archive paths), and performs a rename dance: the running binary is renamed to `phi.old`, the new binary takes its place. On Windows this works because the OS allows renaming a running `.exe`. The swap takes effect on the next restart. For standalone installs, an "Apply & restart now" button chains the swap into a graceful restart. npm installs are excluded from restart-now because the Node shim's lifecycle makes detached restart unreliable.
- **`--rollback` flag.** If a self-update goes bad, run `phi --rollback` to swap the previous binary (`.old`) back into place. The current (bad) binary is preserved as `.rejected` rather than deleted. The `.old` backup is retained for 10 minutes after boot (configurable via `CleanupOldBinaryDelay` in the code) before being cleaned up, giving you a real window to notice and revert.
- **Diagnostics panel.** `Ctrl+Shift+D` opens a modal showing phi's version, install method, uptime, goroutine count, memory allocation, PTY count, and per-pane stats (client count, ring buffer fill, busy state, last activity). Also available via `GET /api/diag`. Intentionally unauthenticated — see Security Notes.
- **Terminal search.** `Ctrl+Shift+F` opens a find bar in the active terminal (powered by the xterm.js search addon). Incremental search, next/prev navigation, match highlighting.
- **10x scrollback.** Terminal scrollback increased from the xterm.js default of 1000 lines to 10000 lines, so the 1 MiB replay buffer isn't truncated client-side.
- **Viewer-count awareness.** The hub tracks how many WebSocket clients are attached to each pane (used by the diag panel). This is the groundwork for a future viewer-count badge in the tab UI.

### Changed

- **Version stamping.** phi now stamps `Version`, `Commit`, `Date`, and `BuildSource` at build time via goreleaser ldflags. The sidebar badge, `--version` flag, and `/api/version` endpoint all read from these stamped vars instead of a hardcoded string. The install method (npm, standalone, go-install, dev) is detected from `BuildSource` + the executable path + the Go build info, and drives which update instructions are shown.
- **Hub send-buffer overflow handling.** Previously, a slow client (e.g. a backgrounded browser tab being throttled by the browser) whose send channel filled up would have its WebSocket forcibly closed — terminal state corruption prevention, but a harsh UX. Now the hub drops the oldest queued messages and injects a `[phi: output dropped — slow client]` marker into the stream. The connection is only closed after 30+ seconds of sustained fullness, indicating a genuinely stuck client rather than a temporary throttle.
- **`-race` in CI.** The Go test step in GitHub Actions now runs with `-race`. The hub, ring buffer, PTY manager, and fleet poller all have significant concurrency; the race detector will catch regressions that are invisible on this Windows dev box (which can't run `-race` due to `CGO_ENABLED=0`).
- **Windows restart reliability.** `main()` now binds via `restart.BindWithRetry(addr, 5s, 100ms)` instead of a bare `http.ListenAndServe`. On Windows, when `/api/restart` spawns a detached child and the parent exits, the child retries the bind for up to 5 seconds to handle the port-release race. On Unix this succeeds on the first attempt (harmless no-op).
- **Idempotent WebSocket unregister.** The PTY manager's `UnregisterWS` is now keyed by client ID (a pointer string) in a `map[string]struct{}` instead of decrementing a counter. Double-unregister (e.g. from a race between read-pump and write-pump defers) is a no-op. The grace-period timer only starts on a true 1→0 client transition.

### Fixed

- **CRITICAL: v-prefix bug in self-update.** The update checker stored the latest version as the raw GitHub tag (e.g. `v0.8.2`), but the apply pipeline built asset URLs assuming a bare version (e.g. `releases/download/v{version}/phi_{version}_...`), producing `vv0.8.2` in the URL path and `phi_v0.8.2_` in the asset name — a guaranteed 404. One-click update was completely broken against any real release. Fixed by normalizing (stripping the leading `v`) at the `Apply()` entry point. The displayed version in the badge/banner is left v-prefixed for readability.
- **Stale-PTY gap.** A PTY that died in place (natural process exit or grace-period kill) kept a non-nil-but-dead `Pty` pointer forever. On reconnect, `HandleWS`'s dead-check wasn't taken, so the client got a normal replay+live attach, looked connected, then silently failed on the first keystroke instead of showing the correct "session expired" / "process exited" overlay. Fixed with a new `IsPtyDead()` method that does a non-blocking `select` on the `Pty.Closed` channel (race-free — the channel is closed exactly once by the process-wait goroutine). `SaveState` now skips died-in-place tabs too, so `tabs.json` doesn't accumulate dead records.
- **Diag modal was unreachable.** `initGlobalShortcuts()` (the `Ctrl+Shift+D` handler) was defined but never called from `init()`. The diag modal existed only in tests. Fixed by wiring it up; added a regression test that asserts the call is present in `init()`'s source.
- **F7: silent input loss on dead tabs.** `sendStagedInput()` and `sendRawInput()` had early `if (activeTab.isDead) return;` guards that silently dropped input *before* reaching `TabManager.sendInput()`'s toast-and-overlay path. Typing into the staged input bar on a dead tab would just vanish with no feedback. Fixed by removing the pre-check and letting `sendInput()` handle the dead case with a toast ("Tab is disconnected — input not sent") + reconnect overlay. The staged draft is now preserved on a failed send instead of being cleared.
- **F5: reconnectInFlight stuck.** If the `PTYWebSocket` constructor threw (unlikely but possible), `reconnectInFlight` stayed `true` forever and the tab could never be reconnected. Fixed with a try/catch that clears the flag and re-enables the overlay buttons.
- **F8: stdin/resize errors swallowed.** `bridge.go` discarded PTY write errors with `_, _ = inst.Pty.Write(payload)`. Now logged; `io.ErrClosedPipe` / `os.ErrClosed` trigger the normal PTY-exited broadcast path instead of a silent goroutine exit.
- **F9: dead client-side ping code.** `ws.js` had a `sendPing()` method and `pingInterval` clears that were never invoked — pure dead code from an earlier design. Removed.
- **Periodic update re-check.** The update checker ran exactly once at boot (30s staggered) and never again. A long-running phi process would never learn about new releases. Fixed with an hourly ticker that respects the 24h staleness window — each tick is cheap (no network call unless the 24h window has elapsed).

## v0.7.15 — 2026-07-10

**Added**
- **Kanban / Vikunja: full CRUD on tasks and buckets.** The board was missing basics that should have been there from day one — task delete, bucket create/rename/delete, and add/remove labels on a task.
  - **Delete task:** inline X on each card (hover-revealed, top-right) for quick delete + a dedicated Delete button in the detail panel footer. Both confirm before destructive action.
  - **Create column:** `+ Column` button in the toolbar. Prompts for a name and creates a new Vikunja bucket.
  - **Rename column:** click the column title to edit inline; Enter or blur saves, Escape cancels. Pencil icon next to the title does the same.
  - **Delete column:** trash icon next to the title; confirms, then drops the bucket + its cached tasks.
  - **Add/remove labels on a task:** the detail panel now has a label picker (dropdown of available Vikunja labels, minus the ones already on the task) with an Add button. Each existing label pill has an X to remove it.
- 14 jsdom tests in `test-js/kanbanCrud.test.js` covering the new API methods, the cache invalidation rules, the empty-title guard, and the "requires project/view cached" guard.

## v0.7.14 — 2026-07-10

**Added**
- **Clickable sidebar version text** — the `v0.7.15` text in the sidebar footer is now a button. Click it to open a markdown changelog popup (powered by a new `web/changelog.md` that ships embedded in the Go binary). Same widget as the `?` help button.

## v0.7.13 — 2026-07-10

**Changed**
- **npm install-time security** (npm v12+): added `allowScripts` allowlist to `package.json` so the Go binary download `postinstall` runs automatically on project-scoped installs. Global installs (`npm i -g`) still require `--allow-scripts` or a one-time `npm config set allow-scripts=@hypernewbie/phi-code --location=user`. See `npm/README.md`.
- **OIDC trusted publishing prep** (npm): release workflow now has `id-token: write` permission and runs `npm publish --provenance` (SLSA provenance signed by GitHub OIDC). `NODE_AUTH_TOKEN` still falls back to `secrets.NPM_TOKEN` until npmjs.org trusted publishing is enabled for the package — no behaviour change yet. Migration steps in `npm/README.md`.
- Metadata-only npm package bump; the Go binary on GitHub is identical to 0.7.12.

## v0.7.12 — 2026-07-10

**Fixed**
- **BUG-1 (P0, the user-reported bug)** — Kanban tab switching back to a kanban tab from a terminal in a different workspace clobbered the sidebar workspace/CWD. The kanban tab held a stale snapshot of the workspace from when it was opened; `switchTab` applied it as the new active workspace. Fixed by short-circuiting `switchTab` for `coder === 'kanban'` and `'review'` — they are independent views and never participate in workspace/CWD sync.
- **BUG-2 (P0)** — Kanban tab vanished on page reload because `restoreTabsState` only iterated server-side terminal entries. Now: `openBoard` sets `localStorage.phi_kanban_open=1`, `restoreTabsState` checks it and re-opens kanban via `kanbanManager.openBoard()`, `cleanup()` clears it.
- **BUG-3 (P1)** — Closing the kanban tab left its document-level `ESC` keydown listener, modal overlays, detail panel, and drag state alive — they could fire on other tabs. Added `KanbanManager.cleanup()`; `TabManager.closeTab` calls it (and `reviewManager.cleanup?.()` defensively).
- **BUG-4 (P1)** — If the kanban container was wiped (hot reload, scripted DOM mutation), re-opening the existing tab found it in `tabs.has()` and just switched → empty panel. `openBoard` now checks for an empty container and re-inits before switching.
- **BUG-5 (P2)** — Race where `createTab`'s synchronous `switchTab` fired before the kanban container was populated. The empty-container check from BUG-4 covers this on subsequent opens.

Added 6 jsdom tests in `test-js/kanbanTabInteraction.test.js`.

## v0.7.11 — 2026-07-10

**Fixed**
- **Kanban / Vikunja API alignment** — CREATE task is `PUT /projects/{id}/tasks` (was POST), UPDATE task is `POST /tasks/{id}` (was PUT in the prior commit — that commit had CREATE/UPDATE swapped), MOVE bucket is the dedicated `POST /projects/{p}/views/{v}/buckets/{b}/tasks` with `{task_id}` body. Vendored Vikunja's swagger.json at `web/vendor/vikunja_swagger.json` and locked in the contract with `test-js/vikunjaContract.test.js` so future drift fails the suite instead of silently returning 405.
- **Kanban security + error UX** — `task.description` was rendered raw into `innerHTML` (P0 stored XSS — a Vikunja task with `<script>` in its description would execute in phi's session). Escaped. Also escaped `bucket.title`, `lbl.title`, `idLabel`, project title in select dropdown. `lbl.hex_color` now goes through `safeHexColor` (`/^[0-9a-fA-F]{3,6}$/`) to prevent CSS injection via crafted label colors. Vikunja error envelopes (`{message: "..."}` / `{messages: {field: [...]}}`) are now flattened via `extractVikunjaError`; nginx HTML error pages no longer leak raw HTML to the user (truncated, tag-stripped). Auth: 401 drops the token everywhere (was only in `loadAndRenderBoard`). Save button re-enable moved from `catch` to `finally` so a successful save followed by a throwing re-render can't leave it stuck disabled.

> Note: `v0.7.10` was a parallel-session bump commit with no tag/published version — folded into this entry.

## v0.7.8 — 2026-07-09

**Fixed**
- White-on-white text contrast for buttons in the white theme.
- Completed notifications no longer fire for terminal/shell tabs (only for coder tabs).

**CI**
- Added test workflow running Go (`go test ./...`) and JS (`npm test`) on every push/PR.

## v0.7.7 — 2026-07-09

**Fixed**
- **OSC 52 agent clipboard copy** — phi's handler called `navigator.clipboard.writeText` directly. When phi is served over plain HTTP on a LAN address (common case), `window.isSecureContext` is false and `navigator.clipboard` is undefined, so `writeText` threw synchronously into the OSC-decode `try/catch` — opencode reported "copied" while nothing reached the clipboard. Added `_agentClipboardCopy`: prefers the async Clipboard API only when it genuinely exists in a secure context, falls back to synchronous `execCommand('copy')`, and if all automated attempts fail, shows a toast with a manual "Copy to Clipboard" button that runs inside the click's user-gesture.
- **Config editor submit button** — the `type="submit"` button in the config editor lived in the footer, **outside** the `<form>` it was meant to submit. A submit button outside its form never submits on click, so "Add Command" (and every other config-editor save) did nothing and the promise never resolved. Root-caused by writing a jsdom test that reproduced the failure. Fixed by giving the form a unique id and associating the button via its `form` attribute (also makes Enter-submit reliable). Exported `App` so the flow is testable.

## v0.7.6 — 2026-07-09

**Added**
- **Ctrl+P capture** — the browser's print dialog was hijacking Ctrl+P except when the staged-input box was empty. Added a document-level capture in `handleGlobalTabShortcuts` that forwards Ctrl+P as `\x10` to the active live terminal (opencode, pi, claude, bash — anyone who wants it) and `preventDefault`s so print never fires. Runs at bubble phase and bails on `e.defaultPrevented`, so it never double-sends with the existing handlers. Skips review/kanban and `ws`-less tabs; ignores Ctrl+Shift+P / Meta+P / Alt+P.

## v0.7.5 — 2026-07-09

**Added**
- **Vitest test suite** for the frontend JS — completely separate from the Go test suite, in `test-js/`. 14 baseline tests covering `normalizePath` (sessions.js), `normalizeCwd` (diff.js). Includes a `node --check` syntax guard over all `web/*.js` files (which would have caught a shipped SyntaxError — see v0.7.4 fixes).

**Changed**
- Phase-A pure-helper extraction into `web/util.js`:
  - `projectWorktreeLabel` (from terminal.js)
  - `relativeToCwd` (from markdown.js — preserved two known quirks: case-sensitive prefix match and naive `startsWith` matches partial segment names)
  - `buildProxyUrl` (sync coordinator URL composer)
  - `getLastFolderName` / `formatWorkspaceLabel` (from sessions.js)
  - `cpuLevel` (CPU % → indicator class mapping, from terminal.js)

## v0.7.4 — 2026-07-08

**Fixed**
- **Critical SyntaxError in `terminal.js`** — `renderPresets` declared `const activeTab` twice in the same method scope (introduced in 246e0ba when the models trigger button was greyed out for agy). A duplicate lexical `const` is a `SyntaxError` that prevented `terminal.js` from loading in the browser. Reused the existing `activeTab` variable (its value didn't change between the two points). Surfaced when wiring `node --check` into the JS test workflow; the earlier per-file `node --check` runs were false positives (bash `/tmp` vs node `/tmp` path mismatch meant node never actually read the files).
- **Tab switching project context sync bug + race conditions** (`d862975`) — switching tabs now uses normalized path comparisons (`normalizePath`) so `/foo` and `c:\Foo` match correctly across platforms.
- **Worktree highlight path comparison** (`bcb3ee5`) — same root cause as the tab-switch bug: `highlightActiveWorktree` now compares normalized paths, and passes the section's own `data-worktree-path` (not the incoming `cwdPath`) into `loadWorktreeSessions`.
- Backend config race: split handlers into per-domain files (`api_config.go`, `api_git.go`, `api_kanban.go`, `api_markdown.go`, `api_notifications.go`), renamed `AgyMeta` → `SessionMeta`, added `sync.RWMutex` around `loadConfig`/`saveConfig`. Added `TestConfigConcurrentAccess` stress test (50 goroutines × 100 ops).

## v0.7.3 — _internal / unpublished_

This version was committed but never tagged or published to npm. Included in the changelog for historical reference: the backend refactor, config race fix, `AgyMeta` → `SessionMeta` rename, and the tab-switching / worktree-highlight fixes all landed in this version.

## v0.7.2 — 2026-07-07

**Added**
- Colored welcome banner and status dump on startup, using the active theme color.
- Meaningful Claude session names: active labels, `aiTitle`, and URL-safe slugs.
- Windows VT console processing for ANSI escapes and colors (so the colored welcome banner and other ANSI output render correctly when running phi.exe from a plain Windows terminal).

**Changed**
- Model presets dropup desktop width increased to 320px; bounds clamped to avoid overflow on narrow viewports.
- Models trigger button greyed out and disabled when the active coder is agy (Antigravity), which doesn't support model selection.

**Fixed**
- Welcome banner: added missing theme colors (cyan, rose, lime, white, gold).
- Welcome banner ASCII art alignment and backslash escaping.

## v0.7.1 — 2026-07-07

**Changed**
- Help guide updated with the new AI Sync Board details and an LLM custom skill prompt.

**Fixed**
- Loaded config data now stored in `sessionsManager` for cross-controller access — previously, other controllers (`diffController`, `markdownManager`, `syncManager`, etc.) each fetched `/api/config` independently, which led to race conditions and stale reads. Now `sessionsManager.loadConfig()` is the single source of truth and other controllers read from `this.app.sessionsManager.config`.

## v0.7.0 — 2026-07-07

**Added**
- **AI Sync Board** — a separate panel in the diff/cmd/md/sync tabs for sharing AI session messages across worktrees/hosts. Uses a coordinator server (default `http://localhost:7070`, configurable via `sync_coordinator`). Premium CPU-state animations on the brand logo (`cpu-idle` / `cpu-moderate` / `cpu-high` / `cpu-critical` thresholds: 30 / 70 / 90).
- Consistent SVG icons for the quick commands dropup (replacing mixed emoji + text buttons).

**Changed**
- Files tab feature removed (reverted). It caused noticeable performance lag with large workspaces; reverted in `101a426` with a "surgically complete" removal.

**Fixed**
- File selection handler now uses the library's node object instead of the DOM event (which was wrong after SortableJS normalized the event).
- Empty-state hostname updates dynamically after config loads (was hardcoded at page boot).

## v0.6.5 — 2026-07-06

**Added**
- **File Browser sidebar panel with Vim integration** — sidebar-mounted tree view of the active workspace, with `:edit <path>` integration that opens the file in the user's configured editor.
- Monochromatic SVG icons replacing emojis and text action buttons across the UI, plus styled SVG pushpins for the tab bar.
- Hostname display on the home screen with subtle CSS animations.

**Changed**
- Auto-reconnect on Vikunja session expiration in the kanban panel.

## v0.6.4 — 2026-07-05

**Changed**
- Kanban description editor: text buttons replaced with pencil/eye SVG icons for edit/preview toggle.
- Terminal tabs now show a detailed tooltip with session name, project, and path on hover.
- Coder launch button in the empty state now switches the coder context before spawning a session (previously it spawned the session first, which led to a confusing flash of the wrong coder).

**Fixed**
- Header z-index layering — some dropdowns were appearing behind the tab bar.

## v0.6.3 — 2026-07-04

**Added**
- **In-app help guide** — a `?` button in the sidebar footer opens a modal with the user guide rendered as Markdown (`help.md`).
- Polished command and model editors with **split config APIs** — quick commands and terminal commands are now managed through separate endpoints (`/api/config/quick-commands` vs `/api/config/terminal-commands`), and model presets have their own endpoint (`/api/config/model-presets`). Previously all three shared one endpoint which made exports brittle.
- Rich HTML kanban descriptions with a raw-HTML toggle.
- **Simplepush** zero-signup iOS push notifications.
- **Custom Webhook / Bark** zero-signup push notifications.
- **Pushover** push notifications (replaces ntfy.sh as the primary push service).
- Enhanced notification payload with theme color emoji, project name, hostname, and execution duration.

**Changed**
- Markdown panel auto-refreshes on tab/workspace context changes (previously required manual refresh).
- Terminal theme restored to standard ANSI colors (was a custom palette that confused muscle memory).

**Fixed**
- Kanban saved-password autologin.
- Favicon initial color flash on page load (was rendering with the default theme color before the user's saved theme loaded).
- ntfy.sh `Priority: high` header for iOS/Android system push alerts.
- Build: `loadConfig`/`saveConfig` signatures and missing imports.

## v0.6.2 — 2026-07-06

**Fixed**
- Terminal theme: restored standard ANSI colors (was a custom palette that confused muscle memory; back to the conventional colors expected by every shell tool).
- Favicon: fixed initial color flash on page load — was rendering with the default theme color before the user's saved theme loaded.

## v0.6.1 — 2026-07-06

**Added**
- **Rich HTML kanban descriptions** — task descriptions can now contain markdown/HTML, rendered with a glassmorphism styling. Includes a raw-HTML toggle so you can see/edit the source.

**Changed**
- UI polish: fancy glassmorphism updates across kanban cards and modals for the obsidian aesthetic.

## v0.6.0 — 2026-07-02

**Added**
- **Kanban board** — full Vikunja-backed kanban in its own tab type, with inline task creation, fuzzy text search, and obsidian-glassmorphism styling.
- **Encrypted password vault** for Vikunja login — phi encrypts the Vikunja password with an AES key derived from a session secret and stores the ciphertext server-side; on reload, phi auto-decrypts and auto-logs-in. Backed by a `/api/config/kanban-vault` endpoint.
- **Empty state welcome landing page** with quick-launch coder buttons (opencode / claude / pi / bash / agy).
- **ntfy.sh push notifications** with a UI configuration modal (login URL, topic, priority).
- **Server-side idle detection watcher** for PTY — phi monitors how long each PTY has been idle and can trigger notifications.
- Four new accent colors: **White**, **Violet**, **Emerald**, **Gold**.
- Recalibrated saturation profiles for gold, emerald, violet, neon, coral, fuchsia themes.
- **Vim** and **Neovim** themes matching phi color schemes.
- **btop** themes matching phi color schemes.

**Changed**
- UI precision obsidian glassmorphism and accent glow beauty pass — every panel re-skinned for the new aesthetic.
- Theme dropdown simplified to single-word labels.
- Updated opencode background to rich obsidian dark.

**Fixed**
- Inject dummy `DISPLAY` on headless Linux to enable clipboard shims (xclip, etc. require a `$DISPLAY` even if headless).
- Exclude `btop` tabs from reusable shell command routing — btop is interactive full-screen TUI, not a shell, and reusing it for quick commands broke both.
- Convert vim themes to Unix LF line endings (they were checked in with CRLF and looked broken on Linux).

## v0.5.6 — 2026-06-30

**Fixed**
- Refresh race condition in agy (Antigravity) presets — two concurrent `/api/config` loads could stomp each other.

---

_Never made it into git history (no commits found via `git log --all -S 'v0.5.7'` / `'0.5.8'` / `'0.5.9'` / `'0.6.6'`): 0.5.7, 0.5.8, 0.5.9, 0.6.6 — these were apparently local-only version bumps that were overwritten before commit. Not on npm._