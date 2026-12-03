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

// Size is a webp copy of a page scaled down to at most Width pixels wide.
type Size struct {
	Width   int
	Quality int
}

var (
	// Thumb is the shelf thumbnail and the placeholder shown while a page loads.
	Thumb = Size{Width: 640, Quality: 80}
	// Screen is what phones read instead of the original.
	Screen = Size{Width: 1600, Quality: 82}
)

const tmpSuffix = ".tmp.webp"

// Cache holds the webp copies of pages, made with ffmpeg.
type Cache struct {
	dir     string
	slots   chan struct{}
	mu      sync.Mutex
	pending map[string]chan struct{}
	failed  map[string]bool
}

func NewCache(dir string) *Cache {
	return new(Cache{
		dir:     dir,
		slots:   make(chan struct{}, 2),
		pending: map[string]chan struct{}{},
		failed:  map[string]bool{},
	})
}

// Get returns the cached copy of src at size, making it on first use.
func (c *Cache) Get(src, key string, size Size) (string, bool) {
	out := filepath.Join(c.dir, CopyName(src, key, size))

	c.mu.Lock()
	if _, err := os.Stat(out); err == nil {
		c.mu.Unlock()
		return out, true
	}
	if c.failed[out] {
		c.mu.Unlock()
		return out, false
	}
	done, running := c.pending[out]
	if !running {
		done = make(chan struct{})
		c.pending[out] = done
		go c.build(src, out, size, done)
	}
	c.mu.Unlock()

	<-done
	_, err := os.Stat(out)
	return out, err == nil
}

// build makes out and then releases everyone waiting on done.
func (c *Cache) build(src, out string, size Size, done chan struct{}) {
	ok := c.generate(src, out, size)
	c.mu.Lock()
	delete(c.pending, out)
	if !ok {
		c.failed[out] = true
	}
	c.mu.Unlock()
	close(done)
}

func (c *Cache) generate(src, out string, size Size) bool {
	c.slots <- struct{}{}
	defer func() { <-c.slots }()

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	tmp := out + tmpSuffix
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-y", "-i", src,
		"-vf", fmt.Sprintf("scale='min(%d,iw)':-2", size.Width),
		"-frames:v", "1", "-c:v", "libwebp", "-quality", strconv.Itoa(size.Quality), tmp)
	if msg, err := cmd.CombinedOutput(); err != nil {
		slog.Error("resize failed", "src", src, "width", size.Width, "err", err, "output", string(msg))
		os.Remove(tmp)
		return false
	}
	if err := os.Rename(tmp, out); err != nil {
		slog.Error("resize rename failed", "err", err)
		return false
	}
	return true
}

// CopyName is the cache file name of src at size. key changes whenever the file does.
func CopyName(src, key string, size Size) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s\x00%s\x00%d", src, key, size.Width)
	return strconv.FormatUint(h.Sum64(), 36) + ".webp"
}

// Prune deletes copies, and leftover temp files, of pages that were removed, moved or replaced.
func (c *Cache) Prune(keep map[string]bool) {
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || keep[name] {
			continue
		}
		out := filepath.Join(c.dir, strings.TrimSuffix(name, tmpSuffix))
		if _, running := c.pending[out]; running {
			continue
		}
		os.Remove(filepath.Join(c.dir, name))
	}
}
