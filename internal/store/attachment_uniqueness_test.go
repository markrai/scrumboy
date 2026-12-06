package store

import (
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func requireAttachmentConflict(t *testing.T, err error, reason, name string) {
	t.Helper()
	var conflict *AttachmentConflictError
	if !errors.Is(err, ErrConflict) || !errors.As(err, &conflict) || conflict.Reason != reason || conflict.Filename != name {
		t.Fatalf("conflict = %v; want %s for %q", err, reason, name)
	}
}

func TestAttachmentUniquenessWithinProject(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	ctx := WithUserID(f.ctx, f.owner.ID)
	first := attachmentInput(f, uuid.NewString(), 7, strings.Repeat("a", 64))
	first.Filename = "Straße.txt"
	a, err := f.st.CreateProjectAttachment(ctx, first)
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name   string
		sha    string
		reason string
	}{
		{"Straße.txt", first.SHA256, ReasonAttachmentDuplicateContent},
		{"Other.txt", first.SHA256, ReasonAttachmentDuplicateContent},
		{"STRASSE.TXT", strings.Repeat("b", 64), ReasonAttachmentDuplicateName},
	} {
		in := attachmentInput(f, uuid.NewString(), 7, tc.sha)
		in.Filename = tc.name
		_, err := f.st.CreateProjectAttachment(ctx, in)
		requireAttachmentConflict(t, err, tc.reason, first.Filename)
	}
	second := attachmentInput(f, uuid.NewString(), 8, strings.Repeat("b", 64))
	second.Filename = "Résumé.txt"
	b, err := f.st.CreateProjectAttachment(ctx, second)
	if err != nil {
		t.Fatal(err)
	}
	in := attachmentInput(f, uuid.NewString(), 1, strings.Repeat("c", 64))
	in.Filename = "RE\u0301SUME\u0301.TXT"
	_, err = f.st.CreateProjectAttachment(ctx, in)
	requireAttachmentConflict(t, err, ReasonAttachmentDuplicateName, second.Filename)

	_, err = f.st.RenameProjectAttachment(ctx, b.UUID, "STRASSE.txt")
	requireAttachmentConflict(t, err, ReasonAttachmentDuplicateName, first.Filename)
	renamed, err := f.st.RenameProjectAttachment(ctx, a.UUID, "STRASSE.TXT")
	if err != nil || renamed.UUID != a.UUID || renamed.Filename != "STRASSE.TXT" {
		t.Fatalf("case-only rename = %+v, %v", renamed, err)
	}
	if project, instance, err := f.st.AssetUsage(ctx, f.project.ID); err != nil || project != 15 || instance != 15 {
		t.Fatalf("usage = %d/%d, %v", project, instance, err)
	}
	if countRows(t, f.st.db, `SELECT COUNT(*) FROM project_attachments WHERE project_id = ?`, f.project.ID) != 2 {
		t.Fatal("conflict changed row count")
	}

	other, err := f.st.CreateProject(ctx, "Another project")
	if err != nil {
		t.Fatal(err)
	}
	todo, err := f.st.CreateTodo(ctx, other.ID, CreateTodoInput{Title: "Story", ColumnKey: DefaultColumnBacklog}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	first.UUID, first.ProjectID, first.TodoLocalID = uuid.NewString(), other.ID, todo.LocalID
	if _, err := f.st.CreateProjectAttachment(ctx, first); err != nil {
		t.Fatalf("cross-project upload: %v", err)
	}
	if _, err := f.st.DeleteProjectAttachment(ctx, a.UUID); err != nil {
		t.Fatal(err)
	}
	first.UUID, first.ProjectID, first.TodoLocalID = uuid.NewString(), f.project.ID, f.todo.LocalID
	if replacement, err := f.st.CreateProjectAttachment(ctx, first); err != nil || replacement.UUID == a.UUID {
		t.Fatalf("upload after deletion: %+v, %v", replacement, err)
	}
}

func TestAttachmentConcurrentDuplicateUploads(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	ctx := WithUserID(f.ctx, f.owner.ID)
	for _, tc := range []struct {
		nameA string
		nameB string
		shaA  string
		shaB  string
		want  string
	}{
		{"first.txt", "second.txt", strings.Repeat("a", 64), strings.Repeat("a", 64), ReasonAttachmentDuplicateContent},
		{"Third.txt", "THIRD.TXT", strings.Repeat("b", 64), strings.Repeat("c", 64), ReasonAttachmentDuplicateName},
	} {
		inputs := []CreateProjectAttachmentInput{
			attachmentInput(f, uuid.NewString(), 3, tc.shaA),
			attachmentInput(f, uuid.NewString(), 3, tc.shaB),
		}
		inputs[0].Filename, inputs[1].Filename = tc.nameA, tc.nameB
		start := make(chan struct{})
		errs := make([]error, 2)
		var wg sync.WaitGroup
		for i := range inputs {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				<-start
				_, errs[i] = f.st.CreateProjectAttachment(ctx, inputs[i])
			}(i)
		}
		close(start)
		wg.Wait()
		successes, conflicts := 0, 0
		for _, err := range errs {
			if err == nil {
				successes++
				continue
			}
			var conflict *AttachmentConflictError
			if !errors.As(err, &conflict) || conflict.Reason != tc.want {
				t.Fatalf("unexpected error: %v", err)
			}
			conflicts++
		}
		if successes != 1 || conflicts != 1 {
			t.Fatalf("concurrent results = %v", errs)
		}
	}
	if countRows(t, f.st.db, `SELECT COUNT(*) FROM project_attachments WHERE project_id = ?`, f.project.ID) != 2 {
		t.Fatal("concurrent conflicts changed expected row count")
	}
}
