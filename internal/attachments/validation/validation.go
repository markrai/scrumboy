// Package validation implements the initial attachment file-type admission policy. Mandatory
// authorization, filename safety, byte limits, storage accounting, integrity and blob handling
// live outside this package so a future policy may admit opaque files without weakening them.
package validation

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/xml"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"scrumboy/internal/assets/imagecheck"
)

const (
	DefaultMaxBytes          int64 = 10 << 20
	HardMaxBytes             int64 = 100 << 20
	maxTextLineBytes               = 1 << 20
	maxCSVFieldsPerRow             = 4096
	maxCSVRows                     = 100000
	maxCSVFieldBytes               = 1 << 20
	maxCSVRecordBytes              = 4 << 20
	maxAttachmentImageBytes        = 25 << 20
	maxAttachmentImagePixels       = 12_000_000
	maxOOXMLEntries                = 2048
	maxOOXMLUncompressed     int64 = 64 << 20
	maxOOXMLSingleEntry      int64 = 32 << 20
	maxOOXMLXMLPart          int64 = 16 << 20
	maxOOXMLTokens                 = 1_000_000
	maxOOXMLDepth                  = 256
	maxOOXMLAttributes             = 128
)

var (
	ErrUnsupported = errors.New("attachment validation: unsupported file type")
	ErrInvalid     = errors.New("attachment validation: invalid file")
	ErrDeferred    = errors.New("attachment validation: format deferred")
)

type Result struct {
	DetectedMediaType string
	Extension         string
	ValidationProfile string
}

// Policy is deliberately limited to format admission and read-only structural validation.
type Policy interface {
	Validate(ctx context.Context, path, filename string, maxBytes int64) (Result, error)
}

type InitialPolicy struct{}

func (InitialPolicy) Validate(ctx context.Context, path, filename string, maxBytes int64) (Result, error) {
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	if maxBytes <= 0 || maxBytes > HardMaxBytes {
		return Result{}, fmt.Errorf("%w: invalid validation byte limit", ErrInvalid)
	}
	info, err := os.Stat(path)
	if err != nil {
		return Result{}, fmt.Errorf("attachment validation: stat: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxBytes {
		return Result{}, fmt.Errorf("%w: invalid file size", ErrInvalid)
	}
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), "."))
	switch ext {
	case "png", "jpg", "jpeg", "gif":
		return validateImage(ctx, path, ext, maxBytes)
	case "txt", "md":
		return validateText(ctx, path, ext, maxBytes)
	case "csv":
		return validateCSV(ctx, path, maxBytes)
	case "docx", "xlsx", "pptx":
		return validateOOXML(ctx, path, ext, info.Size())
	case "pdf":
		// PDF remains an explicit initial-release target, but is not admitted until a maintained
		// parser is qualified for license, advisories, active-content inspection and enforceable
		// CPU/memory bounds. A timeout alone is not an acceptable parser boundary.
		return Result{}, fmt.Errorf("%w: PDF parser qualification incomplete", ErrDeferred)
	default:
		return Result{}, ErrUnsupported
	}
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

func readBounded(ctx context.Context, path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(contextReader{ctx: ctx, r: f}, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) == 0 || int64(len(b)) > max {
		return nil, fmt.Errorf("%w: invalid file size", ErrInvalid)
	}
	return b, nil
}

