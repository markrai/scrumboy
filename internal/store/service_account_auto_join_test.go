package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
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
	result, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.ProjectIDs) != 1 {
		t.Fatalf("joined %d projects, want 1 (the durable one)", len(result.ProjectIDs))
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
	if result, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true); err != nil || len(result.ProjectIDs) != 0 {
		t.Fatalf("re-enable: joined=%d err=%v", len(result.ProjectIDs), err)
	}
}

func TestServiceAutoJoinKeepsExistingMembershipRole(t *testing.T) {
	f := newServiceProjectFixture(t)
	if err := f.st.AddProjectMember(f.ownerCtx, f.owner.ID, f.durable.ID, f.svc.ID, RoleViewer); err != nil {
		t.Fatal(err)
	}
	role := RoleMaintainer
	result, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.ProjectIDs) != 0 {
		t.Fatalf("joined %d, want 0", len(result.ProjectIDs))
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("existing role was overwritten: %q", got)
	}
}

func TestServiceAutoJoinNewProjectsAndOptOut(t *testing.T) {
	f := newServiceProjectFixture(t)
	role := RoleMaintainer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, false); err != nil {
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
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, nil, false); err != nil {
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

func TestServiceAutoJoinMultipleAccountsPreserveIndependentRoles(t *testing.T) {
	f := newServiceProjectFixture(t)
	second, err := f.st.CreateServiceAccount(context.Background(), f.owner.ID, "Second Bot")
	if err != nil {
		t.Fatal(err)
	}
	viewer, maintainer := RoleViewer, RoleMaintainer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &viewer, false); err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, second.ID, &maintainer, false); err != nil {
		t.Fatal(err)
	}
	project, err := f.st.CreateProject(f.ownerCtx, "Multiple auto-join accounts")
	if err != nil {
		t.Fatal(err)
	}
	if firstRole, secondRole := roleOf(t, f.serviceFixture, project.ID, f.svc.ID), roleOf(t, f.serviceFixture, project.ID, second.ID); firstRole != "viewer" || secondRole != "maintainer" {
		t.Fatalf("roles first=%q second=%q", firstRole, secondRole)
	}
}

func TestServiceAutoJoinConcurrentPolicyChangeAndProjectCreation(t *testing.T) {
	f := newServiceProjectFixture(t)
	viewer, maintainer := RoleViewer, RoleMaintainer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &viewer, false); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	var wg sync.WaitGroup
	var project Project
	var createErr, policyErr error
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		project, createErr = f.st.CreateProject(f.ownerCtx, "Concurrent auto-join")
	}()
	go func() {
		defer wg.Done()
		<-start
		_, policyErr = f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &maintainer, false)
	}()
	close(start)
	wg.Wait()
	if createErr != nil || policyErr != nil {
		t.Fatalf("createErr=%v policyErr=%v", createErr, policyErr)
	}
	if got := roleOf(t, f.serviceFixture, project.ID, f.svc.ID); got != "viewer" && got != "maintainer" {
		t.Fatalf("concurrent project membership = %q, want policy value from one serialized transaction", got)
	}
}

func TestServiceAutoJoinAuthorizationAndValidation(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	role := RoleViewer
	for name, requester := range map[string]int64{"admin": f.admin.ID, "human": f.human.ID, "service": f.svc.ID} {
		if _, err := f.st.SetServiceAccountAutoJoin(ctx, requester, f.svc.ID, &role, false); !errors.Is(err, ErrUnauthorized) {
			t.Errorf("%s: err = %v, want ErrUnauthorized", name, err)
		}
	}
	if n := f.count(t, `SELECT COUNT(*) FROM service_account_auto_join`); n != 0 {
		t.Fatalf("rows written by rejected callers: %d", n)
	}
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.human.ID, &role, false); !errors.Is(err, ErrNotFound) {
		t.Errorf("human target: err = %v, want ErrNotFound", err)
	}
	for _, bad := range []ProjectRole{"owner", "", "admin"} {
		if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &bad, false); !errors.Is(err, ErrValidation) {
			t.Errorf("role %q: err = %v, want ErrValidation", bad, err)
		}
	}
}

func TestServiceAutoJoinListedAndRemovedWithAccount(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	role := RoleContributor
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &role, false); err != nil {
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
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &maintainer, true); err != nil {
		t.Fatal(err)
	}
	// Lowering the role changes the setting for future projects only; the old seat stays.
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer, false); err != nil {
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
	// Off, a project is created, then ordinary re-enable leaves the gap until explicit backfill.
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, nil, false); err != nil {
		t.Fatal(err)
	}
	gap, err := f.st.CreateProject(f.ownerCtx, "Gap")
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer, false)
	if err != nil || len(result.ProjectIDs) != 0 {
		t.Fatalf("re-enable: joined=%d err=%v", len(result.ProjectIDs), err)
	}
	if got := roleOf(t, f.serviceFixture, gap.ID, f.svc.ID); got != "" {
		t.Fatalf("ordinary re-enable silently restored gap project as %q", got)
	}
	result, err = f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer, true)
	if err != nil || len(result.ProjectIDs) != 1 {
		t.Fatalf("explicit backfill: joined=%d err=%v", len(result.ProjectIDs), err)
	}
	if got := roleOf(t, f.serviceFixture, gap.ID, f.svc.ID); got != "viewer" {
		t.Fatalf("gap project role = %q", got)
	}
	if got := f.count(t, `SELECT COUNT(*) FROM instance_audit_events WHERE action = 'service_account_auto_join_set'`); got != 4 {
		t.Fatalf("set audit events = %d, want 4", got)
	}
	if got := f.count(t, `SELECT COUNT(*) FROM instance_audit_events WHERE action = 'service_account_auto_join_cleared'`); got != 1 {
		t.Fatalf("cleared audit events = %d, want 1", got)
	}
}

