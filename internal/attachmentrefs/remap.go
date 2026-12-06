// Package attachmentrefs recognizes and remaps Scrumboy-generated Markdown attachment links.
// It deliberately ignores images, raw text, code and absolute URLs.
package attachmentrefs

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

const (
	CanonicalPathPrefix = "/attachments/"
	MaxRemapCandidates  = 2000
	MaxRemapBodyBytes   = 1 << 20
)

var (
	ErrTooManyReferences = errors.New("attachmentrefs: too many attachment references in one note")
	ErrNoteTooLarge      = errors.New("attachmentrefs: note is too long to remap its attachments")
	ErrRemapInvariant    = errors.New("attachmentrefs: remap postcondition failed")
	ErrUnmappedReference = errors.New("attachmentrefs: attachment link could not be remapped")
	markdown             = goldmark.New(goldmark.WithExtensions(extension.Table, extension.Strikethrough))
)

func IsCanonicalUUID(s string) bool {
	if len(s) != 36 || s[14] != '4' {
		return false
	}
	for i, c := range []byte(s) {
		switch i {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		default:
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
				return false
			}
		}
	}
	return strings.ContainsRune("89ab", rune(s[19]))
}

func CanonicalAttachmentID(dest string) (string, bool) {
	if !strings.HasPrefix(dest, CanonicalPathPrefix) {
		return "", false
	}
	id := dest[len(CanonicalPathPrefix):]
	return id, IsCanonicalUUID(id)
}

func destinations(body string) (links, images []string) {
	src := []byte(body)
	doc := markdown.Parser().Parse(text.NewReader(src))
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch v := n.(type) {
		case *ast.Image:
			images = append(images, decode(v.Destination))
			return ast.WalkSkipChildren, nil
		case *ast.Link:
			links = append(links, decode(v.Destination))
		}
		return ast.WalkContinue, nil
	})
	return links, images
}

func decode(raw []byte) string {
	d := util.UnescapePunctuations(raw)
	d = util.ResolveNumericReferences(d)
	d = util.ResolveEntityNames(d)
	return string(d)
}

func canonicalIDs(dests []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, dest := range dests {
		if id, ok := CanonicalAttachmentID(dest); ok && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// Extract returns canonical relative attachment links rendered as ordinary Markdown links.
func Extract(body string) []string {
	links, _ := destinations(body)
	return canonicalIDs(links)
}

type candidate struct {
	start, end int
	old        string
}

// RemapLinkDestinations rewrites only canonical relative ordinary-link destinations. The
// generated Scrumboy form is plain `/attachments/<uuid>`; escaped and noncanonical variants are
// intentionally not portable. A sentinel parse and postconditions prevent prose, code, images,
// or absolute external URLs from being changed.
func RemapLinkDestinations(body string, mapping map[string]string) (string, error) {
	for old, repl := range mapping {
		if !IsCanonicalUUID(old) || !IsCanonicalUUID(repl) {
			return "", fmt.Errorf("attachmentrefs: mapping entries must be canonical uuids")
		}
	}
	beforeLinks, beforeImages := destinations(body)
	before := canonicalIDs(beforeLinks)
	var need []string
	for _, id := range before {
		if _, ok := mapping[id]; ok {
			need = append(need, id)
		}
	}
	if len(need) == 0 {
		return body, nil
	}
	if len(body) > MaxRemapBodyBytes {
		return "", ErrNoteTooLarge
	}
	var candidates []candidate
	for old := range mapping {
		needle := CanonicalPathPrefix + old
		for at := 0; ; {
			i := strings.Index(body[at:], needle)
			if i < 0 {
				break
			}
			i += at
			candidates = append(candidates, candidate{i + len(CanonicalPathPrefix), i + len(needle), old})
			if len(candidates) > MaxRemapCandidates {
				return "", ErrTooManyReferences
			}
			at = i + len(needle)
		}
	}
	slices.SortFunc(candidates, func(a, b candidate) int { return a.start - b.start })
	sentinels := make([]string, len(candidates))
	for i := range candidates {
		sentinels[i] = uuid.NewString()
	}
	probe := splice(body, candidates, allIndexes(len(candidates)), sentinels)
	probeSet := map[string]bool{}
	for _, id := range Extract(probe) {
		probeSet[id] = true
	}
	var rewrite []int
	covered := map[string]bool{}
	replacements := make([]string, len(candidates))
	for i, c := range candidates {
		if probeSet[sentinels[i]] {
			rewrite = append(rewrite, i)
			replacements[i] = mapping[c.old]
			covered[c.old] = true
		}
	}
	for _, id := range need {
		if !covered[id] {
			return "", fmt.Errorf("%w: %s", ErrUnmappedReference, id)
		}
	}
	result := splice(body, candidates, rewrite, replacements)
	afterLinks, afterImages := destinations(result)
	if !slices.Equal(beforeImages, afterImages) {
		return "", ErrRemapInvariant
	}
	want := make([]string, 0, len(before))
	seen := map[string]bool{}
	for _, id := range before {
		if repl, ok := mapping[id]; ok {
			id = repl
		}
		if !seen[id] {
			seen[id] = true
			want = append(want, id)
		}
	}
	if !slices.Equal(canonicalIDs(afterLinks), want) {
		return "", ErrRemapInvariant
	}
	return result, nil
}

func allIndexes(n int) []int {
	out := make([]int, n)
	for i := range out {
		out[i] = i
	}
	return out
}

func splice(body string, candidates []candidate, which []int, replacements []string) string {
	var b strings.Builder
	b.Grow(len(body))
	pos := 0
	for _, i := range which {
		c := candidates[i]
		b.WriteString(body[pos:c.start])
		b.WriteString(replacements[i])
		pos = c.end
	}
	b.WriteString(body[pos:])
	return b.String()
}
