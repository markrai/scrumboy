package httpapi

import (
	"errors"
	"io/fs"
	"net/http"
	"regexp"
	"strings"

	"scrumboy/internal/store"
)

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/")

	// FIRST: Service worker (version-injected, must not be served as raw static file)
	if path == "mermaid-semantic-edges.json" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		s.serveMermaidSemanticEdges(w)
		return
	}

	if path == "sw.js" {
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(s.swJS)
		return
	}

	// SECOND: Handle real static assets (files that exist in webFS)
	// Only check when path is not empty (don't treat / as a static asset)
	if path != "" {
		if fi, err := fs.Stat(s.webFS, path); err == nil && !fi.IsDir() {
			if strings.HasPrefix(path, "dist/") {
				// no-store: prevents Cloudflare (and any CDN/proxy) from caching dist modules.
				// no-cache alone is insufficient — Cloudflare can still serve a stale edge copy
				// while only telling the browser to revalidate. Each deployment embeds new JS
				// files and they must be served fresh from the origin every time.
				w.Header().Set("Cache-Control", "no-store")
			}
			s.fileSrv.ServeHTTP(w, r)
			return
		}
	}

	// SECOND: Explicit entrypoints for creating anonymous boards
	// Only GET is allowed; other methods should not have side effects.
	if path == "temp" {
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		http.Redirect(w, r, "/anon", http.StatusFound)
		return
	}
	if path == "anon" {
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		if !s.admitAnonymousCreation(w, r) {
			return
		}
		project, err := s.anonymousBoardCreations.Create(s.requestContext(r))
		if errors.Is(err, store.ErrForbidden) {
			writeStoreErr(w, err, false)
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL", "failed to create board", nil)
			return
		}
		http.Redirect(w, r, "/"+project.Slug, http.StatusFound)
		return
	}

	// THIRD: Legacy /p/{id} route - redirect to canonical /{slug}
	if strings.HasPrefix(path, "p/") {
		idStr := strings.TrimPrefix(path, "p/")
		// Remove trailing slash if present
		idStr = strings.TrimSuffix(idStr, "/")
		projectID, ok := parseInt64(idStr)
		if ok {
			w.Header().Set("Cache-Control", "no-store")
			if s.mode == "anonymous" {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
				return
			}
			projectContext, err := s.store.GetProjectContextForRead(s.requestContext(r), projectID, s.storeMode())
			if err != nil {
				if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrUnauthorized) || errors.Is(err, store.ErrForbidden) {
					writeError(w, http.StatusNotFound, "NOT_FOUND", "project not found", nil)
					return
				}
				writeError(w, http.StatusInternalServerError, "INTERNAL", "failed to load project", nil)
				return
			}
			if err := s.authorizeNumericProjectRead(s.requestContext(r), projectContext.Project); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					writeError(w, http.StatusNotFound, "NOT_FOUND", "project not found", nil)
				} else {
					writeInternal(w, err)
				}
				return
			}
			http.Redirect(w, r, "/"+projectContext.Project.Slug, http.StatusFound)
			return
		}
		// If not a valid ID, fall through to SPA (might be a static file or other route)
	}

	// FOURTH: Localized landing routes in anonymous mode only.
	if s.handleLocalizedLanding(w, r, path) {
		return
	}

	// FIFTH: Root routing is idempotent in all modes
	if path == "" && s.fullModeLandingEnabled() {
		// Full Mode landing override owns only /. The workspace is /_app and
		// board URLs are unchanged; localized landing paths stay Anonymous-only.
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(s.workspaceLandingHTML)
		return
	}
	if path == "" && s.mode == "anonymous" {
		setApexLandingNegotiationHeaders(w)
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && s.landingHTMLByLocale != nil {
			if locale := negotiateLandingLocale(r, s.landingHTMLByLocale); locale != "" {
				http.Redirect(w, r, appendRawQuery("/"+locale+"/", r.URL.RawQuery), http.StatusFound)
				return
			}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(s.landingHTML)
		return
	}

	// SIXTH: Serve SPA index.html for all other routes
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(s.indexHTML)
}

func (s *Server) handleLocalizedLanding(w http.ResponseWriter, r *http.Request, path string) bool {
	if s.mode != "anonymous" {
		return false
	}

	locale, singleSegment := singleSegmentPath(path)
	if !singleSegment {
		return false
	}

	if locale == "en" {
		http.Redirect(w, r, appendRawQuery("/", r.URL.RawQuery), http.StatusMovedPermanently)
		return true
	}
	if locale == "pseudo" {
		http.NotFound(w, r)
		return true
	}

	html, ok := s.landingHTMLByLocale[locale]
	if !ok {
		return false
	}
	if !strings.HasSuffix(path, "/") {
		http.Redirect(w, r, appendRawQuery("/"+locale+"/", r.URL.RawQuery), http.StatusMovedPermanently)
		return true
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(html)
	return true
}

// fullModeLandingEnabled is the single effective landing-route decision: the
// landing flag has no effect outside Full Mode and is independent of the
// public-projects flag.
func (s *Server) fullModeLandingEnabled() bool {
	return s.mode == "full" && s.landingPageEnabled
}

// landingBrandLinkRe matches the header logo link emitted by
// landing.template.html. Anonymous Mode serves it unchanged (logo links to /);
// the Full Mode landing turns the logo itself into the /_app workspace entry,
// using the localized "Open app" label carried in data-workspace-label.
var landingBrandLinkRe = regexp.MustCompile(`<a class="brand" href="/" aria-label="[^"]*" data-workspace-label="([^"]*)">`)

func enableLandingWorkspaceEntry(landing []byte) []byte {
	return landingBrandLinkRe.ReplaceAll(landing, []byte(`<a class="brand" href="/_app" aria-label="$1" data-workspace-entry>`))
}

func singleSegmentPath(path string) (string, bool) {
	if path == "" {
		return "", false
	}
	trimmed := strings.TrimSuffix(path, "/")
	if trimmed == "" || strings.Contains(trimmed, "/") {
		return "", false
	}
	return trimmed, true
}

func appendRawQuery(targetPath, rawQuery string) string {
	if rawQuery == "" {
		return targetPath
	}
	return targetPath + "?" + rawQuery
}
