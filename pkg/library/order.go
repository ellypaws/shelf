package library

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"math/rand/v2"
	"path"
	"slices"
	"strings"
	"time"
)

// Values of new_sort, deciding where books the root layout hasn't seen yet are inserted.
const (
	sortAlphabetical = "alphabetical"
	sortAppend       = "append"
	sortPrepend      = "prepend"
	sortDateAdded    = "date_added"
	sortDateModified = "date_modified"
	sortRandom       = "random"
)

var newSorts = []string{sortAlphabetical, sortAppend, sortPrepend, sortDateAdded, sortDateModified, sortRandom}

// shelfOrder is the root layout.json. The server rewrites it after every scan, so it always
// lists each book or collection exactly once.
type shelfOrder struct {
	NewSort  string       `json:"new_sort"`
	Books    []orderEntry `json:"books"`
	Invalid  []orderEntry `json:"invalid_books"`
	Disabled []orderEntry `json:"disabled_books"`
}

type orderEntry struct {
	Path         string    `json:"path"`
	Title        string    `json:"title"`
	Slug         string    `json:"slug"`
	DateAdded    time.Time `json:"date_added,omitzero"`
	DateModified time.Time `json:"date_modified,omitzero"`
	DateDeleted  time.Time `json:"date_deleted,omitzero"`
	Disabled     bool      `json:"disabled"`
}

// unit is one item of the main shelf: a book on its own, or every book of a collection.
type unit struct {
	path       string
	title      string
	slug       string
	modified   time.Time
	collection *Collection
	books      []int
}

func (l *Library) unitsOf(all []found) []*unit {
	var units []*unit
	byPath := map[string]*unit{}
	for i, f := range all {
		key, title, slug := f.book.Path, f.book.Title, f.book.Slug
		if c := f.book.Collection; c != nil {
			key, title, slug = c.Path, c.Title, c.Slug
		}
		u, ok := byPath[key]
		if !ok {
			u = new(unit{path: key, title: title, slug: slug, collection: f.book.Collection})
			if info, err := l.root.Stat(key); err == nil {
				u.modified = info.ModTime().UTC().Truncate(time.Second)
			}
			byPath[key] = u
			units = append(units, u)
		}
		u.books = append(u.books, i)
	}
	return units
}

// readOrder returns the root layout and its bytes as read. A file that fails to parse keeps the
// last good layout and is never overwritten, so a half-finished edit is not lost.
func (l *Library) readOrder() (shelfOrder, []byte, bool) {
	data, err := l.root.ReadFile(LayoutFile)
	if errors.Is(err, fs.ErrNotExist) {
		return shelfOrder{}, nil, true
	}
	if err != nil {
		slog.Error("read layout", "err", err)
		return l.order, nil, false
	}
	var o shelfOrder
	if err := json.Unmarshal(data, &o); err != nil {
		if !bytes.Equal(data, l.badOrder) {
			slog.Error("parse layout", "file", LayoutFile, "err", err)
			l.badOrder = data
		}
		return l.order, data, false
	}
	l.badOrder = nil
	return o, data, true
}

func (l *Library) writeOrder(o shelfOrder, old []byte) {
	data, err := json.MarshalIndent(o, "", "  ")
	if err != nil {
		slog.Error("encode layout", "err", err)
		return
	}
	data = append(data, '\n')
	if bytes.Equal(data, old) {
		return
	}
	if err := l.root.WriteFile(LayoutFile, data, 0o644); err != nil {
		slog.Error("write layout", "err", err)
	}
}

