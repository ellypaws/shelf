package main

import (
	"cmp"
	"embed"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

//go:embed all:dist
var dist embed.FS

const immutable = "public, max-age=31536000, immutable"

func main() {
	port := cmp.Or(os.Getenv("PORT"), "32116")
	booksDir := cmp.Or(os.Getenv("BOOKS_DIR"), "books")
	cacheDir := cmp.Or(os.Getenv("CACHE_DIR"), "cache")
	for _, d := range []string{booksDir, cacheDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			slog.Error("mkdir", "dir", d, "err", err)
			os.Exit(1)
		}
	}
	root, err := os.OpenRoot(booksDir)
	if err != nil {
		slog.Error("open books", "err", err)
		os.Exit(1)
	}

	lib := newLibrary(root)
	th := newThumbs(cacheDir)
	events := &hub{subs: map[chan struct{}]struct{}{}}
	onChange := func() {
		lib.scan()
		keep := map[string]bool{}
		for _, p := range lib.paths() {
			keep[thumbName(filepath.Join(booksDir, filepath.FromSlash(p.Path)), p.Key)] = true
		}
		th.prune(keep)
		events.notify()
	}
	if err := watch(booksDir, onChange); err != nil {
		slog.Error("watch books", "err", err)
	}
	go onChange()
	web, _ := fs.Sub(dist, "dist")

	mux := http.NewServeMux()
	mux.HandleFunc("GET /_api/books", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(lib.scan())
	})

	mux.HandleFunc("GET /_api/events", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		rc := http.NewResponseController(w)
		changes, unsubscribe := events.subscribe()
		defer unsubscribe()
		ping := time.NewTicker(25 * time.Second)
		defer ping.Stop()
		send := func(msg string) bool {
			if _, err := w.Write([]byte(msg)); err != nil {
				return false
			}
			return rc.Flush() == nil
		}
		if !send(": open\n\n") {
			return
		}
		for {
			select {
			case <-r.Context().Done():
				return
			case <-changes:
				if !send("data: books\n\n") {
					return
				}
			case <-ping.C:
				if !send(": ping\n\n") {
					return
				}
			}
		}
	})

	mux.HandleFunc("GET /_img/{slug}/{file}", func(w http.ResponseWriter, r *http.Request) {
		p, ok := lib.lookup(r.PathValue("slug"), r.PathValue("file"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		f, err := root.Open(p.Path)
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
		w.Header().Set("Cache-Control", immutable)
		http.ServeContent(w, r, info.Name(), info.ModTime(), f)
	})

	mux.HandleFunc("GET /_thumb/{slug}/{file}", func(w http.ResponseWriter, r *http.Request) {
		p, ok := lib.lookup(r.PathValue("slug"), r.PathValue("file"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		src := filepath.Join(booksDir, filepath.FromSlash(p.Path))
		if out, ok := th.get(src, p.Key); ok {
			w.Header().Set("Cache-Control", immutable)
			http.ServeFile(w, r, out)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		http.ServeFile(w, r, src)
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/")
		if info, err := fs.Stat(web, name); name != "" && name != "index.html" && err == nil && !info.IsDir() {
			w.Header().Set("Cache-Control", immutable)
			http.ServeFileFS(w, r, web, name)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		index, err := fs.ReadFile(web, "index.html")
		if err != nil {
			http.Error(w, "frontend not built", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Vary", "User-Agent")
		p := previewFor(lib.list(), r.URL.Path)
		if p.single && isDiscord(r) {
			http.Redirect(w, r, p.image(), http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		page := strings.Replace(string(index), "<title>"+siteTitle+"</title>", headTags(r, p), 1)
		_, _ = io.WriteString(w, page)
	})

	slog.Info("comic listening", "port", port, "books", booksDir)
	srv := new(http.Server{Addr: ":" + port, Handler: mux, ReadHeaderTimeout: 10 * time.Second})
	if err := srv.ListenAndServe(); err != nil {
		slog.Error("serve", "err", err)
		os.Exit(1)
	}
}
