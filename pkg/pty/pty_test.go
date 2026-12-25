package pty

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func testShell() (string, []string) {
	if runtime.GOOS == "windows" {
		return "pwsh", []string{"-NoLogo", "-NoProfile", "-NonInteractive"}
	}
	return "bash", []string{"--norc", "--noprofile"}
}

// collectOutput reads from the PTY until it sees wantToken or the timeout
// expires. The underlying p.Read is blocking so it runs in a goroutine; once
// the PTY is killed the read returns an error and the goroutine exits cleanly.
func collectOutput(p *Pty, wantToken string, timeout time.Duration) string {
	out := make(chan string, 1)
	go func() {
		buf := make([]byte, 4096)
		var all bytes.Buffer
		for {
			n, err := p.Read(buf)
			if n > 0 {
				all.Write(buf[:n])
				if strings.Contains(all.String(), wantToken) {
					out <- all.String()
					return
				}
			}
			if err != nil {
				out <- all.String()
				return
			}
		}
	}()
	select {
	case s := <-out:
		return s
	case <-time.After(timeout):
		return ""
	}
}

// ─── Lifecycle ────────────────────────────────────────────────────────────────

func TestPTYStartAndKill(t *testing.T) {
	shell, args := testShell()
	p, err := Start(context.Background(), "", shell, args)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := p.Kill(); err != nil {
		t.Errorf("Kill: %v", err)
	}
	select {
	case <-p.Closed:
	case <-time.After(5 * time.Second):
		t.Error("PTY did not close within 5s after Kill")
	}
}

func TestPTYResize(t *testing.T) {
	shell, args := testShell()
	p, err := Start(context.Background(), "", shell, args)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer p.Kill()

	if err := p.Resize(120, 40); err != nil {
		t.Errorf("Resize(120, 40): %v", err)
	}
	if err := p.Resize(80, 24); err != nil {
		t.Errorf("Resize(80, 24): %v", err)
	}
}

// ─── I/O ──────────────────────────────────────────────────────────────────────

func TestPTYEchoOutput(t *testing.T) {
	shell, args := testShell()
	p, err := Start(context.Background(), "", shell, args)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer p.Kill()

	// Give the shell time to emit its prompt before we write.
	time.Sleep(800 * time.Millisecond)

	const token = "phi-pty-echo-test-abc123"
	cmd := "echo " + token + "\r"
	if _, err := p.Write([]byte(cmd)); err != nil {
		t.Fatalf("Write: %v", err)
	}

	out := collectOutput(p, token, 8*time.Second)
	if !strings.Contains(out, token) {
		t.Errorf("expected output to contain %q\ngot: %q", token, out)
	}
}

func TestPTYMultipleCommands(t *testing.T) {
	shell, args := testShell()
	p, err := Start(context.Background(), "", shell, args)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer p.Kill()

	time.Sleep(800 * time.Millisecond)

	const token1 = "phi-cmd1-xyz"
	const token2 = "phi-cmd2-xyz"

	if _, err := p.Write([]byte("echo " + token1 + "\r")); err != nil {
		t.Fatalf("Write cmd1: %v", err)
	}
	out1 := collectOutput(p, token1, 5*time.Second)
	if !strings.Contains(out1, token1) {
		t.Errorf("cmd1: expected %q in output; got %q", token1, out1)
	}

	if _, err := p.Write([]byte("echo " + token2 + "\r")); err != nil {
		t.Fatalf("Write cmd2: %v", err)
	}
	out2 := collectOutput(p, token2, 5*time.Second)
	if !strings.Contains(out2, token2) {
		t.Errorf("cmd2: expected %q in output; got %q", token2, out2)
	}
}

func TestPTYWorkingDir(t *testing.T) {
	shell, args := testShell()
	tmpDir := t.TempDir()

	p, err := Start(context.Background(), tmpDir, shell, args)
	if err != nil {
		t.Fatalf("Start with dir %q: %v", tmpDir, err)
	}
	defer p.Kill()

	time.Sleep(800 * time.Millisecond)

	var pwdCmd string
	if runtime.GOOS == "windows" {
		pwdCmd = "(Get-Location).Path\r"
	} else {
		pwdCmd = "pwd\r"
	}

	if _, err := p.Write([]byte(pwdCmd)); err != nil {
		t.Fatalf("Write pwd: %v", err)
	}

	// We expect tmpDir's base name or full path to appear in output.
	// On Windows, volume letter casing may differ; check base name instead.
	baseName := strings.ToLower(strings.TrimSuffix(strings.TrimSuffix(tmpDir, "\\"), "/"))
	if idx := strings.LastIndexAny(baseName, "\\/"); idx >= 0 {
		baseName = baseName[idx+1:]
	}

	out := collectOutput(p, baseName, 5*time.Second)
	if !strings.Contains(strings.ToLower(out), baseName) {
		t.Errorf("expected working dir %q to appear in pwd output; got %q", baseName, out)
	}
}

