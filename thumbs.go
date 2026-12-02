package main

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

type thumbs struct {
	dir     string
	slots   chan struct{}
	mu      sync.Mutex
	pending map[string]chan struct{}
}

func newThumbs(dir string) *thumbs {
	return &thumbs{dir: dir, slots: make(chan struct{}, 2), pending: map[string]chan struct{}{}}
}

// get returns the cached webp thumbnail for src, generating it with ffmpeg on first use.
func (t *thumbs) get(src, key string) (string, bool) {
	out := filepath.Join(t.dir, thumbName(src, key))

	t.mu.Lock()
	if _, err := os.Stat(out); err == nil {
		t.mu.Unlock()
		return out, true
	}
	done, running := t.pending[out]
	if !running {
		done = make(chan struct{})
		t.pending[out] = done
		go func() {
			t.generate(src, out)
			t.mu.Lock()
			delete(t.pending, out)
			t.mu.Unlock()
			close(done)
		}()
	}
	t.mu.Unlock()

	<-done
	_, err := os.Stat(out)
	return out, err == nil
}

func (t *thumbs) generate(src, out string) {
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

func thumbName(src, key string) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s\x00%s\x00%d", src, key, thumbWidth)
	return strconv.FormatUint(h.Sum64(), 36) + ".webp"
}

// prune deletes thumbnails whose page was removed, moved or replaced.
func (t *thumbs) prune(keep map[string]bool) {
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
