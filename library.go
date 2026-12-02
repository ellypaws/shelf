package main

import (
	"cmp"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io/fs"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"

	_ "golang.org/x/image/webp"
	"golang.org/x/text/unicode/norm"
)

type Page struct {
	File string `json:"file"`
	W    int    `json:"w"`
	H    int    `json:"h"`
	V    string `json:"v"`
}

type Book struct {
	Title  string `json:"title"`
	Path   string `json:"path"`
	Slug   string `json:"slug"`
	RTL    bool   `json:"rtl"`
	Scroll bool   `json:"scroll"`
	Pages  []Page `json:"pages"`
}

// pageFile is a page as stored on disk. Path is relative to the books root.
type pageFile struct {
	Path string
	Key  string
}

type size struct {
	key  string
	w, h int
}

var imageExt = []string{".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}

type library struct {
	root  *os.Root
	mu    sync.Mutex
	files map[string]map[string]pageFile
	sizes map[string]size
	books []Book
}

func newLibrary(root *os.Root) *library {
	return &library{root: root, files: map[string]map[string]pageFile{}, sizes: map[string]size{}}
}

// scan treats every folder that directly holds images as a book, at any depth.
func (l *library) scan() []Book {
	l.mu.Lock()
	defer l.mu.Unlock()

	sizes := map[string]size{}
	type found struct {
		book  Book
		pages map[string]pageFile
	}
	var all []found
	var walk func(dir string)
	walk = func(dir string) {
		entries, err := fs.ReadDir(l.root.FS(), dir)
		if err != nil {
			return
		}
		slices.SortFunc(entries, func(a, b fs.DirEntry) int { return naturalCompare(a.Name(), b.Name()) })
		book := Book{Title: path.Base(dir), Path: dir, Pages: []Page{}}
		pages := map[string]pageFile{}
		for _, e := range entries {
			name := e.Name()
			lower := strings.ToLower(name)
			marker := strings.TrimSuffix(strings.TrimPrefix(lower, "."), ".txt")
			if strings.HasPrefix(name, ".") && lower != ".rtl" && lower != ".scroll" {
				continue
			}
			if e.IsDir() {
				walk(path.Join(dir, name))
				continue
			}
			if marker == "rtl" {
				book.RTL = true
				continue
			}
			if marker == "scroll" {
				book.Scroll = true
				continue
			}
			if !slices.Contains(imageExt, path.Ext(lower)) {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			rel := path.Join(dir, name)
			key := strconv.FormatInt(info.ModTime().UnixMilli(), 36) + strconv.FormatInt(info.Size(), 36)
			w, h := l.measure(sizes, rel, key)
			pages[name] = pageFile{Path: rel, Key: key}
			book.Pages = append(book.Pages, Page{File: name, W: w, H: h, V: key})
		}
		if dir != "." && len(book.Pages) > 0 {
			all = append(all, found{book, pages})
		}
	}
	walk(".")

	slices.SortFunc(all, func(a, b found) int { return naturalCompare(a.book.Path, b.book.Path) })
	books := make([]Book, 0, len(all))
	files := map[string]map[string]pageFile{}
	for _, f := range all {
		slug := slugify(f.book.Title)
		if files[slug] != nil {
			slug = slugify(f.book.Path)
		}
		base := slug
		for n := 2; files[slug] != nil; n++ {
			slug = fmt.Sprintf("%s-%d", base, n)
		}
		f.book.Slug = slug
		files[slug] = f.pages
		books = append(books, f.book)
	}
	l.files = files
	l.sizes = sizes
	l.books = books
	return books
}

// list returns the books from the latest scan without touching the disk.
func (l *library) list() []Book {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.books
}

// paths lists every page currently in the library, relative to the books root.
func (l *library) paths() []pageFile {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []pageFile
	for _, pages := range l.files {
		for _, p := range pages {
			out = append(out, p)
		}
	}
	return out
}

func (l *library) measure(next map[string]size, rel, key string) (int, int) {
	if s, ok := l.sizes[rel]; ok && s.key == key {
		next[rel] = s
		return s.w, s.h
	}
	s := size{key: key}
	if f, err := l.root.Open(rel); err == nil {
		if cfg, _, err := image.DecodeConfig(f); err == nil {
			s.w, s.h = cfg.Width, cfg.Height
		}
		f.Close()
	}
	next[rel] = s
	return s.w, s.h
}

// lookup finds a page by slug and file name, rescanning once so new uploads resolve.
func (l *library) lookup(slug, file string) (pageFile, bool) {
	find := func() (pageFile, bool) {
		l.mu.Lock()
		defer l.mu.Unlock()
		p, ok := l.files[slug][file]
		return p, ok
	}
	if p, ok := find(); ok {
		return p, true
	}
	l.scan()
	return find()
}

func slugify(s string) string {
	return cmp.Or(slugWords(s), "book")
}

// slugWords is s as lowercase ASCII words joined by dashes, empty when s has none.
func slugWords(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range norm.NFKD.String(s) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		r = unicode.ToLower(r)
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			dash = false
			b.WriteRune(r)
		} else {
			dash = true
		}
	}
	return b.String()
}

// naturalCompare orders "page 2" before "page 10", ignoring case.
func naturalCompare(a, b string) int {
	a, b = strings.ToLower(a), strings.ToLower(b)
	for a != "" && b != "" {
		da, db := digitPrefix(a), digitPrefix(b)
		if da > 0 && db > 0 {
			na := strings.TrimLeft(a[:da], "0")
			nb := strings.TrimLeft(b[:db], "0")
			if c := len(na) - len(nb); c != 0 {
				return c
			}
			if c := strings.Compare(na, nb); c != 0 {
				return c
			}
			a, b = a[da:], b[db:]
			continue
		}
		if a[0] != b[0] {
			return int(a[0]) - int(b[0])
		}
		a, b = a[1:], b[1:]
	}
	return len(a) - len(b)
}

func digitPrefix(s string) int {
	n := 0
	for n < len(s) && s[n] >= '0' && s[n] <= '9' {
		n++
	}
	return n
}
