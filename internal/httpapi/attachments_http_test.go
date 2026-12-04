package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"testing"
	"time"

	"scrumboy/internal/store"
)

func attachmentRequest(t *testing.T, f *assetHTTPFixture, method, role, path string, body io.Reader, contentType string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, f.ts.URL+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if method == http.MethodPost || method == http.MethodPatch || method == http.MethodDelete {
		req.Header.Set("X-Scrumboy", "1")
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if token := f.tokens[role]; token != "" {
		req.AddCookie(&http.Cookie{Name: "scrumboy_session", Value: token})
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func uploadAttachment(t *testing.T, f *assetHTTPFixture, role string, todo int64, filename string, data []byte) (int, map[string]any) {
	t.Helper()
	body, ct := multipartBody(t, fileParts(filename, data))
	resp := attachmentRequest(t, f, http.MethodPost, role, "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo, 10), body, ct)
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func TestAttachmentCapabilityDefaultsDisabled(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{})
	resp := attachmentRequest(t, f, http.MethodGet, "maintainer", "/api/board/"+f.project.Slug+"/attachments", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("list status = %d", resp.StatusCode)
	}
	resp = attachmentRequest(t, f, http.MethodGet, "maintainer", "/api/attachments/11111111-1111-4111-8111-111111111111/download", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("download status = %d", resp.StatusCode)
	}
}

func TestAttachmentAndInlineImageServiceInitialization(t *testing.T) {
	for _, tc := range []struct {
		name        string
		inline      bool
		attachments bool
		allowAll    bool
	}{
		{name: "both disabled", allowAll: true},
		{name: "inline images only", inline: true},
		{name: "attachments only", attachments: true},
		{name: "both enabled", inline: true, attachments: true, allowAll: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
				opts.InlineImagesEnabled = tc.inline
				opts.AttachmentsEnabled = tc.attachments
				opts.AttachmentAllowAllTypes = tc.allowAll
			}})
			if f.srv.inlineImagesEnabled != tc.inline || f.srv.attachmentsEnabled != tc.attachments ||
				f.srv.assetService == nil || f.srv.backupImports == nil {
				t.Fatalf("capabilities: inline=%v attachments=%v assets=%v backups=%v", f.srv.inlineImagesEnabled, f.srv.attachmentsEnabled, f.srv.assetService != nil, f.srv.backupImports != nil)
			}
			if tc.attachments {
				if f.srv.attachmentService == nil || f.srv.attachmentUploadLimit == nil || f.srv.attachmentDownloadLimit == nil ||
					f.srv.attachmentUploadSlots == nil || f.srv.attachmentDownloadSlots == nil || f.srv.attachmentAllowAllTypes != tc.allowAll {
					t.Fatalf("interactive attachment services were not fully initialized")
				}
			} else if f.srv.attachmentService != nil || f.srv.attachmentUploadLimit != nil || f.srv.attachmentDownloadLimit != nil ||
				f.srv.attachmentUploadSlots != nil || f.srv.attachmentDownloadSlots != nil || f.srv.attachmentAllowAllTypes {
				t.Fatalf("disabled attachments initialized interactive services")
			}
		})
	}
	t.Run("anonymous mode remains ineligible", func(t *testing.T) {
		f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
			opts.ScrumboyMode = "anonymous"
			opts.AttachmentsEnabled = true
			opts.AttachmentAllowAllTypes = true
		}})
		if f.srv.attachmentsEnabled || f.srv.attachmentService != nil || f.srv.attachmentUploadLimit != nil ||
			f.srv.attachmentDownloadLimit != nil || f.srv.attachmentUploadSlots != nil || f.srv.attachmentDownloadSlots != nil ||
			f.srv.attachmentAllowAllTypes || f.srv.assetService == nil || f.srv.backupImports == nil {
			t.Fatal("anonymous mode initialized an interactive attachment service or lost recovery services")
		}
	})
}

