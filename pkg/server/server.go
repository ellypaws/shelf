package server

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"comic/pkg/library"
)

type server struct {
	booksDir string
	root     *os.Root
	lib      *library.Library
	copies   *library.Cache
	events   *hub
	web      fs.FS
	// rescanned wakes warm after each scan.
	rescanned chan struct{}
}

// New serves the library in booksDir with thumbnails cached in cacheDir and the frontend from web.
func New(booksDir, cacheDir string, web fs.FS) (*http.ServeMux, error) {
	for _, d := range []string{booksDir, cacheDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, fmt.Errorf("mkdir %s: %w", d, err)
		}
	}
	root, err := os.OpenRoot(booksDir)
	if err != nil {
		return nil, fmt.Errorf("open books: %w", err)
	}

	s := new(server{
		booksDir:  booksDir,
		root:      root,
		lib:       library.New(root),
		copies:    library.NewCache(cacheDir),
		events:    new(hub{subs: map[chan struct{}]struct{}{}}),
		web:       web,
		rescanned: make(chan struct{}, 1),
	})
	go s.warm()
	if err := library.Watch(booksDir, s.refresh); err != nil {
		slog.Error("watch books", "err", err)
	}
	go s.refresh()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /_api/books", s.books)
	mux.HandleFunc("GET /_api/events", s.stream)
	mux.HandleFunc("GET /_img/{slug}/{file}", s.image)
	mux.HandleFunc("GET /_thumb/{slug}/{file}", s.resized(library.Thumb))
	mux.HandleFunc("GET /_screen/{slug}/{file}", s.resized(library.Screen))
	mux.HandleFunc("GET /", s.index)
	return mux, nil
}

// refresh rescans the library, drops copies of pages that are gone, tells open readers and restarts warm.
func (s *server) refresh() {
	s.lib.Scan()
	keep := map[string]bool{}
	for _, p := range s.lib.Paths() {
		for _, size := range sizes(p) {
			keep[library.CopyName(s.source(p), p.Key, size)] = true
		}
	}
	s.copies.Prune(keep)
	s.events.notify()
	select {
	case s.rescanned <- struct{}{}:
	default:
	}
}

// sizes lists the copies a page gets. Pages already narrow enough have no screen copy.
func sizes(p library.PageFile) []library.Size {
	if p.W > library.Screen.Width {
		return []library.Size{library.Thumb, library.Screen}
	}
	return []library.Size{library.Thumb}
}

// warm makes every missing copy one at a time, thumbnails first, starting over after each scan.
// It holds at most one ffmpeg slot so pages requested by readers still get one.
func (s *server) warm() {
	for range s.rescanned {
		pages := s.lib.Paths()
	pass:
		for _, size := range []library.Size{library.Thumb, library.Screen} {
			for _, p := range pages {
				if len(s.rescanned) > 0 {
					break pass
				}
				if slices.Contains(sizes(p), size) {
					s.copies.Get(s.source(p), p.Key, size)
				}
			}
		}
	}
}

func (s *server) source(p library.PageFile) string {
	return filepath.Join(s.booksDir, filepath.FromSlash(p.Path))
}

func (s *server) books(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s.lib.Scan())
}

func (s *server) stream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	changes := s.events.subscribe()
	defer s.events.unsubscribe(changes)
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	if !send(w, rc, ": open\n\n") {
		return
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-changes:
			if !send(w, rc, "data: books\n\n") {
				return
			}
		case <-ping.C:
			if !send(w, rc, ": ping\n\n") {
				return
			}
		}
	}
}

func send(w io.Writer, rc *http.ResponseController, msg string) bool {
	if _, err := io.WriteString(w, msg); err != nil {
		return false
	}
	return rc.Flush() == nil
}

func (s *server) image(w http.ResponseWriter, r *http.Request) {
	p, ok := s.lib.Lookup(r.PathValue("slug"), r.PathValue("file"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := s.root.Open(p.Path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

// resized serves the page's copy at size, or the original when it has none.
func (s *server) resized(size library.Size) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := s.lib.Lookup(r.PathValue("slug"), r.PathValue("file"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		src := s.source(p)
		if slices.Contains(sizes(p), size) {
			if out, ok := s.copies.Get(src, p.Key, size); ok {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				http.ServeFile(w, r, out)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		http.ServeFile(w, r, src)
	}
}

func (s *server) index(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	if info, err := fs.Stat(s.web, name); name != "" && name != "index.html" && err == nil && !info.IsDir() {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeFileFS(w, r, s.web, name)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	index, err := fs.ReadFile(s.web, "index.html")
	if err != nil {
		http.Error(w, "frontend not built", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Vary", "User-Agent")
	p := previewFor(s.lib.List(), r.URL.Path)
	if p.single && isDiscord(r) {
		http.Redirect(w, r, p.image(), http.StatusFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	page := strings.Replace(string(index), "<title>"+siteTitle+"</title>", headTags(r, p), 1)
	_, _ = io.WriteString(w, page)
}
