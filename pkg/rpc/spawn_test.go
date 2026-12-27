package rpc

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestJoinArgsForPS(t *testing.T) {
	got := joinArgsForPS([]string{"--mode", "rpc", "--session", "/w/space dir/it's.jsonl"})
	want := "'--mode' 'rpc' '--session' '/w/space dir/it''s.jsonl'"
	if got != want {
		t.Fatalf("want %q got %q", want, got)
	}
}

func TestRPCWaitPreservesFinalReply(t *testing.T) {
	if os.Getenv("PHI_TEST_RPC_FINAL_REPLY") == "1" {
		fmt.Println(`{"type":"response","command":"prompt","success":true}`)
		return
	}
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestRPCWaitPreservesFinalReply$")
	cmd.Env = append(os.Environ(), "PHI_TEST_RPC_FINAL_REPLY=1")
	child, stdin, stdout, err := startRPCCommand(cmd)
	if err != nil {
		t.Fatal(err)
	}
	defer stdin.Close()
	defer stdout.Close()
	// The OS can reap the child before the JSONL reader gets scheduled.
	if err := child.Wait(); err != nil {
		t.Fatal(err)
	}
	line, ok, err := NewLineScanner(stdout).Next()
	if err != nil || !ok || string(line) != `{"type":"response","command":"prompt","success":true}` {
		t.Fatalf("final reply lost after Wait: %q, %v", line, err)
	}
}

func TestSpawnChildRevalidationPreventsCommand(t *testing.T) {
	cwd := t.TempDir()
	_, _, _, err := spawnChild(SpawnOptions{
		Cwd:         cwd,
		SessionPath: filepath.Join(cwd, "missing.jsonl"),
	})
	if err == nil {
		t.Fatal("expected invalid session path to fail before spawning")
	}
}
