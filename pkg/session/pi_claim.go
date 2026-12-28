package session

import (
	"errors"
	"os"
	"sync"
)

var ErrPiInUse = errors.New("session already open; return to its existing chat or terminal")

// PiClaims coordinates managed RPC and terminal writers within one server.
// A claim pointer identifies one process generation, never a reusable pane ID.
type PiClaims struct {
	mu     sync.Mutex
	owners map[*PiClaim]PiIdentity
}

type PiClaim struct {
	table  *PiClaims
	closed <-chan struct{}
}

// TrackExit lets an immediate reopen observe the process exit even if the
// goroutine releasing the claim hasn't been scheduled yet.
func (c *PiClaim) TrackExit(done <-chan struct{}) {
	if c == nil {
		return
	}
	c.table.mu.Lock()
	c.closed = done
	c.table.mu.Unlock()
}

type PiIdentity struct {
	Cwd, ID, Path string
	Version       int
	file          os.FileInfo
}

// PiFileIdentity also accepts a provisional ID or a not-yet-written Pi path.
func PiFileIdentity(cwd, id, path string) (PiIdentity, error) {
	cwd, err := canonicalPiCWD(cwd)
	if err != nil {
		return PiIdentity{}, err
	}
	key := PiIdentity{Cwd: cwd, ID: id, Path: path}
	if path == "" {
		return key, nil
	}
	h, info, err := validatePiSessionFile(cwd, path)
	if errors.Is(err, os.ErrNotExist) {
		return key, nil
	}
	if err != nil || (id != "" && h.ID != id) {
		return PiIdentity{}, errors.New("invalid saved session identity")
	}
	key.ID, key.Version, key.file = h.ID, h.Version, info
	return key, nil
}

func (k PiIdentity) Exists() bool { return k.file != nil }

func (k PiIdentity) SameFile(other PiIdentity) bool {
	return k.Path == other.Path && k.ID == other.ID && k.Cwd == other.Cwd && k.file != nil && other.file != nil && os.SameFile(k.file, other.file)
}

func (t *PiClaims) Acquire(key PiIdentity) (*PiClaim, error) {
	c := &PiClaim{table: t}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.owners == nil {
		t.owners = make(map[*PiClaim]PiIdentity)
	}
	if err := c.setLocked(key); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *PiClaim) setLocked(key PiIdentity) error {
	for other, k := range c.table.owners {
		if c == other {
			continue
		}
		select {
		case <-other.closed:
			delete(c.table.owners, other)
			continue
		default:
		}
		if (key.Path != "" && key.Path == k.Path) || (key.ID != "" && key.ID == k.ID && key.Cwd == k.Cwd) || (key.file != nil && k.file != nil && os.SameFile(key.file, k.file)) {
			return ErrPiInUse
		}
	}
	c.table.owners[c] = key
	return nil
}

func (c *PiClaim) Move(key PiIdentity) error {
	c.table.mu.Lock()
	defer c.table.mu.Unlock()
	if _, ok := c.table.owners[c]; !ok {
		return errors.New("session owner exited")
	}
	return c.setLocked(key)
}

// BindID is called under the pane lock. No file lookup or callbacks here.
func (c *PiClaim) BindID(id string) error {
	c.table.mu.Lock()
	defer c.table.mu.Unlock()
	key, ok := c.table.owners[c]
	if !ok {
		return errors.New("session owner exited")
	}
	if key.ID == id {
		return nil
	}
	return c.setLocked(PiIdentity{Cwd: key.Cwd, ID: id})
}

func (c *PiClaim) Release() {
	if c == nil {
		return
	}
	c.table.mu.Lock()
	delete(c.table.owners, c)
	c.table.mu.Unlock()
}
