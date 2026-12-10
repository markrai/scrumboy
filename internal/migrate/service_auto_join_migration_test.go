package migrate

import (
	"context"
	"strings"
	"testing"
)

const serviceAutoJoinMigration = "104_add_service_account_auto_join.sql"
const serviceAutoJoinRepairMigration = "105_repair_service_account_auto_join_eligibility.sql"

func TestMigration104UpgradeAddsEligiblePolicyWithoutChangingExistingAccess(t *testing.T) {
	ctx := context.Background()
	db := openRawTestDB(t)
	applyMigrationsBefore(t, db, serviceAutoJoinMigration)
	if _, err := db.ExecContext(ctx, `
INSERT INTO users(id, public_id, email, name, created_at, system_role, is_service) VALUES
  (1, '11111111-1111-4111-8111-111111111111', 'owner@example.com', 'Owner', 1, 'owner', 0),
  (2, '22222222-2222-4222-8222-222222222222', 'human@example.com', 'Human', 1, 'user', 0),
  (3, '33333333-3333-4333-8333-333333333333', 'svc-33333333-3333-4333-8333-333333333333@service.invalid', 'Bot', 1, 'user', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
INSERT INTO projects(id, name, slug, estimation_mode, owner_user_id, last_activity_at, created_at, updated_at)
VALUES (1, 'Existing', 'existing', 'MODIFIED_FIBONACCI', 1, 1, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if err := applyOne(ctx, db, serviceAutoJoinMigration); err != nil {
		t.Fatal(err)
	}
	var policies, memberships, projects int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM service_account_auto_join`).Scan(&policies); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM project_members`).Scan(&memberships); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM projects`).Scan(&projects); err != nil {
		t.Fatal(err)
	}
	if policies != 0 || memberships != 0 || projects != 1 {
		t.Fatalf("upgrade state policies=%d memberships=%d projects=%d", policies, memberships, projects)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (3, 'viewer', 1)`); err != nil {
		t.Fatalf("service policy rejected: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (2, 'viewer', 1)`); err == nil || !strings.Contains(err.Error(), "service identity:") {
		t.Fatalf("human policy err=%v, want service-identity trigger", err)
	}
}

func TestMigration105RepairsAlreadyApplied104Nondestructively(t *testing.T) {
	ctx := context.Background()
	db := openRawTestDB(t)
	applyMigrationsBefore(t, db, serviceAutoJoinMigration)
	if _, err := db.ExecContext(ctx, `
INSERT INTO users(id, public_id, email, name, created_at, system_role, is_service) VALUES
  (1, '11111111-1111-4111-8111-111111111111', 'human@example.com', 'Human', 1, 'user', 0),
  (2, '22222222-2222-4222-8222-222222222222', 'svc-22222222-2222-4222-8222-222222222222@service.invalid', 'Bot', 1, 'user', 1)`); err != nil {
		t.Fatal(err)
	}
	if err := applyOne(ctx, db, serviceAutoJoinMigration); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (2, 'contributor', 7);
DROP TRIGGER trg_service_account_auto_join_require_service_insert;
DROP TRIGGER trg_service_account_auto_join_require_service_update;`); err != nil {
		t.Fatal(err)
	}
	if err := applyOne(ctx, db, serviceAutoJoinRepairMigration); err != nil {
		t.Fatal(err)
	}
	var role string
	var createdAt int64
	if err := db.QueryRowContext(ctx, `SELECT role, created_at FROM service_account_auto_join WHERE user_id = 2`).Scan(&role, &createdAt); err != nil {
		t.Fatal(err)
	}
	if role != "contributor" || createdAt != 7 {
		t.Fatalf("policy changed during repair: role=%q created_at=%d", role, createdAt)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (1, 'viewer', 1)`); err == nil || !strings.Contains(err.Error(), "service identity:") {
		t.Fatalf("repaired human policy err=%v, want service-identity trigger", err)
	}
}
