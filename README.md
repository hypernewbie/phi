# Φ phi

A terminal multiplexer and browser-based control center for AI coding assistants.

Phi runs OpenCode, Claude Code, Antigravity, Pi Coder, and plain shells in real PTYs, behind one web UI with tabs, session resume, and a live git diff of your work.

![Phi screenshot](screenshot.png)

## Features

- One UI for many agents and shells, all in the browser.
- Real terminals via xterm.js (WebGL with canvas fallback), so TUIs render as they would locally.
- Session resume from each tool's on-disk history.
- Detach and survive: closing a tab keeps the process for 30 minutes; reopen to reattach.
- Read-only side panel streaming `git diff` and `git log`, plus worktree browsing.
- Quick-action buttons for common agent commands and a staged input bar.
- Multiple workspaces and a UI accent color.
- Optional extras: animated desktop pet, access password, Vikunja Kanban tab.

## Install

npm (easiest; macOS, Linux, Windows):

```bash
npm install -g @hypernewbie/phi-code
cd ~/code/my-project
phi
```

Or with Go 1.26+:

```bash
go install github.com/hypernewbie/phi@latest
```

Then open <http://localhost:7070>. Pick an agent from the sidebar to start a session, or resume a past one from the list. You need `git` and whichever agent CLIs you plan to drive on your `PATH` (`opencode`, `claude`, `agy`, `pi`).

## Build from source

```bash
git clone https://github.com/hypernewbie/phi.git
cd phi
go build -o phi .
```

Run `./phi` from any project directory. That directory becomes the default workspace; add more from the workspace picker in the UI.

The `phi` server is pure Go. Only `phic` needs a C toolchain (Windows source builds use `zig cc`).

### Native terminal client (macOS/Linux)

```bash
go build -o phic ./cmd/phic
./phic .
```

`phic` reads the desktop client's saved servers. `Ctrl-]` opens server, session, diff, worktree, and help views.

### phi-cmd

One-shot command client for scripts and agents. Pure Go, no terminal emulation, no new server endpoints:

```bash
phi-cmd servers --json
phi-cmd send "add a test for X" --json
phi-cmd input --pane p1 "make test\r"
phi-cmd model set anthropic/claude-3
```

`--json` prints one stable document per command. Exit codes are a contract: `0` ok, `1` error, `2` usage, `3` not found, `4` auth, `5` timeout. `phi-cmd help` lists everything.

## Developing the frontend

Sources live in `web-src/` and compile to `web/`. You need pnpm and Node 22+.

```bash
pnpm install --frozen-lockfile
make dev-server
```

Refresh the browser after each edit. For TypeScript edits, run `pnpm watch:web` in another terminal. For WebSocket schema changes: `pnpm gen:websocket`, then `pnpm build:web`, then `pnpm check:websocket-generated`.

## Flags

| Flag | Default | Description |
| ---- | ------- | ----------- |
| `-port` | `7070` | Port for the web server. |
| `-web` | `""` | Serve assets from this directory instead of the embedded ones. |
| `-data-dir` | `~/.phi` | Directory for Phi-owned state. Does not change `HOME`. |
| `-ip` | `lan` | Bind target. `lan` binds loopback plus RFC 1918 LAN and Tailscale addresses; use `127.0.0.1` for local-only. |
| `-log-level` | `info` | `debug` adds WS/PTY frame traces and span timing. Also `PHI_LOG`. |

Flags also accept double-dash forms.

> By default Phi listens on localhost, private LAN, and Tailscale addresses, not public interfaces. It adds no authentication of its own, so do not use `-ip 0.0.0.0` unless you mean to expose it.

## Configuration

State lives in `~/.phi/` (`config.toml`, `auth.db`, `sessions.json`; created automatically). Set the access password from **Config** in the UI rather than editing files by hand.

Terminal histories sweep hourly: anything older than seven days goes, except live panes and saved tabs, and each retained history keeps its newest 32 MiB.

## Assistant notes

Phi drives OpenCode 2's full TUI by default; right-click for Mini, or set `opencode_legacy = true` in `~/.phi/config.toml` to stay on v1. Codex needs `codex login` on the server machine. Restart Phi and refresh the browser after changing versions or CLIs.

## Supported assistants

| ID | Name | Command | Session source |
| -- | ---- | ------- | -------------- |
| `opencode` | OpenCode 2 | `opencode` (Mini via right-click) | CLI-resolved SQLite v2 database; v1 reader with `opencode_legacy` |
| `claude` | Claude Code | `claude` | `~/.claude/projects/` (JSONL) |
| `agy` | Antigravity | `agy` | `~/.gemini/antigravity-cli/conversations/` (`.pb`) |
| `pi` | Pi Coder | `pi` | Pi session files |
| `codex` | Codex | `codex --no-alt-screen` | Native read-only thread index |
| `bash` | Shell | `bash -l` | — |

## Architecture

One Go binary: HTTP server, PTY registry, and the vanilla-JS frontend it serves.

## Acknowledgments

The optional desktop pet (`desktop/pet/`) is a port of [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) by PC2005-cloud, MIT License; see [`desktop/pet/LICENSE-dsh-pet.txt`](desktop/pet/LICENSE-dsh-pet.txt).
