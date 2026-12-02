package library

import (
	"context"
	"fmt"
	"hash/fnv"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const thumbWidth = 640

type Thumbs struct {
	dir     string
	slots   chan struct{}
	mu      sync.Mutex
	pending map[string]chan struct{}
}

func NewThumbs(dir string) *Thumbs {
	return new(Thumbs{dir: dir, slots: make(chan struct{}, 2), pending: map[string]chan struct{}{}})
}

// Get returns the cached webp thumbnail for src, generating it with ffmpeg on first use.
func (t *Thumbs) Get(src, key string) (string, bool) {
	out := filepath.Join(t.dir, ThumbName(src, key))

	t.mu.Lock()
	if _, err := os.Stat(out); err == nil {
		t.mu.Unlock()
		return out, true
	}
	done, running := t.pending[out]
	if !running {
		done = make(chan struct{})
		t.pending[out] = done
		go t.build(src, out, done)
	}
	t.mu.Unlock()

	<-done
	_, err := os.Stat(out)
	return out, err == nil
}

// build generates out and then releases everyone waiting on done.
func (t *Thumbs) build(src, out string, done chan struct{}) {
	t.generate(src, out)
	t.mu.Lock()
	delete(t.pending, out)
	t.mu.Unlock()
	close(done)
}

func (t *Thumbs) generate(src, out string) {
	t.slots <- struct{}{}
	defer func() { <-t.slots }()

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	tmp := out + ".tmp.webp"
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-y", "-i", src,
		"-vf", fmt.Sprintf("scale='min(%d,iw)':-2", thumbWidth),
		"-frames:v", "1", "-c:v", "libwebp", "-quality", "80", tmp)
	if msg, err := cmd.CombinedOutput(); err != nil {
		slog.Error("thumbnail failed", "src", src, "err", err, "output", string(msg))
		os.Remove(tmp)
		return
	}
	if err := os.Rename(tmp, out); err != nil {
		slog.Error("thumbnail rename failed", "err", err)
	}
}

func ThumbName(src, key string) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s\x00%s\x00%d", src, key, thumbWidth)
	return strconv.FormatUint(h.Sum64(), 36) + ".webp"
}

// Prune deletes thumbnails whose page was removed, moved or replaced.
func (t *Thumbs) Prune(keep map[string]bool) {
	entries, err := os.ReadDir(t.dir)
	if err != nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasSuffix(name, ".tmp.webp") || keep[name] {
			continue
		}
		if _, running := t.pending[filepath.Join(t.dir, name)]; running {
			continue
		}
		os.Remove(filepath.Join(t.dir, name))
	}
}