func validateImage(ctx context.Context, path, extension string, max int64) (Result, error) {
	if max > maxAttachmentImageBytes {
		max = maxAttachmentImageBytes
	}
	b, err := readBounded(ctx, path, max)
	if err != nil {
		return Result{}, err
	}
	limits := imagecheck.DefaultLimits
	limits.MaxBytes = max
	limits.MaxPixels = maxAttachmentImagePixels
	limits.MaxSide = 8192
	limits.MaxFrames = 100
	limits.MaxTotalFramePixels = 25_000_000
	r, err := imagecheck.Validate(b, limits)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	want := extension
	if want == "jpeg" {
		want = "jpg"
	}
	if r.Ext != want {
		return Result{}, fmt.Errorf("%w: extension does not match image bytes", ErrInvalid)
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	// imagecheck's sanitized output is intentionally discarded. Attachments retain b exactly.
	return Result{DetectedMediaType: r.MIME, Extension: extension, ValidationProfile: "image-structural-v1"}, nil
}

func validateText(ctx context.Context, path, extension string, max int64) (Result, error) {
	b, err := readBounded(ctx, path, max)
	if err != nil {
		return Result{}, err
	}
	if err := validateUTF8Text(ctx, b); err != nil {
		return Result{}, err
	}
	media := "text/plain"
	if extension == "md" {
		media = "text/markdown"
	}
	return Result{DetectedMediaType: media, Extension: extension, ValidationProfile: "utf8-text-v1"}, nil
}

func validateUTF8Text(ctx context.Context, b []byte) error {
	if !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
		return fmt.Errorf("%w: text must be UTF-8 without NUL bytes", ErrInvalid)
	}
	trimmed := strings.TrimPrefix(string(b), "\ufeff")
	trimmed = strings.ToLower(strings.TrimSpace(trimmed))
	for _, prefix := range []string{"#!", "<?xml", "<!doctype html", "<html", "<svg"} {
		if strings.HasPrefix(trimmed, prefix) {
			return fmt.Errorf("%w: active or standalone markup content is not admitted", ErrInvalid)
		}
	}
	line := 0
	for i, c := range b {
		if i&0xffff == 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
		}
		if c == '\n' || c == '\r' {
			line = 0
			continue
		}
		line++
		if line > maxTextLineBytes {
			return fmt.Errorf("%w: text line exceeds safety limit", ErrInvalid)
		}
		if c < 0x20 && c != '\t' && c != '\f' {
			return fmt.Errorf("%w: unsupported text control byte", ErrInvalid)
		}
	}
	return nil
}

func validateCSV(ctx context.Context, path string, max int64) (Result, error) {
	b, err := readBounded(ctx, path, max)
	if err != nil {
		return Result{}, err
	}
	if err := validateUTF8Text(ctx, b); err != nil {
		return Result{}, err
	}
	if err := preflightCSVAllocations(ctx, b); err != nil {
		return Result{}, err
	}
	r := csv.NewReader(bytes.NewReader(b))
	r.FieldsPerRecord = -1
	r.ReuseRecord = true
	rows := 0
	for {
		if rows&0xff == 0 {
			if err := ctx.Err(); err != nil {
				return Result{}, err
			}
		}
		record, err := r.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return Result{}, fmt.Errorf("%w: malformed CSV: %v", ErrInvalid, err)
		}
		rows++
		if rows > maxCSVRows || len(record) > maxCSVFieldsPerRow {
			return Result{}, fmt.Errorf("%w: CSV structural limit exceeded", ErrInvalid)
		}
	}
	if rows == 0 {
		return Result{}, fmt.Errorf("%w: empty CSV", ErrInvalid)
	}
	return Result{DetectedMediaType: "text/csv", Extension: "csv", ValidationProfile: "csv-structural-v1"}, nil
}

// preflightCSVAllocations rejects oversized fields and records before encoding/csv allocates its
// record string and field index slice. The standard parser remains authoritative for CSV syntax.
func preflightCSVAllocations(ctx context.Context, b []byte) error {
	inQuotes, fieldStart := false, true
	fieldBytes, recordBytes, fields := 0, 0, 1
	for i := 0; i < len(b); i++ {
		if i&0xffff == 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
		}
		c := b[i]
		recordBytes++
		if recordBytes > maxCSVRecordBytes {
			return fmt.Errorf("%w: CSV record exceeds safety limit", ErrInvalid)
		}
		if inQuotes {
			if c == '"' {
				if i+1 < len(b) && b[i+1] == '"' {
					i++
					fieldBytes += 2
					recordBytes++
					continue
				}
				inQuotes = false
			}
			fieldBytes++
		} else {
			switch c {
			case '"':
				if fieldStart {
					inQuotes = true
				}
				fieldBytes++
			case ',':
				fields++
				if fields > maxCSVFieldsPerRow {
					return fmt.Errorf("%w: CSV field-count limit exceeded", ErrInvalid)
				}
				fieldBytes, fieldStart = 0, true
			case '\n', '\r':
				fieldBytes, recordBytes, fields, fieldStart = 0, 0, 1, true
				if c == '\r' && i+1 < len(b) && b[i+1] == '\n' {
					i++
				}
			default:
				fieldBytes++
				fieldStart = false
			}
		}
		if fieldBytes > maxCSVFieldBytes {
			return fmt.Errorf("%w: CSV field exceeds safety limit", ErrInvalid)
		}
	}
	return nil
}

