package library

import (
	"cmp"
	"encoding/json"
	"io/fs"
	"path"
	"slices"
	"strings"
)

// LayoutFile is preferred when a folder holds more than one JSON file.
const LayoutFile = "layout.json"

// Collection groups the books under a layout folder into one shelf entry with its own shelf.
type Collection struct {
	Slug  string `json:"slug"`
	Title string `json:"title"`
	Path  string `json:"path"`
}

type collectionConfig struct {
	Slug  string        `json:"slug"`
	Title string        `json:"title"`
	Hide  []string      `json:"hide"`
	Books []entryConfig `json:"books"`
}

type entryConfig struct {
	Path    string   `json:"path"`
	Title   string   `json:"title"`
	Slug    string   `json:"slug"`
	Lead    bool     `json:"lead"`
	Pages   []string `json:"pages"`
	Exclude []string `json:"exclude"`
	From    string   `json:"from"`
	To      string   `json:"to"`
}

// collectionAt reads the layout in dir. A file that fails to parse falls through to the next.
func (l *Library) collectionAt(dir string) (collectionConfig, bool) {
	entries, err := fs.ReadDir(l.root.FS(), dir)
	if err != nil {
		return collectionConfig{}, false
	}
	var names []string
	for _, e := range entries {
		if name := e.Name(); !e.IsDir() && strings.EqualFold(path.Ext(name), ".json") {
			names = append(names, name)
		}
	}
	isLayout := func(name string) bool { return strings.EqualFold(name, LayoutFile) }
	slices.SortStableFunc(names, func(a, b string) int {
		if la, lb := isLayout(a), isLayout(b); la != lb {
			if la {
				return -1
			}
			return 1
		}
		return naturalCompare(a, b)
	})
	for _, name := range names {
		data, err := fs.ReadFile(l.root.FS(), path.Join(dir, name))
		if err != nil {
			continue
		}
		var c collectionConfig
		if json.Unmarshal(data, &c) == nil {
			return c, true
		}
	}
	return collectionConfig{}, false
}

type collected struct {
	rel  string
	page Page
	file PageFile
}

func stem(name string) string {
	return strings.TrimSuffix(name, path.Ext(name))
}

func matchAny(globs []string, rel string) bool {
	return slices.ContainsFunc(globs, func(g string) bool {
		ok, _ := path.Match(g, rel)
		return ok
	})
}

// arrange replaces the books under dir with the ones its layout describes and splices them back
// in where dir sorts, so a collection's books stay contiguous.
func arrange(dir string, cfg collectionConfig, all []found) []found {
	inside := func(p string) bool { return p == dir || strings.HasPrefix(p, dir+"/") }
	var pages []collected
	var rest []found
	for _, f := range all {
		if !inside(f.book.Path) {
			rest = append(rest, f)
			continue
		}
		for _, p := range f.book.Pages {
			file := f.pages[p.File]
			rel := strings.TrimPrefix(strings.TrimPrefix(file.Path, dir), "/")
			if !matchAny(cfg.Hide, rel) {
				pages = append(pages, collected{rel, p, file})
			}
		}
	}

	col := new(Collection{
		Slug:  cmp.Or(cfg.Slug, slugify(path.Base(dir))),
		Title: cmp.Or(cfg.Title, path.Base(dir)),
		Path:  dir,
	})
	used := map[string]bool{}
	var books []found
	add := func(book Book, picked []collected) {
		if len(picked) == 0 {
			return
		}
		book.Collection = col
		book.Pages = []Page{}
		files := map[string]PageFile{}
		for _, c := range picked {
			// Same-named pages from different folders would collide in the book's URLs.
			name := c.page.File
			if _, taken := files[name]; taken {
				name = strings.ReplaceAll(c.rel, "/", " - ")
			}
			c.page.File = name
			files[name] = c.file
			book.Pages = append(book.Pages, c.page)
		}
		books = append(books, found{book, files})
	}

	for _, e := range cfg.Books {
		base := strings.Trim(e.Path, "/")
		globs := e.Pages
		if len(globs) == 0 {
			globs = []string{"*"}
		}
		inRange := func(sub string) bool {
			name := stem(path.Base(sub))
			return (e.From == "" || naturalCompare(name, e.From) >= 0) &&
				(e.To == "" || naturalCompare(name, e.To) <= 0)
		}
		var picked []collected
		seen := map[string]bool{}
		for _, g := range globs {
			for _, c := range pages {
				sub := c.rel
				if base != "" {
					var ok bool
					if sub, ok = strings.CutPrefix(sub, base+"/"); !ok {
						continue
					}
				}
				if seen[c.rel] || matchAny(e.Exclude, sub) || !inRange(sub) {
					continue
				}
				if ok, _ := path.Match(g, sub); ok {
					seen[c.rel] = true
					used[c.rel] = true
					picked = append(picked, c)
				}
			}
		}
		title := cmp.Or(e.Title, path.Base(cmp.Or(base, dir)))
		// A book without a path still needs one below dir to scope under the collection.
		bookPath := path.Join(dir, cmp.Or(base, title))
		add(Book{Title: title, Path: bookPath, Slug: e.Slug, Lead: e.Lead}, picked)
	}

	byDir := map[string][]collected{}
	var dirs []string
	for _, c := range pages {
		if used[c.rel] {
			continue
		}
		d := path.Join(dir, path.Dir(c.rel))
		if _, ok := byDir[d]; !ok {
			dirs = append(dirs, d)
		}
		byDir[d] = append(byDir[d], c)
	}
	slices.SortFunc(dirs, naturalCompare)
	for _, d := range dirs {
		book := Book{Title: path.Base(d), Path: d}
		if d == dir {
			book.Path = path.Join(dir, book.Title)
		}
		add(book, byDir[d])
	}

	at := slices.IndexFunc(rest, func(f found) bool { return naturalCompare(f.book.Path, dir) > 0 })
	if at < 0 {
		at = len(rest)
	}
	return slices.Insert(rest, at, books...)
}
