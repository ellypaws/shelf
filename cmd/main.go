package main

import (
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"time"

	"comic"
	"comic/pkg/server"
)

func main() {
	web, err := fs.Sub(comic.Dist, "dist")
	if err != nil {
		slog.Error("embed", "err", err)
		os.Exit(1)
	}
	mux, err := server.New("books", "cache", web)
	if err != nil {
		slog.Error("start", "err", err)
		os.Exit(1)
	}

	slog.Info("comic listening", "port", 32116)
	srv := new(http.Server{Addr: ":32116", Handler: mux, ReadHeaderTimeout: 10 * time.Second})
	if err := srv.ListenAndServe(); err != nil {
		slog.Error("serve", "err", err)
		os.Exit(1)
	}
}