var ooxmlProfile = map[string]struct {
	requiredPart string
	contentType  string
	mediaType    string
	rootLocal    string
	rootNS       string
}{
	"docx": {"word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document", "http://schemas.openxmlformats.org/wordprocessingml/2006/main"},
	"xlsx": {"xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "workbook", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"},
	"pptx": {"ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "presentation", "http://schemas.openxmlformats.org/presentationml/2006/main"},
}

const (
	contentTypesNS        = "http://schemas.openxmlformats.org/package/2006/content-types"
	relationshipsNS       = "http://schemas.openxmlformats.org/package/2006/relationships"
	relationshipContent   = "application/vnd.openxmlformats-package.relationships+xml"
	officeDocumentRelType = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
)

type packageContentTypes struct {
	defaults  map[string]string
	overrides map[string]string
}

type packageRelationship struct {
	id, relationType, target string
}

type relationshipSet struct {
	source        string
	relationships []packageRelationship
}

func validateOOXML(ctx context.Context, filePath, extension string, compressedSize int64) (Result, error) {
	profile := ooxmlProfile[extension]
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return Result{}, fmt.Errorf("%w: invalid OOXML ZIP container", ErrInvalid)
	}
	defer zr.Close()
	if len(zr.File) == 0 || len(zr.File) > maxOOXMLEntries {
		return Result{}, fmt.Errorf("%w: OOXML entry limit exceeded", ErrInvalid)
	}
	parts := make(map[string]*zip.File, len(zr.File))
	partNames := make(map[string]string, len(zr.File))
	var declaredTotal int64
	for _, f := range zr.File {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		name, err := canonicalOOXMLPartName(f.Name)
		if err != nil {
			return Result{}, fmt.Errorf("%w: unsafe or duplicate OOXML entry", ErrInvalid)
		}
		lower := strings.ToLower(name)
		if _, exists := parts[lower]; exists {
			return Result{}, fmt.Errorf("%w: unsafe or duplicate OOXML entry", ErrInvalid)
		}
		if f.Flags&1 != 0 {
			return Result{}, fmt.Errorf("%w: encrypted OOXML entry", ErrInvalid)
		}
		if f.Method != zip.Store && f.Method != zip.Deflate {
			return Result{}, fmt.Errorf("%w: unsupported OOXML compression method", ErrInvalid)
		}
		if !f.Mode().IsRegular() || !f.FileInfo().Mode().IsRegular() {
			return Result{}, fmt.Errorf("%w: nonregular OOXML entry", ErrInvalid)
		}
		if f.UncompressedSize64 > uint64(maxOOXMLSingleEntry) {
			return Result{}, fmt.Errorf("%w: OOXML entry too large", ErrInvalid)
		}
		declaredTotal += int64(f.UncompressedSize64)
		if declaredTotal > maxOOXMLUncompressed || (compressedSize > 0 && declaredTotal > compressedSize*200) {
			return Result{}, fmt.Errorf("%w: OOXML expansion limit exceeded", ErrInvalid)
		}
		if unsafeOOXMLPart(lower) {
			return Result{}, fmt.Errorf("%w: OOXML active or embedded content is not supported", ErrInvalid)
		}
		parts[lower], partNames[lower] = f, name
	}
	for _, required := range []string{"[content_types].xml", "_rels/.rels", profile.requiredPart} {
		if parts[required] == nil {
			return Result{}, fmt.Errorf("%w: missing required OOXML part %s", ErrInvalid, required)
		}
	}

	contentBytes, err := readOOXMLZipEntry(ctx, parts["[content_types].xml"], maxOOXMLXMLPart)
	if err != nil {
		return Result{}, err
	}
	actualTotal := int64(len(contentBytes))
	contentTypes, err := parsePackageContentTypes(ctx, contentBytes)
	if err != nil {
		return Result{}, err
	}
	for name := range contentTypes.overrides {
		if parts[name] == nil {
			return Result{}, fmt.Errorf("%w: content type declared for missing part %s", ErrInvalid, name)
		}
	}

	var relationships []relationshipSet
	var mainRoot xml.Name
	for lower, f := range parts {
		if lower == "[content_types].xml" {
			continue
		}
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		limit := maxOOXMLSingleEntry
		if strings.HasSuffix(lower, ".xml") || strings.HasSuffix(lower, ".rels") {
			limit = maxOOXMLXMLPart
		}
		b, err := readOOXMLZipEntry(ctx, f, limit)
		if err != nil {
			return Result{}, err
		}
		actualTotal += int64(len(b))
		if actualTotal > maxOOXMLUncompressed || (compressedSize > 0 && actualTotal > compressedSize*200) {
			return Result{}, fmt.Errorf("%w: OOXML expansion limit exceeded", ErrInvalid)
		}
		contentType, ok := contentTypes.contentTypeFor(lower)
		if !ok {
			return Result{}, fmt.Errorf("%w: OOXML part %s has no content-type declaration", ErrInvalid, partNames[lower])
		}
		if err := validateOOXMLPartContent(ctx, lower, contentType, b); err != nil {
			return Result{}, err
		}
		if strings.HasSuffix(lower, ".rels") {
			source, ok := relationshipSource(lower)
			if !ok || (source != "" && parts[source] == nil) {
				return Result{}, fmt.Errorf("%w: relationship part has no source", ErrInvalid)
			}
			rels, err := parsePackageRelationships(ctx, b)
			if err != nil {
				return Result{}, err
			}
			relationships = append(relationships, relationshipSet{source: source, relationships: rels})
		}
		if lower == profile.requiredPart {
			mainRoot, err = inspectXML(ctx, b, nil)
			if err != nil {
				return Result{}, err
			}
		}
	}
	if contentType, ok := contentTypes.contentTypeFor(profile.requiredPart); !ok || contentType != profile.contentType {
		return Result{}, fmt.Errorf("%w: OOXML package type does not match extension", ErrInvalid)
	}
	if mainRoot.Local != profile.rootLocal || mainRoot.Space != profile.rootNS {
		return Result{}, fmt.Errorf("%w: OOXML main part has an unexpected XML root", ErrInvalid)
	}
	rootOfficeDocument := false
	for _, set := range relationships {
		for _, rel := range set.relationships {
			target, err := resolveRelationshipTarget(set.source, rel.target)
			if err != nil || parts[target] == nil {
				return Result{}, fmt.Errorf("%w: unresolved OOXML relationship target", ErrInvalid)
			}
			if set.source == "" && rel.relationType == officeDocumentRelType {
				if target != profile.requiredPart || rootOfficeDocument {
					return Result{}, fmt.Errorf("%w: invalid OOXML office-document relationship", ErrInvalid)
				}
				rootOfficeDocument = true
			}
		}
	}
	if !rootOfficeDocument {
		return Result{}, fmt.Errorf("%w: missing OOXML office-document relationship", ErrInvalid)
	}
	return Result{DetectedMediaType: profile.mediaType, Extension: extension, ValidationProfile: "ooxml-conservative-v1"}, nil
}