// reconcile matches every entry to a unit by path and files it under books, disabled_books or
// invalid_books. Entries keep their position unless they move between lists. Units no entry
// names, and entries returning to books, are inserted by new_sort.
func reconcile(o shelfOrder, units []*unit, now time.Time) shelfOrder {
	if !slices.Contains(newSorts, o.NewSort) {
		o.NewSort = sortAlphabetical
	}
	byPath := map[string]*unit{}
	for _, u := range units {
		byPath[u.path] = u
	}
	claimed := map[string]bool{}

	// resolve finds the entry's unit, falling back to a title match for an entry without a path.
	// ok is false for a second entry naming a folder that is already listed.
	resolve := func(e orderEntry) (orderEntry, *unit, bool) {
		e.Path = strings.Trim(e.Path, "/")
		if e.Path != "" {
			e.Path = path.Clean(e.Path)
		} else if i := slices.IndexFunc(units, func(u *unit) bool {
			return !claimed[u.path] && strings.EqualFold(u.title, strings.TrimSpace(e.Title))
		}); i >= 0 {
			e.Path = units[i].path
		}
		if e.Path != "" && claimed[e.Path] {
			return e, nil, false
		}
		u := byPath[e.Path]
		if u == nil {
			if e.DateDeleted.IsZero() {
				e.DateDeleted = now
			}
			if e.Path != "" {
				claimed[e.Path] = true
			}
			return e, nil, true
		}
		claimed[e.Path] = true
		e.DateDeleted = time.Time{}
		e.DateModified = u.modified
		if e.DateAdded.IsZero() {
			e.DateAdded = now
		}
		// A collection's own layout names it, so these only mirror it.
		if u.collection != nil || strings.TrimSpace(e.Title) == "" {
			e.Title = u.title
		}
		if u.collection != nil {
			e.Slug = u.slug
		}
		return e, u, true
	}

	books, disabled, invalid := []orderEntry{}, []orderEntry{}, []orderEntry{}
	var pending []orderEntry
	file := func(e orderEntry, u *unit, stays bool) {
		switch {
		case u == nil:
			invalid = append(invalid, e)
		case e.Disabled:
			disabled = append(disabled, e)
		case stays:
			books = append(books, e)
		default:
			pending = append(pending, e)
		}
	}
	for _, e := range o.Books {
		if e, u, ok := resolve(e); ok {
			file(e, u, true)
		}
	}
	for _, list := range [][]orderEntry{o.Disabled, o.Invalid} {
		for _, e := range list {
			if e, u, ok := resolve(e); ok {
				file(e, u, false)
			}
		}
	}
	for _, u := range units {
		if !claimed[u.path] {
			claimed[u.path] = true
			pending = append(pending, orderEntry{
				Path:         u.path,
				Title:        u.title,
				Slug:         u.slug,
				DateAdded:    now,
				DateModified: u.modified,
			})
		}
	}

	o.Books = insertNew(books, pending, o.NewSort)
	o.Disabled = disabled
	o.Invalid = invalid
	return o
}

// insertNew places each pending entry right after the last book that sorts before it, so a list
// arranged by hand keeps its shape. Dates sort newest first.
func insertNew(books, pending []orderEntry, mode string) []orderEntry {
	after := func(before func(orderEntry) bool) int {
		for i, book := range slices.Backward(books) {
			if before(book) {
				return i + 1
			}
		}
		return 0
	}
	for k, e := range pending {
		var at int
		switch mode {
		case sortAppend:
			at = len(books)
		case sortPrepend:
			at = k
		case sortAlphabetical:
			at = after(func(b orderEntry) bool { return naturalCompare(b.Title, e.Title) <= 0 })
		case sortDateAdded:
			at = after(func(b orderEntry) bool { return !b.DateAdded.Before(e.DateAdded) })
		case sortDateModified:
			at = after(func(b orderEntry) bool { return !b.DateModified.Before(e.DateModified) })
		case sortRandom:
			at = rand.IntN(len(books) + 1)
		}
		books = slices.Insert(books, at, e)
	}
	return books
}

// applyOrder puts the books in layout order, disabled ones last and hidden, and applies the
// titles and slugs the layout gives standalone books.
func applyOrder(o shelfOrder, units []*unit, all []found) []found {
	byPath := map[string]*unit{}
	for _, u := range units {
		byPath[u.path] = u
	}
	out := make([]found, 0, len(all))
	emit := func(entries []orderEntry, hidden bool) {
		for _, e := range entries {
			u := byPath[e.Path]
			if u == nil {
				continue
			}
			for _, i := range u.books {
				f := all[i]
				f.book.Hidden = hidden
				if u.collection == nil {
					f.book.Title = e.Title
					f.book.Slug = e.Slug
				}
				out = append(out, f)
			}
		}
	}
	emit(o.Books, false)
	emit(o.Disabled, true)
	return out
}

// recordSlugs writes each standalone book's final slug back to its entry.
func recordSlugs(o *shelfOrder, books []Book) {
	slugs := map[string]string{}
	for _, b := range books {
		if b.Collection == nil {
			slugs[b.Path] = b.Slug
		}
	}
	for _, list := range [][]orderEntry{o.Books, o.Disabled} {
		for i := range list {
			if s, ok := slugs[list[i].Path]; ok {
				list[i].Slug = s
			}
		}
	}
}
