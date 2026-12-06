package store_test

import (
	"context"
	"errors"
	"testing"

	"scrumboy/internal/store"
)

func TestProjectScopedBackupReplaceRejectsMissingTarget(t *testing.T) {
	st, sqlDB, cleanup := newTrelloTestStore(t)
	defer cleanup()
	ctx := context.Background()
	bundle := buildBundle(t)
	data := bundle.ExportData
	if data.Scope != "project" || len(data.Projects) != 1 || data.Projects[0].Slug != "" {
		t.Fatalf("unexpected Trello fixture scope or slug: %+v", data)
	}
	for i := 0; i < 2; i++ {
		if _, err := st.ImportTrelloProject(ctx, data, bundle.ProjectImportMetadata, bundle.TodoImportMetadataByLocalID, store.ModeFull); err != nil {
			t.Fatal(err)
		}
	}
	for _, slug := range []string{"", "  "} {
		data.Projects[0].Slug = slug
		if err := st.PreflightImport(ctx, data, store.ModeFull, "replace", false); !errors.Is(err, store.ErrValidation) {
			t.Fatalf("preflight: %v", err)
		}
		if _, err := st.PreviewImport(ctx, data, store.ModeFull, "replace"); !errors.Is(err, store.ErrValidation) {
			t.Fatalf("preview: %v", err)
		}
		if _, err := st.ImportProjects(ctx, data, store.ModeFull, "replace"); !errors.Is(err, store.ErrValidation) {
			t.Fatalf("import: %v", err)
		}
	}
	var count int
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM projects`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("projects after invalid replacements: %d, %v", count, err)
	}
}

func TestProjectScopedBackupReplacePreviewCountsOnlyTarget(t *testing.T) {
	st, sqlDB, cleanup := newTrelloTestStore(t)
	defer cleanup()
	ctx := context.Background()
	owner, err := st.BootstrapUser(ctx, "owner@example.com", "CorrectHorse123!", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	ctx = store.WithUserID(ctx, owner.ID)
	bundle := buildBundle(t)
	first, err := st.ImportTrelloProject(ctx, bundle.ExportData, bundle.ProjectImportMetadata, bundle.TodoImportMetadataByLocalID, store.ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.ImportTrelloProject(ctx, bundle.ExportData, bundle.ProjectImportMetadata, bundle.TodoImportMetadataByLocalID, store.ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	data, err := st.ExportProject(ctx, store.ModeFull, first.Slug)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := st.PreviewImport(ctx, data, store.ModeFull, "replace")
	if err != nil {
		t.Fatal(err)
	}
	if preview.WillDelete != 1 {
		t.Fatalf("preview would delete %d projects, want 1", preview.WillDelete)
	}
	if _, err := st.ImportProjects(ctx, data, store.ModeFull, "replace"); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM projects WHERE import_batch_id IS NULL`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("projects after replacement: %d, %v", count, err)
	}
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM projects WHERE id = ? AND slug = ?`, second.ID, second.Slug).Scan(&count); err != nil || count != 1 {
		t.Fatalf("unrelated project after replacement: %d, %v", count, err)
	}
}