func canonicalOOXMLPartName(name string) (string, error) {
	if name == "" || strings.HasPrefix(name, "/") || strings.HasSuffix(name, "/") || strings.Contains(name, "\\") || strings.IndexByte(name, 0) >= 0 || path.Clean(name) != name {
		return "", ErrInvalid
	}
	for _, segment := range strings.Split(name, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", ErrInvalid
		}
	}
	return name, nil
}

func xmlAttr(start xml.StartElement, local string) string {
	for _, attr := range start.Attr {
		if attr.Name.Local == local {
			return strings.TrimSpace(attr.Value)
		}
	}
	return ""
}

func validOOXMLDefaultExtension(ext string) bool {
	if ext == "" || len(ext) > 32 {
		return false
	}
	for _, c := range ext {
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return false
		}
	}
	return true
}

func inspectXML(ctx context.Context, b []byte, visit func(xml.StartElement, int) error) (xml.Name, error) {
	if int64(len(b)) == 0 || int64(len(b)) > maxOOXMLXMLPart {
		return xml.Name{}, fmt.Errorf("%w: OOXML XML part exceeds safety limit", ErrInvalid)
	}
	dec := xml.NewDecoder(bytes.NewReader(b))
	dec.Strict = true
	var root xml.Name
	depth, tokens := 0, 0
	for {
		if tokens&0x3ff == 0 {
			if err := ctx.Err(); err != nil {
				return xml.Name{}, err
			}
		}
		token, err := dec.Token()
		if errors.Is(err, io.EOF) {
			if depth != 0 || root.Local == "" {
				return xml.Name{}, fmt.Errorf("%w: malformed OOXML XML", ErrInvalid)
			}
			return root, nil
		}
		if err != nil {
			return xml.Name{}, fmt.Errorf("%w: malformed OOXML XML", ErrInvalid)
		}
		tokens++
		if tokens > maxOOXMLTokens {
			return xml.Name{}, fmt.Errorf("%w: OOXML XML token limit exceeded", ErrInvalid)
		}
		switch v := token.(type) {
		case xml.StartElement:
			depth++
			if depth > maxOOXMLDepth || len(v.Attr) > maxOOXMLAttributes {
				return xml.Name{}, fmt.Errorf("%w: OOXML XML structural limit exceeded", ErrInvalid)
			}
			if root.Local == "" {
				root = v.Name
			}
			if visit != nil {
				if err := visit(v, depth); err != nil {
					return xml.Name{}, err
				}
			}
		case xml.EndElement:
			depth--
			if depth < 0 {
				return xml.Name{}, fmt.Errorf("%w: malformed OOXML XML", ErrInvalid)
			}
		case xml.Directive:
			return xml.Name{}, fmt.Errorf("%w: OOXML XML directives are not supported", ErrInvalid)
		case xml.ProcInst:
			if !strings.EqualFold(v.Target, "xml") {
				return xml.Name{}, fmt.Errorf("%w: OOXML processing instructions are not supported", ErrInvalid)
			}
		}
	}
}

