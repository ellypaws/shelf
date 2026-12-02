package library

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"
)

// Watch calls onChange, debounced, after anything under dir is added, removed, renamed or written.
func Watch(dir string, onChange func()) error {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	syncWatches(w, dir)

	changed := make(chan struct{}, 1)
	go resync(w, dir, changed, onChange)
	go debounce(w, changed)
	return nil
}

func resync(w *fsnotify.Watcher, dir string, changed <-chan struct{}, onChange func()) {
	for range changed {
		syncWatches(w, dir)
		onChange()
	}
}

func debounce(w *fsnotify.Watcher, changed chan<- struct{}) {
	var timer *time.Timer
	for {
		select {
		case _, ok := <-w.Events:
			if !ok {
				return
			}
			if timer != nil {
				timer.Stop()
			}
			timer = time.AfterFunc(700*time.Millisecond, func() {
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
}

// syncWatches makes w watch exactly the non-hidden directories under dir.
// inotify is not recursive, and moved or deleted folders leave stale watches behind.
func syncWatches(w *fsnotify.Watcher, dir string) {
	want := map[string]bool{}
	addDirs(want, dir)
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

func addDirs(want map[string]bool, dir string) {
	want[filepath.Clean(dir)] = true
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			addDirs(want, filepath.Join(dir, e.Name()))
		}
	}
}
