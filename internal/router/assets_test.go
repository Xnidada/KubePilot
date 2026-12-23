package router

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestServeAssets(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, data []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	const bundle = "index-CPrRUJ13.js"
	const source = "export default 1"
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	if _, err := io.WriteString(w, source); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	write(bundle, []byte(source))
	write(bundle+".gz", buf.Bytes())
	write("legacy-12345678.js", []byte(source))
	write("plain.js", []byte(source))

	r := gin.New()
	serveAssets(r, dir)
	for _, tc := range []struct {
		name, encoding, method, interval string
		code                             int
		gzipped                          bool
	}{
		{bundle, "br, gzip", "GET", "", 200, true},
		{bundle, "GZIP; q=0.5", "HEAD", "", 200, true},
		{bundle, "gzip;q=0, br", "GET", "", 200, false},
		{bundle, "", "GET", "", 200, false},
		{bundle, "gzip", "GET", "bytes=0-2", 206, false},
		{"plain.js", "gzip", "GET", "", 200, false},
		{"legacy-12345678.js", "gzip", "GET", "", 200, false},
		{"missing-12345678.js", "gzip", "GET", "", 404, false},
	} {
		req := httptest.NewRequest(tc.method, "/assets/"+tc.name, nil)
		req.Header.Set("Accept-Encoding", tc.encoding)
		req.Header.Set("Range", tc.interval)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != tc.code || (rec.Header().Get("Content-Encoding") == "gzip") != tc.gzipped {
			t.Fatalf("%+v: %d %v", tc, rec.Code, rec.Header())
		}
		if tc.name == bundle && rec.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatal("missing Vary header")
		}
		if tc.gzipped && (!strings.Contains(rec.Header().Get("Content-Type"), "javascript") || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable")) {
			t.Fatalf("unexpected bundle headers: %v", rec.Header())
		}
		if tc.method == "HEAD" && rec.Body.Len() != 0 {
			t.Fatal("HEAD returned content")
		}
		if tc.code == 200 && tc.method == "GET" {
			want := []byte(source)
			if tc.gzipped {
				want = buf.Bytes()
			}
			if !bytes.Equal(rec.Body.Bytes(), want) {
				t.Fatalf("wrong representation for %+v", tc)
			}
		}
		if tc.code == 206 && rec.Body.String() != source[:3] {
			t.Fatalf("wrong range for %+v", tc)
		}
	}
}
func TestAppEntryCannotOutliveDeployment(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.html")
	if err := os.WriteFile(path, []byte("entry"), 0600); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.NoRoute(func(c *gin.Context) { serveAppEntry(c, path) })
	for _, url := range []string{"/", "/appstore", "/apps/detail/web?cluster=1&ns=test"} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", url, nil))
		directive := "no-store"
		if url == "/" {
			directive = "must-revalidate"
		}
		if !strings.Contains(rec.Header().Get("Cache-Control"), directive) || rec.Code != 200 || rec.Body.String() != "entry" {
			t.Fatalf("stale entry risk for %q: %d, %v", url, rec.Code, rec.Header())
		}
	}
}