func parsePackageContentTypes(ctx context.Context, b []byte) (packageContentTypes, error) {
	out := packageContentTypes{defaults: map[string]string{}, overrides: map[string]string{}}
	root, err := inspectXML(ctx, b, func(start xml.StartElement, depth int) error {
		if depth != 2 {
			return nil
		}
		if start.Name.Space != contentTypesNS {
			return fmt.Errorf("%w: unsupported OOXML content-type declaration", ErrInvalid)
		}
		switch start.Name.Local {
		case "Default":
			ext, contentType := strings.ToLower(xmlAttr(start, "Extension")), xmlAttr(start, "ContentType")
			if !validOOXMLDefaultExtension(ext) || contentType == "" || strings.ContainsAny(contentType, " \t\r\n;") {
				return fmt.Errorf("%w: invalid OOXML default content type", ErrInvalid)
			}
			if _, exists := out.defaults[ext]; exists {
				return fmt.Errorf("%w: duplicate OOXML default content type", ErrInvalid)
			}
			out.defaults[ext] = contentType
		case "Override":
			partName, contentType := xmlAttr(start, "PartName"), xmlAttr(start, "ContentType")
			if !strings.HasPrefix(partName, "/") || contentType == "" || strings.ContainsAny(contentType, " \t\r\n;") {
				return fmt.Errorf("%w: invalid OOXML content-type override", ErrInvalid)
			}
			part, err := canonicalOOXMLPartName(strings.TrimPrefix(partName, "/"))
			if err != nil {
				return fmt.Errorf("%w: invalid OOXML content-type override", ErrInvalid)
			}
			part = strings.ToLower(part)
			if _, exists := out.overrides[part]; exists {
				return fmt.Errorf("%w: duplicate OOXML content-type override", ErrInvalid)
			}
			out.overrides[part] = contentType
		default:
			return fmt.Errorf("%w: unsupported OOXML content-type declaration", ErrInvalid)
		}
		return nil
	})
	if err != nil {
		return packageContentTypes{}, err
	}
	if root.Local != "Types" || root.Space != contentTypesNS || out.defaults["rels"] != relationshipContent {
		return packageContentTypes{}, fmt.Errorf("%w: invalid OOXML content-type manifest", ErrInvalid)
	}
	return out, nil
}

func (c packageContentTypes) contentTypeFor(part string) (string, bool) {
	if contentType, ok := c.overrides[part]; ok {
		return contentType, true
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(part), "."))
	contentType, ok := c.defaults[ext]
	return contentType, ok
}

