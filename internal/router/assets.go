package router

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

var versionedAsset = regexp.MustCompile(`^/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(js|css)$`)

// Only Vite's content-hashed bundles are immutable. Keep Gin's original static
// handler for other files, old releases without sidecars and range requests.
func serveAssets(r *gin.Engine, dir string) {
	assets := r.Group("/assets", func(c *gin.Context) {
		path := c.Param("filepath")
		if !versionedAsset.MatchString(path) {
			return
		}
		c.Writer.Header().Add("Vary", "Accept-Encoding")
		if c.GetHeader("Range") != "" || !acceptsGzip(c.GetHeader("Accept-Encoding")) {
			return
		}
		name := path[1:]
		f, err := os.Open(filepath.Join(dir, name+".gz"))
		if err != nil {
			return
		}
		defer f.Close()
		stat, err := f.Stat()
		if err != nil || !stat.Mode().IsRegular() {
			return
		}
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		c.Header("Content-Encoding", "gzip")
		c.Header("Content-Length", strconv.FormatInt(stat.Size(), 10))
		http.ServeContent(c.Writer, c.Request, name, stat.ModTime(), f)
		c.Abort()
	})
	assets.Static("", dir)
}

func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		encoding, weight, weighted := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(encoding), "gzip") {
			continue
		}
		if !weighted {
			return true
		}
		key, value, _ := strings.Cut(weight, "=")
		q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		return strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1
	}
	return false
}

// The shell points to a specific set of hashed bundles. Never let a browser
// reuse that document after an upgrade, even for bookmarked detail routes.
func serveAppEntry(c *gin.Context, path string) {
	// Revalidation permits a reload of / to replace a pre-upgrade cached
	// document. Other deep links can be discarded entirely.
	if c.Request.URL.Path == "/" {
		c.Header("Cache-Control", "no-cache, max-age=0, must-revalidate")
	} else {
		c.Header("Cache-Control", "no-store, max-age=0")
	}
	c.File(path)
}