func TestAttachmentAdmissionCapabilitiesAndPolicies(t *testing.T) {
	t.Run("restricted", func(t *testing.T) {
		f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
		todo := f.createTodo(t, "Active", "", nil)
		resp := attachmentRequest(t, f, http.MethodGet, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), nil, "")
		var page struct {
			AdmissionPolicy     string   `json:"admissionPolicy"`
			SupportedExtensions []string `json:"supportedExtensions"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
			t.Fatal(err)
		}
		if page.AdmissionPolicy != "restricted" || strings.Join(page.SupportedExtensions, ",") != "png,jpg,jpeg,gif,txt,md,csv,docx,xlsx,pptx,pdf,zip" {
			t.Fatalf("capability = %+v", page)
		}
		if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "document.pdf", []byte("%PDF-1.7\n%%EOF\n")); status != http.StatusCreated {
			t.Fatalf("PDF upload = %d", status)
		}
		var zipped bytes.Buffer
		if err := zip.NewWriter(&zipped).Close(); err != nil {
			t.Fatal(err)
		}
		if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "archive.zip", zipped.Bytes()); status != http.StatusCreated {
			t.Fatalf("ZIP upload = %d", status)
		}
		if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "page.html", []byte("<!doctype html>")); status != http.StatusBadRequest {
			t.Fatalf("HTML upload = %d", status)
		}
	})

	t.Run("unrestricted", func(t *testing.T) {
		f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
			opts.AttachmentsEnabled = true
			opts.AttachmentAllowAllTypes = true
		}})
		todo := f.createTodo(t, "Active", "", nil)
		resp := attachmentRequest(t, f, http.MethodGet, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), nil, "")
		var page struct {
			AdmissionPolicy     string   `json:"admissionPolicy"`
			SupportedExtensions []string `json:"supportedExtensions"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
			t.Fatal(err)
		}
		if page.AdmissionPolicy != "unrestricted" || len(page.SupportedExtensions) != 0 {
			t.Fatalf("capability = %+v", page)
		}
		longExtension := strings.Repeat("q", 200)
		for _, tc := range []struct {
			name string
			body []byte
			ext  string
		}{
			{name: "page.HTML", body: []byte("<!doctype html><p>inert</p>"), ext: "html"},
			{name: "image.SVG", body: []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"), ext: "svg"},
			{name: "script.sh", body: []byte("#!/bin/sh\nexit 0\n"), ext: "sh"},
			{name: "program.exe", body: []byte{'M', 'Z', 0, 0}, ext: "exe"},
			{name: "README", body: []byte{0, 1, 2, 255}, ext: ""},
			{name: "archive.release." + longExtension, body: []byte("opaque"), ext: longExtension},
		} {
			status, uploaded := uploadAttachment(t, f, "maintainer", todo.LocalID, tc.name, tc.body)
			if status != http.StatusCreated || uploaded["fileExtension"] != tc.ext {
				t.Fatalf("%s upload = %d %+v", tc.name, status, uploaded)
			}
			id, _ := uploaded["id"].(string)
			download := attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
			got, _ := io.ReadAll(download.Body)
			if download.StatusCode != http.StatusOK || !bytes.Equal(got, tc.body) {
				t.Fatalf("%s download = %d %x", tc.name, download.StatusCode, got)
			}
			if download.Header.Get("Content-Type") != "application/octet-stream" || download.Header.Get("X-Content-Type-Options") != "nosniff" || download.Header.Get("Content-Security-Policy") != "default-src 'none'; sandbox" || !strings.HasPrefix(download.Header.Get("Content-Disposition"), "attachment;") {
				t.Fatalf("%s download headers = %v", tc.name, download.Header)
			}
		}
		if result := f.upload(t, "maintainer", "", "not-an-image.png", []byte("opaque")); result.status != http.StatusBadRequest {
			t.Fatalf("inline image validation changed: %d %s", result.status, result.raw)
		}
	})
}

