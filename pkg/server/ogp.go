package server

import (
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"

	"comic/pkg/library"
)

const siteTitle = "Read"

type preview struct {
	title string
	book  *library.Book
	page  int
	// single marks a link to one page rather than to the book.
	single bool
}

func (p preview) image() string {
	pg := p.book.Pages[p.page]
	return "/_img/" + p.book.Slug + "/" + url.PathEscape(pg.File) + "?v=" + pg.V
}

// isDiscord reports Discord's link crawler. A page link sent to it redirects to the image file,
// which Discord shows as a plain image with no card around it.
func isDiscord(r *http.Request) bool {
	return strings.Contains(r.UserAgent(), "Discordbot")
}

// headTags builds the <title> and Open Graph tags for a route, since link crawlers don't run the app.
func headTags(r *http.Request, p preview) string {
	base := origin(r)
	var b strings.Builder
	tag := func(property, content string) {
		b.WriteString(`<meta property="` + property + `" content="` + html.EscapeString(content) + `" />`)
	}
	b.WriteString("<title>" + html.EscapeString(p.title) + "</title>")
	tag("og:type", "website")
	tag("og:url", base+r.URL.EscapedPath())
	if p.book == nil {
		tag("og:title", p.title)
		return b.String()
	}
	if dir := path.Dir(p.book.Path); dir != "." {
		tag("og:site_name", strings.ReplaceAll(dir, "/", " / "))
	}
	tag("og:title", p.title)
	pages := len(p.book.Pages)
	if p.single {
		tag("og:description", fmt.Sprintf("Page %d of %d", p.page+1, pages))
	} else {
		desc := fmt.Sprintf("%d pages", pages)
		if pages == 1 {
			desc = "1 page"
		}
		if p.book.RTL {
			desc += ", right to left"
		}
		tag("og:description", desc)
	}
	pg := p.book.Pages[p.page]
	tag("og:image", base+p.image())
	if pg.W > 0 && pg.H > 0 {
		tag("og:image:width", strconv.Itoa(pg.W))
		tag("og:image:height", strconv.Itoa(pg.H))
	}
	b.WriteString(`<meta name="twitter:card" content="summary_large_image" />`)
	return b.String()
}

// previewFor mirrors the app's routes for canonical URLs. Fuzzy spellings fall back to the site preview.
func previewFor(books []library.Book, urlPath string) preview {
	segments := strings.Split(strings.Trim(urlPath, "/"), "/")
	site := preview{title: siteTitle}
	if len(segments) == 0 || segments[0] == "" {
		return site
	}
	if segments[0] == "shelf" {
		last := segments[len(segments)-1]
		// /shelf/<collection>/<book> features a book on the collection's shelf, while a collection
		// named last is featured on the shelf before it.
		inside := len(segments) > 2 && collectionNamed(books, segments[1]) != nil
		if c := collectionNamed(books, last); c != nil && !inside {
			return preview{title: c.Title}
		}
		if b := findSlug(books, []string{last}); b != nil {
			return preview{title: b.Title, book: b}
		}
		return site
	}
	if c := collectionNamed(books, segments[0]); c != nil && len(segments) == 1 {
		return preview{title: c.Title}
	}
	if folder, ok := folderAt(books, segments); ok {
		return preview{title: folder}
	}
	last := segments[len(segments)-1]
	n, err := strconv.Atoi(last)
	if len(segments) > 1 && err == nil {
		b := findSlug(books, segments[:len(segments)-1])
		if b == nil {
			return site
		}
		return preview{title: b.Title, book: b, page: min(max(n, 1), len(b.Pages)) - 1, single: true}
	}
	if b := findSlug(books, segments); b != nil {
		return preview{title: b.Title, book: b}
	}
	return site
}

func collectionNamed(books []library.Book, segment string) *library.Collection {
	want := library.SlugWords(segment)
	for _, b := range books {
		if b.Collection != nil && b.Collection.Slug == want {
			return b.Collection
		}
	}
	return nil
}

func findSlug(books []library.Book, segments []string) *library.Book {
	want := library.SlugWords(strings.Join(segments, " "))
	for i := range books {
		if books[i].Slug == want {
			return &books[i]
		}
	}
	return nil
}

// folderAt returns the name of the folder of books at segments, compared loosely like the app does.
func folderAt(books []library.Book, segments []string) (string, bool) {
	for _, b := range books {
		parts := strings.Split(b.Path, "/")
		if len(parts) <= len(segments) {
			continue
		}
		match := true
		for i, seg := range segments {
			if looseSlug(parts[i]) != looseSlug(seg) || looseSlug(seg) == "" && !strings.EqualFold(parts[i], seg) {
				match = false
				break
			}
		}
		if match {
			return parts[len(segments)-1], true
		}
	}
	return "", false
}

func looseSlug(s string) string {
	return strings.ReplaceAll(library.SlugWords(s), "-", "")
}

// origin is the public scheme and host. Crawlers need absolute image URLs, and the public site is https behind a proxy.
func origin(r *http.Request) string {
	host := r.Host
	if fwd := r.Header.Get("X-Forwarded-Host"); fwd != "" {
		host = fwd
	}
	name, _, err := net.SplitHostPort(host)
	if err != nil {
		name = host
	}
	if r.TLS == nil && (name == "localhost" || net.ParseIP(name).IsLoopback()) {
		return "http://" + host
	}
	return "https://" + host
}
