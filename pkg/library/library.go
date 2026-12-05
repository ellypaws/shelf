package library

import (
	"cmp"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io/fs"
	"maps"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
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
	// Lead books stand for their collection on the shelf.
	Lead       bool        `json:"lead,omitempty"`
	Collection *Collection `json:"collection,omitempty"`
	// Hidden books are disabled in the root layout: left off every shelf but still readable.
	Hidden bool `json:"hidden,omitempty"`
}

// PageFile is a page as stored on disk. Path is relative to the books root.
type PageFile struct {
	Path string
	Key  string
	W    int
}

type size struct {
	key  string
	w, h int
}

// found is a book from a scan before slugs are assigned.
type found struct {
	book  Book
	pages map[string]PageFile
}

var imageExt = []string{".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}

type Library struct {
	root  *os.Root
	mu    sync.Mutex
	files map[string]map[string]PageFile
	sizes map[string]size
	books []Book
	// order is the last root layout that parsed, and badOrder the bytes of one that didn't.
	order    shelfOrder
	badOrder []byte
}

func New(root *os.Root) *Library {
	return new(Library{root: root, files: map[string]map[string]PageFile{}, sizes: map[string]size{}})
}

// Scan treats every folder that directly holds images as a book, at any depth, orders them by
// the root layout.json and rewrites that file when the books on disk no longer match it.
func (l *Library) Scan() []Book {
	l.mu.Lock()
	defer l.mu.Unlock()

	sizes := map[string]size{}
	var collections []string
	all := l.walk(".", sizes, nil, &collections)

	slices.SortFunc(all, func(a, b found) int { return naturalCompare(a.book.Path, b.book.Path) })
	for _, dir := range collections {
		// The outermost layout owns everything below it.
		if slices.ContainsFunc(collections, func(o string) bool { return strings.HasPrefix(dir, o+"/") }) {
			continue
		}
		if cfg, ok := l.collectionAt(dir); ok {
			all = arrange(dir, cfg, all)
		}
	}
	units := l.unitsOf(all)
	order, raw, writable := l.readOrder()
	order = reconcile(order, units, time.Now().UTC().Truncate(time.Second))
	all = applyOrder(order, units, all)

	books := make([]Book, 0, len(all))
	files := map[string]map[string]PageFile{}
	// Slugs a layout names are claimed first, so generated slugs step around them.
	claimed := map[string]int{}
	for i, f := range all {
		if s := SlugWords(f.book.Slug); s != "" {
			if _, ok := claimed[s]; !ok {
				claimed[s] = i
				files[s] = f.pages
			}
		}
	}
	for i, f := range all {
		if at, ok := claimed[SlugWords(f.book.Slug)]; ok && at == i {
			f.book.Slug = SlugWords(f.book.Slug)
			books = append(books, f.book)
			continue
		}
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
	recordSlugs(&order, books)
	if writable {
		l.writeOrder(order, raw)
	}
	l.order = order
	l.files = files
	l.sizes = sizes
	l.books = books
	return books
}

// walk appends the book in dir, if any, and every book below it to all.
func (l *Library) walk(dir string, sizes map[string]size, all []found, collections *[]string) []found {
	entries, err := fs.ReadDir(l.root.FS(), dir)
	if err != nil {
		return all
	}
	slices.SortFunc(entries, func(a, b fs.DirEntry) int { return naturalCompare(a.Name(), b.Name()) })
	book := Book{Title: path.Base(dir), Path: dir, Pages: []Page{}}
	pages := map[string]PageFile{}
	for _, e := range entries {
		name := e.Name()
		lower := strings.ToLower(name)
		marker := strings.TrimSuffix(strings.TrimPrefix(lower, "."), ".txt")
		if strings.HasPrefix(name, ".") && lower != ".rtl" && lower != ".scroll" {
			continue
		}
		if e.IsDir() {
			all = l.walk(path.Join(dir, name), sizes, all, collections)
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
		pages[name] = PageFile{Path: rel, Key: key, W: w}
		book.Pages = append(book.Pages, Page{File: name, W: w, H: h, V: key})
	}
	if dir != "." && len(book.Pages) > 0 {
		all = append(all, found{book, pages})
	}
	if _, ok := l.collectionAt(dir); ok && dir != "." {
		*collections = append(*collections, dir)
	}
	return all
}

// List returns the books from the latest scan without touching the disk.
func (l *Library) List() []Book {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.books
}

// Paths lists every page currently in the library, relative to the books root.
func (l *Library) Paths() []PageFile {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []PageFile
	for _, pages := range l.files {
		out = slices.AppendSeq(out, maps.Values(pages))
	}
	return out
}

func (l *Library) measure(next map[string]size, rel, key string) (int, int) {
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

// Lookup finds a page by slug and file name, rescanning once so new uploads resolve.
func (l *Library) Lookup(slug, file string) (PageFile, bool) {
	if p, ok := l.page(slug, file); ok {
		return p, true
	}
	l.Scan()
	return l.page(slug, file)
}

func (l *Library) page(slug, file string) (PageFile, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	p, ok := l.files[slug][file]
	return p, ok
}

func slugify(s string) string {
	return cmp.Or(SlugWords(s), "book")
}

// SlugWords is s as lowercase ASCII words joined by dashes, empty when s has none.
func SlugWords(s string) string {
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
	var n int
	for n < len(s) && s[n] >= '0' && s[n] <= '9' {
		n++
	}
	return n
}