func TestUnrestrictedAttachmentAdmissionRetainsAuthorizationSizeAndQuotaEnforcement(t *testing.T) {
	t.Run("authorization and size", func(t *testing.T) {
		f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
			opts.AttachmentsEnabled = true
			opts.AttachmentAllowAllTypes = true
			opts.AttachmentMaxBytes = 3
		}})
		todo := f.createTodo(t, "Active", "", nil)
		if status, _ := uploadAttachment(t, f, "viewer", todo.LocalID, "opaque.bin", []byte{1}); status != http.StatusForbidden {
			t.Fatalf("viewer upload = %d", status)
		}
		if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "opaque.bin", []byte{1, 2, 3, 4}); status != http.StatusRequestEntityTooLarge {
			t.Fatalf("oversize upload = %d", status)
		}
	})

	t.Run("quota", func(t *testing.T) {
		f := newAssetHTTPFixture(t, assetFixtureOptions{budgets: store.AssetBudgets{ProjectBytes: 3}, configure: func(opts *Options) {
			opts.AttachmentsEnabled = true
			opts.AttachmentAllowAllTypes = true
			opts.AttachmentMaxBytes = 10
		}})
		todo := f.createTodo(t, "Active", "", nil)
		if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "opaque.bin", []byte{1, 2, 3, 4}); status != http.StatusInsufficientStorage {
			t.Fatalf("over-budget upload = %d", status)
		}
		var rows int
		if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 0 {
			t.Fatalf("rows = %d, %v", rows, err)
		}
		blobs := 0
		if err := f.attachmentBlobs.Walk(context.Background(), func(string, time.Time) error { blobs++; return nil }); err != nil || blobs != 0 {
			t.Fatalf("blobs = %d, %v", blobs, err)
		}
	})
}

func TestAttachmentHTTPPermissionLifecycleAndOpaqueDownload(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
		opts.AttachmentsEnabled = true
		opts.AttachmentMaxBytes = 10 << 20
	}})
	contributor := f.users["contributor"]
	todo := f.createTodo(t, "Assigned", "", &contributor.ID)
	status, uploaded := uploadAttachment(t, f, "contributor", todo.LocalID, "Résumé.txt", []byte("exact bytes\n"))
	if status != http.StatusCreated {
		t.Fatalf("upload = %d %+v", status, uploaded)
	}
	id, _ := uploaded["id"].(string)
	if !store.IsCanonicalAssetUUID(id) {
		t.Fatalf("id = %q", id)
	}

	for _, role := range []string{"maintainer", "contributor", "viewer"} {
		resp := attachmentRequest(t, f, http.MethodGet, role, "/api/board/"+f.project.Slug+"/attachments?limit=25", nil, "")
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s list = %d", role, resp.StatusCode)
		}
	}
	f.publish(t)
	for _, role := range []string{"", "outsider"} {
		resp := attachmentRequest(t, f, http.MethodGet, role, "/api/board/"+f.project.Slug+"/attachments", nil, "")
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%q list = %d", role, resp.StatusCode)
		}
		resp = attachmentRequest(t, f, http.MethodGet, role, "/api/attachments/"+id+"/download", nil, "")
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%q download = %d", role, resp.StatusCode)
		}
	}

	resp := attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
	got, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(got) != "exact bytes\n" {
		t.Fatalf("download = %d %q", resp.StatusCode, got)
	}
	for key, want := range map[string]string{
		"Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin",
	} {
		if resp.Header.Get(key) != want {
			t.Fatalf("%s = %q", key, resp.Header.Get(key))
		}
	}
	if cd := resp.Header.Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment;") || !strings.Contains(cd, "filename*=UTF-8''") {
		t.Fatalf("Content-Disposition = %q", cd)
	}

	req, _ := http.NewRequest(http.MethodGet, f.ts.URL+"/api/attachments/"+id+"/download", nil)
	req.Header.Set("Range", "bytes=0-3")
	req.AddCookie(&http.Cookie{Name: "scrumboy_session", Value: f.tokens["viewer"]})
	rangeResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer rangeResp.Body.Close()
	rangeBody, _ := io.ReadAll(rangeResp.Body)
	if rangeResp.StatusCode != http.StatusPartialContent || string(rangeBody) != "exac" {
		t.Fatalf("range = %d %q", rangeResp.StatusCode, rangeBody)
	}
	head := attachmentRequest(t, f, http.MethodHead, "viewer", "/api/attachments/"+id+"/download", nil, "")
	headBody, _ := io.ReadAll(head.Body)
	if head.StatusCode != http.StatusOK || len(headBody) != 0 || head.Header.Get("Content-Length") != "12" {
		t.Fatalf("head = %d len=%d content-length=%q", head.StatusCode, len(headBody), head.Header.Get("Content-Length"))
	}
	multiReq, _ := http.NewRequest(http.MethodGet, f.ts.URL+"/api/attachments/"+id+"/download", nil)
	multiReq.Header.Set("Range", "bytes=0-1,3-4")
	multiReq.AddCookie(&http.Cookie{Name: "scrumboy_session", Value: f.tokens["viewer"]})
	multi, err := http.DefaultClient.Do(multiReq)
	if err != nil {
		t.Fatal(err)
	}
	defer multi.Body.Close()
	if multi.StatusCode != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("multi-range = %d", multi.StatusCode)
	}
	if err := f.st.RemoveProjectMember(f.ownerCtx(), f.users["maintainer"].ID, f.project.ID, f.users["viewer"].ID); err != nil {
		t.Fatal(err)
	}
	revoked := attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
	if revoked.StatusCode != http.StatusNotFound {
		t.Fatalf("revoked download = %d", revoked.StatusCode)
	}

	patch := bytes.NewBufferString(`{"filename":"Résumé-renamed.txt"}`)
	resp = attachmentRequest(t, f, http.MethodPatch, "contributor", "/api/attachments/"+id, patch, "application/json")
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("contributor rename = %d", resp.StatusCode)
	}
	patch = bytes.NewBufferString(`{"filename":"Résumé-renamed.txt"}`)
	resp = attachmentRequest(t, f, http.MethodPatch, "maintainer", "/api/attachments/"+id, patch, "application/json")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("maintainer rename = %d", resp.StatusCode)
	}
	resp = attachmentRequest(t, f, http.MethodDelete, "maintainer", "/api/attachments/"+id, nil, "")
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("delete = %d", resp.StatusCode)
	}
	resp = attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("deleted download = %d", resp.StatusCode)
	}
}

