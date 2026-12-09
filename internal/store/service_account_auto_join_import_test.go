package store

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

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
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role); err != nil {
		t.Fatal(err)
	}
	return f, data
}

func TestServiceAutoJoinImportIdentityResolutionPrecedesGrant(t *testing.T) {
	for _, archive := range []bool{false, true} {
		format := "json"
		if archive {
			format = "sbz"
		}
		for _, action := range []string{"copy", "merge", "replace"} {
			t.Run(format+"/"+action, func(t *testing.T) {
				f, data := autoJoinImportFixture(t)
				if action == "merge" {
					data.Projects[0].Slug = "identity-order-merge"
					data.Projects[0].Name = "Identity Order Merge"
				}
				now := time.Now().UTC()
				foreignID := f.svc.ID // Coincidental numeric equality is not portable identity.
				data.Projects[0].Todos = append(data.Projects[0].Todos, TodoExport{
					LocalID: 987654, Title: "foreign-assignee-order-check", Status: "backlog",
					Rank: 1, AssigneeUserId: &foreignID, CreatedAt: now, UpdatedAt: now,
				})
				var err error
				if archive {
					data.Version = version.ArchiveExportFormatVersion
					_, err = f.st.ImportProjectsWithAssets(f.ownerCtx, data, ModeFull, action, &ImportAssetPlan{})
				} else {
					_, err = f.st.ImportProjects(f.ownerCtx, data, ModeFull, action)
				}
				if err != nil {
					t.Fatal(err)
				}
				var assignee sql.NullInt64
				var projectID int64
				if err := f.db.QueryRow(`
SELECT t.assignee_user_id, t.project_id
FROM todos t JOIN projects p ON p.id = t.project_id
WHERE t.title = ? AND p.import_batch_id IS NULL`, "foreign-assignee-order-check").Scan(&assignee, &projectID); err != nil {
					t.Fatal(err)
				}
				if assignee.Valid {
					t.Fatalf("foreign numeric assignee resolved to local user %d", assignee.Int64)
				}
				if got := roleOf(t, f.serviceFixture, projectID, f.svc.ID); got != "viewer" {
					t.Fatalf("post-resolution auto-join role = %q", got)
				}
			})
		}
	}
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
