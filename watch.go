package main

import (
	"io/fs"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

// hub fans out "library changed" signals to connected event streams.
type hub struct {
	mu   sync.Mutex
	subs map[chan struct{}]struct{}
}

func (h *hub) subscribe() (<-chan struct{}, func()) {
	c := make(chan struct{}, 1)
	h.mu.Lock()
	h.subs[c] = struct{}{}
	h.mu.Unlock()
	return c, func() {
		h.mu.Lock()
		delete(h.subs, c)
		h.mu.Unlock()
	}
}

func (h *hub) notify() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.subs {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// syncWatches makes w watch exactly the non-hidden directories under dir.
// inotify is not recursive, and moved or deleted folders leave stale watches behind.
func syncWatches(w *fsnotify.Watcher, dir string) {
	want := map[string]bool{}
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if p != dir && strings.HasPrefix(d.Name(), ".") {
			return filepath.SkipDir
		}
		want[filepath.Clean(p)] = true
		return nil
	})
	for _, p := range w.WatchList() {
		if !want[filepath.Clean(p)] {
			_ = w.Remove(p)
		}
	}
	for p := range want {
		if err := w.Add(p); err != nil {
			slog.Error("watch", "dir", p, "err", err)
		}
	}
}

// watch calls onChange, debounced, after anything under dir is added, removed, renamed or written.
func watch(dir string, onChange func()) error {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	syncWatches(w, dir)

	changed := make(chan struct{}, 1)
	go func() {
		for range changed {
			syncWatches(w, dir)
			onChange()
		}
	}()

	go func() {
		var debounce *time.Timer
		for {
			select {
			case _, ok := <-w.Events:
				if !ok {
					return
				}
				if debounce != nil {
					debounce.Stop()
				}
				debounce = time.AfterFunc(700*time.Millisecond, func() {
					select {
					case changed <- struct{}{}:
					default:
					}
				})
			case err, ok := <-w.Errors:
				if !ok {
					return
				}
				slog.Error("watch", "err", err)
			}
		}
	}()
	return nil
}