func TestAttachmentUploadRejectsExtraPartsAndHumanLinkContinuesLogin(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	body, ct := multipartBody(t, func(mw *multipart.Writer) {
		w, _ := mw.CreateFormFile("file", "one.txt")
		_, _ = w.Write([]byte("one"))
		w, _ = mw.CreateFormFile("file", "two.txt")
		_, _ = w.Write([]byte("two"))
	})
	resp := attachmentRequest(t, f, http.MethodPost, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), body, ct)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("extra parts = %d", resp.StatusCode)
	}
	var rows int
	if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("rows = %d, %v", rows, err)
	}
	if status, _ := uploadAttachment(t, f, "maintainer", 999999, "missing.txt", []byte("x")); status != http.StatusNotFound {
		t.Fatalf("unsaved story upload = %d", status)
	}
	if _, err := f.st.ArchiveTodosByLocalID(f.ownerCtx(), f.project.ID, []int64{todo.LocalID}, store.ModeFull); err != nil {
		t.Fatal(err)
	}
	if status, _ := uploadAttachment(t, f, "maintainer", todo.LocalID, "archived.txt", []byte("x")); status == http.StatusCreated {
		t.Fatalf("archived story upload = %d", status)
	}

	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	unknown := "11111111-1111-4111-8111-111111111111"
	loginResp, err := client.Get(f.ts.URL + "/attachments/" + unknown)
	if err != nil {
		t.Fatal(err)
	}
	defer loginResp.Body.Close()
	if loginResp.StatusCode != http.StatusFound || !strings.HasPrefix(loginResp.Header.Get("Location"), "/auth/login?next=") {
		t.Fatalf("continuation = %d %q", loginResp.StatusCode, loginResp.Header.Get("Location"))
	}
}

func TestAttachmentUploadRejectsMultipartEpilogue(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	for _, tc := range []struct {
		name   string
		suffix func(string) string
	}{
		{name: "text", suffix: func(string) string { return "ignored trailing bytes" }},
		{name: "repeated closing delimiter", suffix: func(boundary string) string { return "--" + boundary + "--\r\n" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, ct := multipartBody(t, fileParts("requirements.txt", []byte("requirements")))
			_, params, err := mime.ParseMediaType(ct)
			if err != nil {
				t.Fatal(err)
			}
			body.WriteString(tc.suffix(params["boundary"]))
			resp := attachmentRequest(t, f, http.MethodPost, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), body, ct)
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("multipart epilogue = %d", resp.StatusCode)
			}
		})
	}
	var rows int
	if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("rows = %d, %v", rows, err)
	}
}

