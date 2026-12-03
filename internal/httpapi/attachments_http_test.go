package httpapi

import (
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
