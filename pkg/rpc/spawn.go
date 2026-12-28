package rpc

import (
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"

	"github.com/hypernewbie/phi/pkg/session"
)

// PsiLaunch is resolved only from the server's validated launch settings.
type PsiLaunch struct {
	Command string
	Args    []string
	Env     map[string]string
}

// spawnChild starts the selected agent with piped stdio; cwd via cmd.Dir.
func spawnChild(opts SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
	if opts.SessionPath != "" {
		if err := session.RevalidatePiSessionPath(opts.Cwd, opts.SessionPath); err != nil {
			return nil, nil, nil, err
		}
		if opts.Identity.Exists() {
			key, err := session.PiFileIdentity(opts.Cwd, "", opts.SessionPath)
			if err != nil || !opts.Identity.SameFile(key) || (opts.Agent == "psi" && key.Version != 3) {
				return nil, nil, nil, errors.New("saved session changed during launch")
			}
		}
	}
	args := []string{"--mode", "rpc"}
	if opts.PiOffline {
		args = append(args, "--offline")
	}
	if opts.SessionPath != "" {
		args = append(args, "--session", opts.SessionPath)
	}
	var cmd *exec.Cmd
	if opts.Agent == "psi" {
		if opts.Psi.Command == "" || !opts.Identity.Exists() || opts.Identity.Version != 3 {
			return nil, nil, nil, errors.New("invalid Psi RPC launch")
		}
		cmd = exec.Command(opts.Psi.Command, append(args, opts.Psi.Args...)...)
		cmd.Dir = opts.Cwd
		cmd.Env = cmd.Environ()
		for key, value := range opts.Psi.Env {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	} else if opts.Agent != "" && opts.Agent != "pi" {
		return nil, nil, nil, errors.New("unsupported RPC agent")
	} else if runtime.GOOS == "windows" {
		ps := "powershell"
		if _, err := exec.LookPath(ps); err == nil {
			cmd = exec.Command(ps, "-NoLogo", "-NoProfile", "-NonInteractive",
				"-Command", "pi "+joinArgsForPS(args))
		}
	}
	if cmd == nil {
		cmd = exec.Command("pi", args...)
	}
	cmd.Dir = opts.Cwd
	cmd.Stderr = os.Stderr
	return startRPCCommand(cmd)
}

func startRPCCommand(cmd *exec.Cmd) (Cmd, WriteCloser, ReadCloser, error) {
	// Wait runs independently of the JSONL reader. StdoutPipe would let
	// Wait close the reader before it drains the child's final replies.
	stdout, writer, err := os.Pipe()
	if err != nil {
		return nil, nil, nil, err
	}
	defer writer.Close()
	cmd.Stdout = writer
	stdin, err := cmd.StdinPipe()
	if err != nil {
		_ = stdout.Close()
		return nil, nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdout.Close()
		return nil, nil, nil, err
	}
	// BeginSpawn owns Wait and releases the session claim after exit.
	return &osCmd{Cmd: cmd}, stdin, stdout, nil
}

// osCmd wraps *exec.Cmd to add Kill() so the value satisfies the Cmd
// interface declared in spawn_types.go. *exec.Cmd's Kill lives on
// cmd.Process.Kill, which returns an error if the process is nil.
type osCmd struct {
	*exec.Cmd
}

func (c *osCmd) Kill() error {
	if c.Cmd == nil || c.Cmd.Process == nil {
		return nil
	}
	return c.Cmd.Process.Kill()
}

func joinArgsForPS(args []string) string {
	var b strings.Builder
	for i, a := range args {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteByte('\'')
		b.WriteString(strings.ReplaceAll(a, "'", "''"))
		b.WriteByte('\'')
	}
	return b.String()
}