// ─── Validation ───────────────────────────────────────────────────────────────

func TestValidateWorkingDir_Empty(t *testing.T) {
	if err := validateWorkingDir(""); err != nil {
		t.Errorf("empty dir should be valid, got: %v", err)
	}
}

func TestValidateWorkingDir_Exists(t *testing.T) {
	dir := t.TempDir()
	if err := validateWorkingDir(dir); err != nil {
		t.Errorf("existing dir should be valid, got: %v", err)
	}
}

func TestValidateWorkingDir_Missing(t *testing.T) {
	if err := validateWorkingDir("/does/not/exist/at/all/phi"); err == nil {
		t.Error("missing dir should return an error")
	}
}

func TestStart_InvalidDir(t *testing.T) {
	shell, args := testShell()
	_, err := Start(context.Background(), "/nonexistent/path/phi-test", shell, args)
	if err == nil {
		t.Error("expected error for non-existent working dir")
	}
}

func TestStart_InvalidCommand(t *testing.T) {
	_, err := Start(context.Background(), "", "phi-no-such-binary-xyzabc", nil)
	if err == nil {
		t.Error("expected error for unknown command")
	}
}

// ─── Windows CR-split write logic ─────────────────────────────────────────────

func TestPTYWrite_CROnlyDoesNotHang(t *testing.T) {
	shell, args := testShell()
	p, err := Start(context.Background(), "", shell, args)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer p.Kill()
	time.Sleep(500 * time.Millisecond)

	// A lone \r should write without deadlock on Windows.
	done := make(chan error, 1)
	go func() {
		_, err := p.Write([]byte{'\r'})
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Write(\\r): %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Error("Write(\\r) blocked for >3s")
	}
}

// ─── ResolveCommand ───────────────────────────────────────────────────────────

func TestResolveCommand_Passthrough(t *testing.T) {
	// Non-special commands should be returned unchanged.
	for _, cmd := range []string{"bash", "pwsh", "python", "node"} {
		if got := ResolveCommand(cmd); got != cmd {
			t.Errorf("ResolveCommand(%q) = %q; want %q", cmd, got, cmd)
		}
	}
}

func TestResolveCommand_AgyInstallLocations(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if runtime.GOOS == "windows" {
		localAppData := filepath.Join(home, "AppData", "Local")
		t.Setenv("LOCALAPPDATA", localAppData)

		// No candidate present -> falls back to plain "agy"
		if got := ResolveCommand("agy"); got != "agy" {
			t.Fatalf("expected fallback to 'agy', got %q", got)
		}

		// Legacy path resolved when official path absent
		legacy := filepath.Join(home, ".gemini", "antigravity-cli", "bin", "agy.exe")
		if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(legacy, []byte("legacy"), 0o755); err != nil {
			t.Fatal(err)
		}
		if got := ResolveCommand("agy"); got != legacy {
			t.Fatalf("expected legacy path %q, got %q", legacy, got)
		}

		// Current official Windows install path wins over legacy
		official := filepath.Join(localAppData, "agy", "bin", "agy.exe")
		if err := os.MkdirAll(filepath.Dir(official), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(official, []byte("official"), 0o755); err != nil {
			t.Fatal(err)
		}
		if got := ResolveCommand("agy"); got != official {
			t.Fatalf("expected official path %q, got %q", official, got)
		}
		return
	}

	// No candidate present -> falls back to plain "agy"
	if got := ResolveCommand("agy"); got != "agy" {
		t.Fatalf("expected fallback to 'agy', got %q", got)
	}

	// Directory at candidate path is ignored
	localBin := filepath.Join(home, ".local", "bin", "agy")
	if err := os.MkdirAll(localBin, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := ResolveCommand("agy"); got != "agy" {
		t.Fatalf("directory at ~/.local/bin/agy must be skipped, got %q", got)
	}
	if err := os.Remove(localBin); err != nil {
		t.Fatal(err)
	}

	// Legacy path resolved when ~/.local/bin/agy is absent
	legacy := filepath.Join(home, ".gemini", "antigravity-cli", "bin", "agy")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, []byte("legacy"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := ResolveCommand("agy"); got != legacy {
		t.Fatalf("expected legacy path %q, got %q", legacy, got)
	}

	// Current official Unix install path (~/.local/bin/agy) wins over legacy
	if err := os.WriteFile(localBin, []byte("official"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := ResolveCommand("agy"); got != localBin {
		t.Fatalf("expected official path %q, got %q", localBin, got)
	}
}