func TestServiceAutoJoinRemovalSurvivesOrdinaryPolicyChanges(t *testing.T) {
	f := newServiceProjectFixture(t)
	ctx := context.Background()
	viewer, contributor := RoleViewer, RoleContributor
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &viewer, true); err != nil {
		t.Fatal(err)
	}
	if err := f.st.RemoveProjectMember(f.ownerCtx, f.owner.ID, f.durable.ID, f.svc.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &contributor, false); err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "" {
		t.Fatalf("ordinary role change restored deliberately removed membership as %q", got)
	}
	created, err := f.st.CreateProject(f.ownerCtx, "After policy role change")
	if err != nil {
		t.Fatal(err)
	}
	if got := roleOf(t, f.serviceFixture, created.ID, f.svc.ID); got != "contributor" {
		t.Fatalf("future project role = %q", got)
	}
	result, err := f.st.SetServiceAccountAutoJoin(ctx, f.owner.ID, f.svc.ID, &contributor, true)
	if err != nil || len(result.ProjectIDs) != 1 || result.ProjectIDs[0] != f.durable.ID {
		t.Fatalf("explicit reconciliation = %+v, %v", result, err)
	}
}

func TestServiceAutoJoinAuditsOperationRolesAndActualGrantCount(t *testing.T) {
	f := newServiceProjectFixture(t)
	f.st.instanceAuditEnabled = true
	role := RoleViewer
	result, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true)
	if err != nil {
		t.Fatal(err)
	}
	var raw string
	if err := f.db.QueryRow(`SELECT metadata FROM instance_audit_events WHERE action = ? ORDER BY id DESC LIMIT 1`, instanceActionServiceAutoJoinSet).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var metadata map[string]any
	if err := json.Unmarshal([]byte(raw), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata["previous_role"] != "" || metadata["new_role"] != "viewer" ||
		metadata["operation_type"] != "policy_enabled_and_backfill" ||
		int(metadata["membership_grant_count"].(float64)) != len(result.ProjectIDs) {
		t.Fatalf("instance audit metadata = %+v result=%+v", metadata, result)
	}
	var policyOperation, manualOperation string
	if err := f.db.QueryRow(`SELECT json_extract(metadata, '$.operation_type') FROM audit_events WHERE project_id = ? AND target_id = ? AND action = 'member_added'`, f.durable.ID, f.svc.ID).Scan(&policyOperation); err != nil {
		t.Fatal(err)
	}
	other, err := f.st.CreateServiceAccount(context.Background(), f.owner.ID, "Manual Bot")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.st.AddProjectMember(f.ownerCtx, f.owner.ID, f.durable.ID, other.ID, RoleViewer); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow(`SELECT json_extract(metadata, '$.operation_type') FROM audit_events WHERE project_id = ? AND target_id = ? AND action = 'member_added'`, f.durable.ID, other.ID).Scan(&manualOperation); err != nil {
		t.Fatal(err)
	}
	if policyOperation != autoJoinOperationBackfill || manualOperation != "manual" {
		t.Fatalf("audit operations: policy=%q manual=%q", policyOperation, manualOperation)
	}
}

func TestServiceAutoJoinBackfillRollbackIsAtomic(t *testing.T) {
	f := newServiceProjectFixture(t)
	if _, err := f.db.Exec(`
CREATE TRIGGER fail_auto_join_audit
BEFORE INSERT ON audit_events
WHEN NEW.action = 'member_added'
BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`); err != nil {
		t.Fatal(err)
	}
	role := RoleViewer
	if _, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true); err == nil {
		t.Fatal("backfill succeeded despite forced audit failure")
	}
	if n := f.count(t, `SELECT COUNT(*) FROM service_account_auto_join WHERE user_id = ?`, f.svc.ID); n != 0 {
		t.Fatalf("policy survived failed transaction: %d", n)
	}
	if got := roleOf(t, f.serviceFixture, f.durable.ID, f.svc.ID); got != "" {
		t.Fatalf("membership survived failed transaction: %q", got)
	}
}

func TestServiceAutoJoinBackfill1000Projects(t *testing.T) {
	f := newServiceProjectFixture(t)
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 1000; i++ {
		if _, err := tx.Exec(`INSERT INTO projects(name, slug, estimation_mode, last_activity_at, created_at, updated_at) VALUES (?, ?, 'MODIFIED_FIBONACCI', 1, 1, 1)`, "Scale", fmt.Sprintf("scale-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	role := RoleViewer
	started := time.Now()
	result, err := f.st.SetServiceAccountAutoJoin(context.Background(), f.owner.ID, f.svc.ID, &role, true)
	elapsed := time.Since(started)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.ProjectIDs) != 1001 {
		t.Fatalf("inserted memberships = %d, want 1001", len(result.ProjectIDs))
	}
	t.Logf("backfilled %d durable projects in %s", len(result.ProjectIDs), elapsed)
	if elapsed > 10*time.Second {
		t.Fatalf("1000-project backfill took %s, exceeds 10s regression budget", elapsed)
	}
}
