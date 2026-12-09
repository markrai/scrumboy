package store

import (
	"context"
	"errors"
	"testing"

	"scrumboy/internal/version"
)

func autoJoinImportFixture(t *testing.T) (*serviceProjectFixture, *ExportData) {
	t.Helper()
	f := newServiceProjectFixture(t)
	data, err := f.st.ExportProject(f.ownerCtx, ModeFull, f.durable.Slug)
	if err != nil {
		t.Fatal(err)
	}
	role := RoleViewer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, false); err != nil {
		t.Fatal(err)
	}
	return f, data
}

func assertOnlyDurableImportedProjectsAutoJoined(t *testing.T, f *serviceProjectFixture, wantAtLeast int) {
	t.Helper()
	var durable, temporary, staged int
	if err := f.db.QueryRow(`
SELECT
  COUNT(*) FILTER (WHERE p.expires_at IS NULL AND p.import_batch_id IS NULL),
  COUNT(*) FILTER (WHERE p.expires_at IS NOT NULL),
  COUNT(*) FILTER (WHERE p.import_batch_id IS NOT NULL)
FROM project_members pm JOIN projects p ON p.id = pm.project_id
WHERE pm.user_id = ?`, f.svc.ID).Scan(&durable, &temporary, &staged); err != nil {
		t.Fatal(err)
	}
	if durable < wantAtLeast || temporary != 0 || staged != 0 {
		t.Fatalf("auto-join memberships durable=%d temporary=%d staged=%d", durable, temporary, staged)
	}
}

func TestServiceAutoJoinBackupCreateCopyAndSBZ(t *testing.T) {
	for _, tc := range []struct {
		name    string
		archive bool
	}{
		{name: "json"},
		{name: "sbz", archive: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, data := autoJoinImportFixture(t)
			var err error
			if tc.archive {
				data.Version = version.ArchiveExportFormatVersion
				_, err = f.st.ImportProjectsWithAssets(f.ownerCtx, data, ModeFull, "copy", &ImportAssetPlan{})
			} else {
				_, err = f.st.ImportProjects(f.ownerCtx, data, ModeFull, "copy")
			}
			if err != nil {
				t.Fatal(err)
			}
			assertOnlyDurableImportedProjectsAutoJoined(t, f, 1)
		})
	}
}

func TestServiceAutoJoinBackupMergeCreatedProject(t *testing.T) {
	f, data := autoJoinImportFixture(t)
	data.Projects[0].Slug = "auto-join-merge-created"
	data.Projects[0].Name = "Auto Join Merge Created"
	if _, err := f.st.ImportProjects(f.ownerCtx, data, ModeFull, "merge"); err != nil {
		t.Fatal(err)
	}
	project, err := f.st.GetProjectBySlug(context.Background(), "auto-join-merge-created")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, project.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("merge-created role = %q", got)
	}
}

func TestServiceAutoJoinBackupReplaceGrantsOnlyAtPromotion(t *testing.T) {
	f, data := autoJoinImportFixture(t)
	if _, err := f.st.ImportProjects(f.ownerCtx, data, ModeFull, "replace"); err != nil {
		t.Fatal(err)
	}
	project, err := f.st.GetProjectBySlug(context.Background(), f.durable.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if project.ID == f.durable.ID {
		t.Fatal("replace did not promote a new staged project")
	}
	if got := roleOf(t, f.serviceFixture, project.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("promoted replacement role = %q", got)
	}
	assertOnlyDurableImportedProjectsAutoJoined(t, f, 1)
}

func TestServiceAutoJoinFailedReplaceLeavesNoStagedGrant(t *testing.T) {
	f, data := autoJoinImportFixture(t)
	forced := errors.New("forced swap failure")
	replaceSwapBeforeCommitHook = func() error { return forced }
	defer func() { replaceSwapBeforeCommitHook = nil }()
	if _, err := f.st.ImportProjects(f.ownerCtx, data, ModeFull, "replace"); !errors.Is(err, forced) {
		t.Fatalf("replace err = %v, want %v", err, forced)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM project_members WHERE user_id = ?`, f.svc.ID); n != 0 {
		t.Fatalf("failed replace left %d service memberships", n)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM projects WHERE import_batch_id IS NOT NULL`); n != 0 {
		t.Fatalf("failed replace left %d staging projects", n)
	}
}