func TestAttachmentUploadRejectsContentTransferEncoding(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	for _, tc := range []struct {
		name   string
		values []string
	}{
		{name: "quoted-printable", values: []string{"quoted-printable"}},
		{name: "base64", values: []string{"base64"}},
		{name: "binary", values: []string{"binary"}},
		{name: "duplicate after empty", values: []string{"", "base64"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, ct := multipartBody(t, func(mw *multipart.Writer) {
				header := make(textproto.MIMEHeader)
				header.Set("Content-Disposition", `form-data; name="file"; filename="encoded.txt"`)
				header.Set("Content-Type", "text/plain")
				for _, value := range tc.values {
					header.Add("Content-Transfer-Encoding", value)
				}
				part, err := mw.CreatePart(header)
				if err != nil {
					t.Fatal(err)
				}
				_, _ = part.Write([]byte("=41=42=43"))
			})
			resp := attachmentRequest(t, f, http.MethodPost, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), body, ct)
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("Content-Transfer-Encoding %q = %d", tc.values, resp.StatusCode)
			}
		})
	}
	var rows int
	if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("rows = %d, %v", rows, err)
	}
}

func TestAttachmentUploadRejectsAmbiguousBoundaryCollisionWithoutResidue(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	const boundary = "ScrumboyExactByteBoundary"
	payload := []byte("before\r\n--" + boundary + "--Xafter")
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if err := mw.SetBoundary(boundary); err != nil {
		t.Fatal(err)
	}
	fileParts("boundary.txt", payload)(mw)
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	resp := attachmentRequest(t, f, http.MethodPost, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), &body, mw.FormDataContentType())
	if resp.StatusCode != http.StatusBadRequest {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("ambiguous boundary upload = %d %s", resp.StatusCode, raw)
	}
	var rows int
	if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("rows = %d, %v", rows, err)
	}
	blobs := 0
	if err := f.attachmentBlobs.Walk(context.Background(), func(string, time.Time) error {
		blobs++
		return nil
	}); err != nil || blobs != 0 {
		t.Fatalf("attachment blobs = %d, %v", blobs, err)
	}
}

func TestAttachmentUploadPreservesNonAmbiguousBoundaryLikeFileBytes(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	const boundary = "ScrumboyExactByteBoundary"
	payload := []byte("before\r\n--" + boundary + "-Xafter")
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if err := mw.SetBoundary(boundary); err != nil {
		t.Fatal(err)
	}
	fileParts("boundary.txt", payload)(mw)
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	resp := attachmentRequest(t, f, http.MethodPost, "maintainer", "/api/board/"+f.project.Slug+"/attachments?todo="+strconv.FormatInt(todo.LocalID, 10), &body, mw.FormDataContentType())
	if resp.StatusCode != http.StatusCreated {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("boundary-like upload = %d %s", resp.StatusCode, raw)
	}
	var uploaded map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&uploaded); err != nil {
		t.Fatal(err)
	}
	id, _ := uploaded["id"].(string)
	download := attachmentRequest(t, f, http.MethodGet, "maintainer", "/api/attachments/"+id+"/download", nil, "")
	got, _ := io.ReadAll(download.Body)
	if download.StatusCode != http.StatusOK || !bytes.Equal(got, payload) {
		t.Fatalf("download = %d %q", download.StatusCode, got)
	}
}