func parsePackageRelationships(ctx context.Context, b []byte) ([]packageRelationship, error) {
	var out []packageRelationship
	ids := map[string]struct{}{}
	root, err := inspectXML(ctx, b, func(start xml.StartElement, depth int) error {
		if depth != 2 {
			return nil
		}
		if start.Name.Space != relationshipsNS || start.Name.Local != "Relationship" {
			return fmt.Errorf("%w: unsupported OOXML relationship declaration", ErrInvalid)
		}
		if mode := xmlAttr(start, "TargetMode"); mode != "" && !strings.EqualFold(mode, "Internal") {
			return fmt.Errorf("%w: OOXML external relationships are not supported", ErrInvalid)
		}
		rel := packageRelationship{id: xmlAttr(start, "Id"), relationType: xmlAttr(start, "Type"), target: xmlAttr(start, "Target")}
		if rel.id == "" || rel.relationType == "" || rel.target == "" {
			return fmt.Errorf("%w: incomplete OOXML relationship", ErrInvalid)
		}
		if _, exists := ids[rel.id]; exists {
			return fmt.Errorf("%w: duplicate OOXML relationship id", ErrInvalid)
		}
		ids[rel.id] = struct{}{}
		out = append(out, rel)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if root.Local != "Relationships" || root.Space != relationshipsNS {
		return nil, fmt.Errorf("%w: invalid OOXML relationships root", ErrInvalid)
	}
	return out, nil
}

func relationshipSource(name string) (string, bool) {
	if name == "_rels/.rels" {
		return "", true
	}
	dir, base := path.Split(name)
	if !strings.HasSuffix(dir, "_rels/") || !strings.HasSuffix(base, ".rels") {
		return "", false
	}
	parent := strings.TrimSuffix(dir, "_rels/")
	source := parent + strings.TrimSuffix(base, ".rels")
	_, err := canonicalOOXMLPartName(source)
	return source, err == nil
}

func resolveRelationshipTarget(source, target string) (string, error) {
	u, err := url.Parse(target)
	if err != nil || u.Scheme != "" || u.Host != "" || u.Opaque != "" || u.RawQuery != "" || u.Fragment != "" || strings.Contains(target, "\\") {
		return "", ErrInvalid
	}
	decoded, err := url.PathUnescape(u.EscapedPath())
	if err != nil || decoded == "" || strings.Contains(decoded, "\\") {
		return "", ErrInvalid
	}
	var resolved string
	if strings.HasPrefix(decoded, "/") {
		resolved = strings.TrimPrefix(decoded, "/")
	} else {
		base := path.Dir(source)
		if source == "" || base == "." {
			base = ""
		}
		resolved = path.Join(base, decoded)
	}
	resolved, err = canonicalOOXMLPartName(resolved)
	if err != nil {
		return "", err
	}
	return strings.ToLower(resolved), nil
}

func validateOOXMLPartContent(ctx context.Context, name, contentType string, b []byte) error {
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))
	switch ext {
	case "xml":
		if contentType != "application/xml" && !strings.HasSuffix(contentType, "+xml") {
			return fmt.Errorf("%w: unsupported OOXML XML content type", ErrInvalid)
		}
		_, err := inspectXML(ctx, b, nil)
		return err
	case "rels":
		if contentType != relationshipContent {
			return fmt.Errorf("%w: invalid OOXML relationships content type", ErrInvalid)
		}
		return nil
	case "png", "jpg", "jpeg", "gif":
		want := map[string]string{"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif"}[ext]
		if contentType != want || int64(len(b)) > maxAttachmentImageBytes {
			return fmt.Errorf("%w: unsupported OOXML image part", ErrInvalid)
		}
		limits := imagecheck.DefaultLimits
		limits.MaxBytes, limits.MaxPixels, limits.MaxSide = maxAttachmentImageBytes, maxAttachmentImagePixels, 8192
		limits.MaxFrames, limits.MaxTotalFramePixels = 100, 25_000_000
		res, err := imagecheck.Validate(b, limits)
		if err != nil || res.MIME != want {
			return fmt.Errorf("%w: invalid OOXML image part", ErrInvalid)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return nil
	default:
		return fmt.Errorf("%w: unsupported binary OOXML part %s", ErrInvalid, name)
	}
}

func readOOXMLZipEntry(ctx context.Context, f *zip.File, limit int64) ([]byte, error) {
	r, err := f.Open()
	if err != nil {
		return nil, fmt.Errorf("%w: open OOXML entry", ErrInvalid)
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(contextReader{ctx: ctx, r: r}, limit+1))
	if err != nil || int64(len(b)) > limit || uint64(len(b)) != f.UncompressedSize64 || crc32.ChecksumIEEE(b) != f.CRC32 {
		return nil, fmt.Errorf("%w: OOXML entry size or checksum mismatch", ErrInvalid)
	}
	return b, nil
}

func unsafeOOXMLPart(lower string) bool {
	if strings.HasSuffix(lower, ".bin") || strings.HasSuffix(lower, ".exe") ||
		strings.HasSuffix(lower, ".dll") || strings.HasSuffix(lower, ".com") ||
		strings.HasSuffix(lower, ".js") || strings.HasSuffix(lower, ".vbs") ||
		strings.HasSuffix(lower, ".ps1") || strings.HasSuffix(lower, ".bat") ||
		strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".jar") ||
		strings.HasSuffix(lower, ".html") || strings.HasSuffix(lower, ".svg") {
		return true
	}
	for _, segment := range []string{"/activex/", "/embeddings/", "/ctrlprops/", "/customui/"} {
		if strings.Contains("/"+lower, segment) {
			return true
		}
	}
	return false
}
