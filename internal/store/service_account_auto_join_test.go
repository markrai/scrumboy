package store

import (
	"context"
	"errors"
	"testing"
)

func roleOf(t *testing.T, f *serviceFixture, projectID, userID int64) string {
	t.Helper()
	var role string
	err := f.db.QueryRow(`SELECT role FROM project_members WHERE project_id = ? AND user_id = ?`, projectID, userID).Scan(&role)
	if err != nil {
		return ""
	}
	return role
}

func TestServiceAutoJoinOffByDefault(t *testing.T) {
	f := newServiceProjectFixture(t)
	p, err := f.st.CreateProject(f.ownerCtx, "After")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, p.ID, f.svc.ID); got != "" {
		t.Fatalf("service account joined a project without opting in: %q", got)
	}
	f.assertHoldsNoProjects(t)
}

func TestServiceAutoJoinBackfillsDurableProjectsOnly(t *testing.T) {
	f := newServiceProjectFixture(t)
	role := RoleContributor
	n, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("joined %d projects, want 1 (the durable one)", n)
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "contributor" {
		t.Fatalf("durable role = %q", got)
	}
	for name, id := range map[string]int64{"temp": f.temp.ID, "anon": f.anon.ID} {
		if got := roleOf(t, f.serviceFixture, id, f.svc.ID); got != "" {
			t.Errorf("%s board joined as %q", name, got)
		}
	}
	// Idempotent: a second call joins nothing new.
	if n, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role); err != nil || n != 0 {
		t.Fatalf("re-enable: n=%d err=%v", n, err)
	}
}

func TestServiceAutoJoinKeepsExistingMembershipRole(t *testing.T) {
	f := newServiceProjectFixture(t)
	if err := f.st.AddProjectMember(f.ownerCtx, f.owner.ID, f.durable.ID, f.svc.ID, RoleViewer); err != nil {
		t.Fatal(err)
	}
	role := RoleMaintainer
	n, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role)
	if err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("joined %d, want 0", n)
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("existing role was overwritten: %q", got)
	}
}

func TestServiceAutoJoinNewProjectsAndOptOut(t *testing.T) {
	f := newServiceProjectFixture(t)
	role := RoleMaintainer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role); err != nil {
		t.Fatal(err)
	}
	p, err := f.st.CreateProject(f.ownerCtx, "New board")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, p.ID, f.svc.ID); got != "maintainer" {
		t.Fatalf("new project role = %q", got)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM audit_events WHERE project_id = ? AND action = 'member_added' AND target_id = ?`, p.ID, f.svc.ID); n != 1 {
		t.Fatalf("member_added audit rows = %d, want 1", n)
	}
	// A temporary board created later is not joined.
	tmp, err := f.st.CreateAnonymousBoard(f.ownerCtx)
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, tmp.ID, f.svc.ID); got != "" {
		t.Fatalf("temporary board joined as %q", got)
	}

	// Opt out: memberships stay, later projects are not joined.
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, p.ID, f.svc.ID); got != "maintainer" {
		t.Fatalf("opt-out removed an existing membership: %q", got)
	}
	after, err := f.st.CreateProject(f.ownerCtx, "After opt-out")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, after.ID, f.svc.ID); got != "" {
		t.Fatalf("joined after opt-out: %q", got)
	}
}

func TestServiceAutoJoinAuthorizationAndValidation(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	role := RoleViewer
	for name, requester := range map[string]int64{"admin": f.admin.ID, "human": f.human.ID, "service": f.svc.ID} {
		if _, err := f.st.SetServiceAccountAutoJoin(ctx, requester, f.svc.ID, &role); !errors.Is(err, ErrUnauthorized) {
			t.Errorf("%s: err = %v, want ErrUnauthorized", name, err)
		}
	}
	if n := f.count(t, `SELECT COUNT(*) FROM service_account_auto_join`); n != 0 {
		t.Fatalf("rows written by rejected callers: %d", n)
	}
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.human.ID, &role); !errors.Is(err, ErrNotFound) {
		t.Errorf("human target: err = %v, want ErrNotFound", err)
	}
	for _, bad := range []ProjectRole{"owner", "", "admin"} {
		if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &bad); !errors.Is(err, ErrValidation) {
			t.Errorf("role %q: err = %v, want ErrValidation", bad, err)
		}
	}
}

func TestServiceAutoJoinListedAndRemovedWithAccount(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	role := RoleContributor
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &role); err != nil {
		t.Fatal(err)
	}
	items, _, err := f.st.ListServiceAccounts(ctx, f.owner.ID, 10, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].AutoJoinRole != RoleContributor {
		t.Fatalf("list = %+v", items)
	}
	// The account holds no sole-Maintainer seat, so the owner can delete it; the setting goes too.
	if err := f.st.DeleteServiceAccount(ctx, f.owner.ID, f.svc.ID); err != nil {
		t.Fatal(err)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM service_account_auto_join`); n != 0 {
		t.Fatalf("auto-join row survived account deletion: %d", n)
	}
}

func TestServiceAutoJoinRoleChangeAndReEnable(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	f.st.instanceAuditEnabled = true
	maintainer, viewer := RoleMaintainer, RoleViewer
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &maintainer); err != nil {
		t.Fatal(err)
	}
	// Lowering the role changes the setting for future projects only; the old seat stays.
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer); err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "maintainer" {
		t.Fatalf("existing seat changed to %q", got)
	}
	next, err := f.st.CreateProject(f.ownerCtx, "Next")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, next.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("new project role = %q, want the lowered role", got)
	}
	// Off, a project is created, on again: the gap is backfilled.
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, nil); err != nil {
		t.Fatal(err)
	}
	gap, err := f.st.CreateProject(f.ownerCtx, "Gap")
	if err != nil {
		t.Fatal(err)
	}
	n, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer)
	if err != nil || n != 1 {
		t.Fatalf("re-enable: n=%d err=%v", n, err)
	}
	if got := roleOf(t, f.serviceFixture, gap.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("gap project role = %q", got)
	}
	if got := f.count(t, `SELECT COUNT(*) FROM instance_audit_events WHERE action = 'service_account_auto_join_set'`); got != 3 {
		t.Fatalf("set audit events = %d, want 3", got)
	}
	if got := f.count(t, `SELECT COUNT(*) FROM instance_audit_events WHERE action = 'service_account_auto_join_cleared'`); got != 1 {
		t.Fatalf("cleared audit events = %d, want 1", got)
	}
}