func TestRestoredOpaqueAttachmentRemainsDownloadableAndManageable(t *testing.T) {
	f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) { opts.AttachmentsEnabled = true }})
	todo := f.createTodo(t, "Active", "", nil)
	id := "22222222-2222-4222-8222-222222222222"
	body := []byte{0, 1, 2, 3, 255}
	n, sha, err := f.attachmentBlobs.CreateExclusiveFrom(id, bytes.NewReader(body), 1024)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.CreateProjectAttachment(f.ownerCtx(), store.CreateProjectAttachmentInput{
		UUID: id, ProjectID: f.project.ID, TodoLocalID: todo.LocalID, Filename: "firmware.bin",
		DetectedMediaType: "application/octet-stream", FileExtension: "bin", ValidationProfile: "opaque-restored-v1",
		SizeBytes: n, SHA256: sha,
	}); err != nil {
		t.Fatal(err)
	}
	resp := attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
	got, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || !bytes.Equal(got, body) {
		t.Fatalf("opaque download = %d %v", resp.StatusCode, got)
	}
	resp = attachmentRequest(t, f, http.MethodPatch, "maintainer", "/api/attachments/"+id, bytes.NewBufferString(`{"filename":"firmware-2.bin"}`), "application/json")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("opaque rename = %d", resp.StatusCode)
	}
	if err := f.attachmentBlobs.Remove(id); err != nil {
		t.Fatal(err)
	}
	resp = attachmentRequest(t, f, http.MethodGet, "viewer", "/api/attachments/"+id+"/download", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing opaque blob = %d", resp.StatusCode)
	}
}

func TestAttachmentDuplicateUploadsReturnConflictWithoutResidue(t *testing.T) {
	for _, unrestricted := range []bool{false, true} {
		t.Run(strconv.FormatBool(unrestricted), func(t *testing.T) {
			f := newAssetHTTPFixture(t, assetFixtureOptions{configure: func(opts *Options) {
				opts.AttachmentsEnabled = true
				opts.AttachmentAllowAllTypes = unrestricted
			}})
			todo := f.createTodo(t, "Active", "", nil)
			status, original := uploadAttachment(t, f, "maintainer", todo.LocalID, "Résumé.txt", []byte("first"))
			if status != http.StatusCreated {
				t.Fatalf("original upload: %d %+v", status, original)
			}
			for _, tc := range []struct {
				name   string
				body   string
				reason string
			}{
				{"different.txt", "first", store.ReasonAttachmentDuplicateContent},
				{"RE\u0301SUME\u0301.TXT", "second", store.ReasonAttachmentDuplicateName},
				{"Résumé.txt", "first", store.ReasonAttachmentDuplicateContent},
			} {
				status, result := uploadAttachment(t, f, "maintainer", todo.LocalID, tc.name, []byte(tc.body))
				if status != http.StatusConflict {
					t.Fatalf("duplicate upload: %d %+v", status, result)
				}
				envelope, ok := result["error"].(map[string]any)
				if !ok || envelope["code"] != "CONFLICT" {
					t.Fatalf("error envelope: %+v", result)
				}
				details, ok := envelope["details"].(map[string]any)
				if !ok || details["reason"] != tc.reason || details["filename"] != "Résumé.txt" {
					t.Fatalf("conflict details: %+v", result)
				}
			}
			status, other := uploadAttachment(t, f, "maintainer", todo.LocalID, "Other.txt", []byte("second"))
			if status != http.StatusCreated {
				t.Fatalf("distinct upload: %d %+v", status, other)
			}
			id, _ := other["id"].(string)
			resp := attachmentRequest(t, f, http.MethodPatch, "maintainer", "/api/attachments/"+id,
				bytes.NewBufferString(`{"filename":"RÉSUMÉ.TXT"}`), "application/json")
			var result map[string]any
			if err := json.NewDecoder(resp.Body).Decode(&result); err != nil || resp.StatusCode != http.StatusConflict {
				t.Fatalf("rename conflict: %d %+v %v", resp.StatusCode, result, err)
			}
			var rows int
			if err := f.sqlDB.QueryRow(`SELECT COUNT(*) FROM project_attachments`).Scan(&rows); err != nil || rows != 2 {
				t.Fatalf("rows = %d, %v", rows, err)
			}
			blobs := 0
			if err := f.attachmentBlobs.Walk(context.Background(), func(string, time.Time) error { blobs++; return nil }); err != nil || blobs != 2 {
				t.Fatalf("blobs = %d, %v", blobs, err)
			}
			if project, instance, err := f.st.AssetUsage(f.ownerCtx(), f.project.ID); err != nil || project != 11 || instance != 11 {
				t.Fatalf("usage = %d/%d, %v", project, instance, err)
			}
		})
	}
}
