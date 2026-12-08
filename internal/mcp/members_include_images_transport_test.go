package mcp_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"scrumboy/internal/store"
)

type memberImageTransportFixture struct {
	transport string
	server    *httptest.Server
	serverURL string
	client    *http.Client
	db        *sql.DB
	store     *store.Store
	ownerID   int64
	ownerCtx  context.Context
	sequence  int
}

type memberImageFixtureUser struct {
	user   store.User
	avatar string
}

func newMemberImageTransportFixture(t *testing.T, transport string) *memberImageTransportFixture {
	t.Helper()
	ts, sqlDB, st, cleanup := newTodoUpdateMCPServer(t, "full")
	t.Cleanup(cleanup)
	client := newCookieClient(t, ts)
	bootstrapUser(t, client, ts.URL)
	ownerID := firstUserID(t, sqlDB)
	ownerCtx := store.WithUserID(context.Background(), ownerID)
	ownerAvatar := memberImageAvatar("owner-" + transport)
	if err := st.UpdateUserImage(ownerCtx, ownerID, &ownerAvatar); err != nil {
		t.Fatalf("seed owner avatar: %v", err)
	}
	return &memberImageTransportFixture{
		transport: transport,
		server:    ts,
		serverURL: ts.URL,
		client:    client,
		db:        sqlDB,
		store:     st,
		ownerID:   ownerID,
		ownerCtx:  ownerCtx,
	}
}

func memberImageAvatar(label string) string {
	payload := []byte(strings.Repeat("representative-avatar-fixture-"+label+"|", 32))
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(payload)
}

func (f *memberImageTransportFixture) createProject(t *testing.T, suffix string) store.Project {
	t.Helper()
	project, err := f.store.CreateProject(f.ownerCtx, "member images "+f.transport+" "+suffix)
	if err != nil {
		t.Fatalf("create %s project: %v", suffix, err)
	}
	return project
}

func (f *memberImageTransportFixture) createServiceUser(t *testing.T, label string) memberImageFixtureUser {
	t.Helper()
	f.sequence++
	name := fmt.Sprintf("Image %s %d", label, f.sequence)
	user, err := f.store.CreateServiceAccount(f.ownerCtx, f.ownerID, name)
	if err != nil {
		t.Fatalf("create %s service account: %v", label, err)
	}
	avatar := memberImageAvatar(fmt.Sprintf("%s-%s-%d", f.transport, label, f.sequence))
	if err := f.store.UpdateUserImage(f.ownerCtx, user.ID, &avatar); err != nil {
		t.Fatalf("seed %s avatar: %v", label, err)
	}
	return memberImageFixtureUser{user: user, avatar: avatar}
}

func (f *memberImageTransportFixture) createHumanUser(t *testing.T, label string) memberImageFixtureUser {
	t.Helper()
	f.sequence++
	user, err := f.store.CreateUser(
		context.Background(),
		fmt.Sprintf("member-image-%s-%d@example.com", f.transport, f.sequence),
		"password123",
		fmt.Sprintf("Image %s %d", label, f.sequence),
	)
	if err != nil {
		t.Fatalf("create %s user: %v", label, err)
	}
	avatar := memberImageAvatar(fmt.Sprintf("%s-%s-%d", f.transport, label, f.sequence))
	if err := f.store.UpdateUserImage(f.ownerCtx, user.ID, &avatar); err != nil {
		t.Fatalf("seed %s avatar: %v", label, err)
	}
	return memberImageFixtureUser{user: user, avatar: avatar}
}

func assertMemberImageProjection(
	t *testing.T,
	member map[string]any,
	projectSlug string,
	fixture memberImageFixtureUser,
	role string,
	wantImage bool,
) {
	t.Helper()
	wantKeys := []string{"createdAt", "email", "isService", "name", "projectSlug", "role", "userId"}
	if wantImage {
		wantKeys = []string{"createdAt", "email", "image", "isService", "name", "projectSlug", "role", "userId"}
	}
	if got := sortedMapKeys(member); !reflect.DeepEqual(got, wantKeys) {
		t.Fatalf("member keys=%v want=%v member=%+v", got, wantKeys, member)
	}
	if member["projectSlug"] != projectSlug || int64(member["userId"].(float64)) != fixture.user.ID {
		t.Fatalf("member identity=%+v", member)
	}
	if member["email"] != fixture.user.Email || member["name"] != fixture.user.Name {
		t.Fatalf("member profile=%+v want email=%q name=%q", member, fixture.user.Email, fixture.user.Name)
	}
	if member["role"] != role || member["isService"] != fixture.user.IsService {
		t.Fatalf("member role/service=%+v want role=%q isService=%v", member, role, fixture.user.IsService)
	}
	createdAt, ok := member["createdAt"].(string)
	if !ok {
		t.Fatalf("member createdAt=%#v want timestamp string", member["createdAt"])
	}
	if _, err := time.Parse(time.RFC3339Nano, createdAt); err != nil {
		t.Fatalf("member createdAt=%q: %v", createdAt, err)
	}
	image, hasImage := member["image"]
	if wantImage {
		if !hasImage || image != fixture.avatar {
			t.Fatalf("member image=%#v present=%v want fixture avatar", image, hasImage)
		}
	} else if hasImage {
		t.Fatalf("member image must be omitted, got %#v", image)
	}
}

func memberImageItemByUserID(t *testing.T, items []any, userID int64) map[string]any {
	t.Helper()
	for _, raw := range items {
		member, ok := raw.(map[string]any)
		if ok && int64(member["userId"].(float64)) == userID {
			return member
		}
	}
	t.Fatalf("member %d missing from %+v", userID, items)
	return nil
}

func assertStoredMemberAvatar(t *testing.T, sqlDB *sql.DB, userID int64, want string) {
	t.Helper()
	var got sql.NullString
	if err := sqlDB.QueryRow(`SELECT image FROM users WHERE id = ?`, userID).Scan(&got); err != nil {
		t.Fatalf("read stored avatar for user %d: %v", userID, err)
	}
	if !got.Valid || got.String != want {
		t.Fatalf("stored avatar for user %d=%+v want preserved fixture", userID, got)
	}
}

func projectMembershipStateCount(t *testing.T, sqlDB *sql.DB, projectID int64, table string) int {
	t.Helper()
	query := `SELECT COUNT(*) FROM project_members WHERE project_id = ?`
	if table == "audit" {
		query = `SELECT COUNT(*) FROM audit_events WHERE project_id = ?`
	}
	var count int
	if err := sqlDB.QueryRow(query, projectID).Scan(&count); err != nil {
		t.Fatalf("count %s state: %v", table, err)
	}
	return count
}

func serializedMCPResponseSize(t *testing.T, response map[string]any) int {
	t.Helper()
	b, err := json.Marshal(response)
	if err != nil {
		t.Fatalf("serialize MCP response: %v", err)
	}
	return len(b)
}

func callMemberImageMCPRaw(
	t *testing.T,
	client *http.Client,
	baseURL string,
	transport string,
	tool string,
	args map[string]any,
) (*http.Response, map[string]any, int) {
	t.Helper()
	body := map[string]any{"tool": tool, "input": args}
	url := baseURL + "/mcp"
	if transport == "jsonrpc" {
		body = map[string]any{
			"jsonrpc": "2.0",
			"id":      14,
			"method":  "tools/call",
			"params":  map[string]any{"name": tool, "arguments": args},
		}
		url = baseURL + "/mcp/rpc"
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("encode raw %s request: %v", transport, err)
	}
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(encoded))
	if err != nil {
		t.Fatalf("create raw %s request: %v", transport, err)
	}
	req.Header.Set("Content-Type", "application/json")
	if transport == "legacy" {
		req.Header.Set("X-Scrumboy", "1")
	} else {
		req.Header.Set("MCP-Protocol-Version", "2025-11-25")
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("send raw %s request: %v", transport, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read raw %s response: %v", transport, err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("decode raw %s response: %v body=%q", transport, err, raw)
	}
	return resp, out, len(raw)
}

func TestMembersIncludeImagesMCPTransportProjectionAndValidation(t *testing.T) {
	for _, transport := range []string{"legacy", "jsonrpc"} {
		t.Run(transport, func(t *testing.T) {
			fixture := newMemberImageTransportFixture(t, transport)

			t.Run("members_list", func(t *testing.T) {
				project := fixture.createProject(t, "list")
				target := fixture.createServiceUser(t, "list-target")
				if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, project.ID, target.user.ID, store.RoleContributor); err != nil {
					t.Fatalf("seed list target: %v", err)
				}
				if _, err := fixture.db.Exec(`UPDATE project_members SET role = 'editor' WHERE project_id = ? AND user_id = ?`, project.ID, target.user.ID); err != nil {
					t.Fatalf("seed legacy list role: %v", err)
				}

				var sizes = make(map[string]int)
				for _, variant := range []struct {
					name      string
					include   *bool
					wantImage bool
				}{
					{name: "omitted", wantImage: true},
					{name: "true", include: boolPointer(true), wantImage: true},
					{name: "false", include: boolPointer(false), wantImage: false},
				} {
					t.Run(variant.name, func(t *testing.T) {
						args := map[string]any{"projectSlug": project.Slug}
						if variant.include != nil {
							args["includeImages"] = *variant.include
						}
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_list", args)
						if resp.StatusCode != http.StatusOK {
							t.Fatalf("members_list status=%d response=%+v", resp.StatusCode, out)
						}
						data := membershipMCPData(t, transport, out)
						items := data["items"].([]any)
						if len(items) != 2 {
							t.Fatalf("members_list items=%d want=2: %+v", len(items), items)
						}
						assertMemberImageProjection(t, memberImageItemByUserID(t, items, target.user.ID), project.Slug, target, "contributor", variant.wantImage)
						for _, raw := range items {
							_, hasImage := raw.(map[string]any)["image"]
							if hasImage != variant.wantImage {
								t.Fatalf("members_list %s item image presence=%v want=%v: %+v", variant.name, hasImage, variant.wantImage, raw)
							}
						}
						assertStoredMemberAvatar(t, fixture.db, target.user.ID, target.avatar)
						sizes[variant.name] = serializedMCPResponseSize(t, out)
					})
				}
				if sizes["omitted"] != sizes["true"] {
					t.Fatalf("omitted/true serialized sizes differ: omitted=%d true=%d", sizes["omitted"], sizes["true"])
				}
				if sizes["false"] >= sizes["true"] {
					t.Fatalf("includeImages=false did not shrink response: true=%d false=%d", sizes["true"], sizes["false"])
				}
				t.Logf("%s members_list compact JSON: includeImages=true %d bytes, false %d bytes, savings %d bytes", transport, sizes["true"], sizes["false"], sizes["true"]-sizes["false"])

				for _, invalid := range []struct {
					name  string
					value any
				}{
					{name: "string", value: "false"},
					{name: "null", value: nil},
				} {
					t.Run("invalid "+invalid.name, func(t *testing.T) {
						beforeMembers := projectMembershipStateCount(t, fixture.db, project.ID, "members")
						beforeAudits := projectMembershipStateCount(t, fixture.db, project.ID, "audit")
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_list", map[string]any{
							"projectSlug": project.Slug, "includeImages": invalid.value,
						})
						assertMembershipMCPError(t, transport, resp, out, http.StatusBadRequest, "VALIDATION_ERROR", "invalid input")
						if got := projectMembershipStateCount(t, fixture.db, project.ID, "members"); got != beforeMembers {
							t.Fatalf("invalid members_list changed memberships: before=%d after=%d", beforeMembers, got)
						}
						if got := projectMembershipStateCount(t, fixture.db, project.ID, "audit"); got != beforeAudits {
							t.Fatalf("invalid members_list changed audit state: before=%d after=%d", beforeAudits, got)
						}
					})
				}
			})

			t.Run("members_add", func(t *testing.T) {
				project := fixture.createProject(t, "add")
				for _, variant := range []struct {
					name      string
					include   *bool
					wantImage bool
				}{
					{name: "omitted", wantImage: true},
					{name: "true", include: boolPointer(true), wantImage: true},
					{name: "false", include: boolPointer(false), wantImage: false},
				} {
					t.Run(variant.name, func(t *testing.T) {
						target := fixture.createServiceUser(t, "add-"+variant.name)
						args := map[string]any{
							"projectSlug": project.Slug,
							"userId":      target.user.ID,
							"role":        " Contributor ",
						}
						if variant.include != nil {
							args["includeImages"] = *variant.include
						}
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_add", args)
						if resp.StatusCode != http.StatusOK {
							t.Fatalf("members_add status=%d response=%+v", resp.StatusCode, out)
						}
						member := membershipMCPData(t, transport, out)["member"].(map[string]any)
						assertMemberImageProjection(t, member, project.Slug, target, "contributor", variant.wantImage)
						if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, target.user.ID); err != nil || role != store.RoleContributor {
							t.Fatalf("members_add persisted role=%q want contributor err=%v", role, err)
						}
						if got := membershipMCPAuditCount(t, fixture.db, project.ID, target.user.ID, "member_added"); got != 1 {
							t.Fatalf("members_add audit count=%d want=1", got)
						}
						assertStoredMemberAvatar(t, fixture.db, target.user.ID, target.avatar)
					})
				}

				for _, invalid := range []struct {
					name  string
					value any
				}{
					{name: "string", value: "false"},
					{name: "null", value: nil},
				} {
					t.Run("invalid "+invalid.name+" has no side effects", func(t *testing.T) {
						target := fixture.createServiceUser(t, "add-invalid-"+invalid.name)
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_add", map[string]any{
							"projectSlug":   project.Slug,
							"userId":        target.user.ID,
							"role":          "viewer",
							"includeImages": invalid.value,
						})
						assertMembershipMCPError(t, transport, resp, out, http.StatusBadRequest, "VALIDATION_ERROR", "invalid input")
						if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, target.user.ID); err != nil || role != "" {
							t.Fatalf("invalid members_add persisted role=%q err=%v", role, err)
						}
						if got := membershipMCPAuditCount(t, fixture.db, project.ID, target.user.ID, "member_added"); got != 0 {
							t.Fatalf("invalid members_add audit count=%d want=0", got)
						}
						assertStoredMemberAvatar(t, fixture.db, target.user.ID, target.avatar)
					})
				}
			})

			t.Run("members_updateRole", func(t *testing.T) {
				project := fixture.createProject(t, "update")
				for _, variant := range []struct {
					name      string
					include   *bool
					wantImage bool
				}{
					{name: "omitted", wantImage: true},
					{name: "true", include: boolPointer(true), wantImage: true},
					{name: "false", include: boolPointer(false), wantImage: false},
				} {
					t.Run(variant.name, func(t *testing.T) {
						target := fixture.createServiceUser(t, "update-"+variant.name)
						if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, project.ID, target.user.ID, store.RoleContributor); err != nil {
							t.Fatalf("seed update target: %v", err)
						}
						args := map[string]any{
							"projectSlug": project.Slug,
							"userId":      target.user.ID,
							"role":        " VIEWER ",
						}
						if variant.include != nil {
							args["includeImages"] = *variant.include
						}
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_updateRole", args)
						if resp.StatusCode != http.StatusOK {
							t.Fatalf("members_updateRole status=%d response=%+v", resp.StatusCode, out)
						}
						member := membershipMCPData(t, transport, out)["member"].(map[string]any)
						assertMemberImageProjection(t, member, project.Slug, target, "viewer", variant.wantImage)
						if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, target.user.ID); err != nil || role != store.RoleViewer {
							t.Fatalf("members_updateRole persisted role=%q want viewer err=%v", role, err)
						}
						if got := membershipMCPAuditCount(t, fixture.db, project.ID, target.user.ID, "member_role_changed"); got != 1 {
							t.Fatalf("members_updateRole audit count=%d want=1", got)
						}
						assertStoredMemberAvatar(t, fixture.db, target.user.ID, target.avatar)
					})
				}

				for _, invalid := range []struct {
					name  string
					value any
				}{
					{name: "number", value: 1},
					{name: "null", value: nil},
				} {
					t.Run("invalid "+invalid.name+" has no side effects", func(t *testing.T) {
						target := fixture.createServiceUser(t, "update-invalid-"+invalid.name)
						if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, project.ID, target.user.ID, store.RoleContributor); err != nil {
							t.Fatalf("seed invalid update target: %v", err)
						}
						resp, out := callTodoUpdateMCP(t, fixture.client, fixture.serverURL, transport, "members_updateRole", map[string]any{
							"projectSlug":   project.Slug,
							"userId":        target.user.ID,
							"role":          "viewer",
							"includeImages": invalid.value,
						})
						assertMembershipMCPError(t, transport, resp, out, http.StatusBadRequest, "VALIDATION_ERROR", "invalid input")
						if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, target.user.ID); err != nil || role != store.RoleContributor {
							t.Fatalf("invalid members_updateRole changed role=%q want contributor err=%v", role, err)
						}
						if got := membershipMCPAuditCount(t, fixture.db, project.ID, target.user.ID, "member_role_changed"); got != 0 {
							t.Fatalf("invalid members_updateRole audit count=%d want=0", got)
						}
						assertStoredMemberAvatar(t, fixture.db, target.user.ID, target.avatar)
					})
				}
			})

			t.Run("permission enforcement", func(t *testing.T) {
				listProject := fixture.createProject(t, "permission-list")
				outsider := fixture.createHumanUser(t, "outsider")
				outsiderClient := newSessionClientForUser(t, fixture.server, fixture.store, outsider.user.ID)
				resp, out := callTodoUpdateMCP(t, outsiderClient, fixture.serverURL, transport, "members_list", map[string]any{
					"projectSlug": listProject.Slug, "includeImages": false,
				})
				assertMembershipMCPError(t, transport, resp, out, http.StatusNotFound, "NOT_FOUND", "not found")

				project := fixture.createProject(t, "permission-mutations")
				viewer := fixture.createHumanUser(t, "viewer")
				if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, project.ID, viewer.user.ID, store.RoleViewer); err != nil {
					t.Fatalf("seed permission viewer: %v", err)
				}
				viewerClient := newSessionClientForUser(t, fixture.server, fixture.store, viewer.user.ID)

				addTarget := fixture.createServiceUser(t, "permission-add")
				resp, out = callTodoUpdateMCP(t, viewerClient, fixture.serverURL, transport, "members_add", map[string]any{
					"projectSlug":   project.Slug,
					"userId":        addTarget.user.ID,
					"role":          "viewer",
					"includeImages": false,
				})
				assertMembershipMCPError(t, transport, resp, out, http.StatusForbidden, "FORBIDDEN", "maintainer or higher required")
				if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, addTarget.user.ID); err != nil || role != "" {
					t.Fatalf("forbidden members_add persisted role=%q err=%v", role, err)
				}

				updateTarget := fixture.createServiceUser(t, "permission-update")
				if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, project.ID, updateTarget.user.ID, store.RoleContributor); err != nil {
					t.Fatalf("seed permission update target: %v", err)
				}
				resp, out = callTodoUpdateMCP(t, viewerClient, fixture.serverURL, transport, "members_updateRole", map[string]any{
					"projectSlug":   project.Slug,
					"userId":        updateTarget.user.ID,
					"role":          "viewer",
					"includeImages": false,
				})
				assertMembershipMCPError(t, transport, resp, out, http.StatusForbidden, "FORBIDDEN", "maintainer or higher required")
				if role, err := fixture.store.GetProjectRole(fixture.ownerCtx, project.ID, updateTarget.user.ID); err != nil || role != store.RoleContributor {
					t.Fatalf("forbidden members_updateRole changed role=%q err=%v", role, err)
				}
				if got := membershipMCPAuditCount(t, fixture.db, project.ID, updateTarget.user.ID, "member_role_changed"); got != 0 {
					t.Fatalf("forbidden members_updateRole audit count=%d want=0", got)
				}
			})
		})
	}
}

func boolPointer(v bool) *bool { return &v }

func TestMembersIncludeImagesToolsListSchema(t *testing.T) {
	ts, _, _, cleanup := newTodoUpdateMCPServer(t, "full")
	t.Cleanup(cleanup)
	resp, out := doJSONRPC(t, ts.Client(), ts.URL, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK || out["error"] != nil {
		t.Fatalf("tools/list status/error=%d/%+v response=%+v", resp.StatusCode, out["error"], out)
	}
	tools := out["result"].(map[string]any)["tools"].([]any)
	byName := make(map[string]map[string]any, len(tools))
	for _, raw := range tools {
		tool := raw.(map[string]any)
		byName[tool["name"].(string)] = tool
	}

	for _, tc := range []struct {
		name     string
		required []any
		props    []string
	}{
		{name: "members_list", required: []any{"projectSlug"}, props: []string{"includeImages", "projectSlug"}},
		{name: "members_add", required: []any{"projectSlug", "userId", "role"}, props: []string{"includeImages", "projectSlug", "role", "userId"}},
		{name: "members_updateRole", required: []any{"projectSlug", "userId", "role"}, props: []string{"includeImages", "projectSlug", "role", "userId"}},
	} {
		tool, ok := byName[tc.name]
		if !ok {
			t.Fatalf("%s missing from tools/list", tc.name)
		}
		schema := tool["inputSchema"].(map[string]any)
		if schema["type"] != "object" || schema["additionalProperties"] != false {
			t.Fatalf("%s input schema root=%+v", tc.name, schema)
		}
		if got := schema["required"].([]any); !reflect.DeepEqual(got, tc.required) {
			t.Fatalf("%s required=%v want=%v", tc.name, got, tc.required)
		}
		properties := schema["properties"].(map[string]any)
		if got := sortedMapKeys(properties); !reflect.DeepEqual(got, tc.props) {
			t.Fatalf("%s properties=%v want=%v", tc.name, got, tc.props)
		}
		includeImages, ok := properties["includeImages"].(map[string]any)
		if !ok || includeImages["type"] != "boolean" {
			t.Fatalf("%s includeImages schema=%+v want optional boolean", tc.name, properties["includeImages"])
		}
		description, _ := includeImages["description"].(string)
		if !strings.Contains(description, "default true") || !strings.Contains(strings.ToLower(description), "omit") {
			t.Fatalf("%s includeImages description=%q must document default and omission", tc.name, description)
		}
	}
}

func TestMembersIncludeImagesSerializedTransportSizes(t *testing.T) {
	for _, transport := range []string{"legacy", "jsonrpc"} {
		t.Run(transport, func(t *testing.T) {
			fixture := newMemberImageTransportFixture(t, transport)
			type measuredSize struct {
				withImages    int
				withoutImages int
			}
			measurements := make(map[string]measuredSize, 3)

			listProject := fixture.createProject(t, "size-list")
			listTarget := fixture.createServiceUser(t, "size-list-target")
			if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, listProject.ID, listTarget.user.ID, store.RoleViewer); err != nil {
				t.Fatalf("seed list size target: %v", err)
			}
			resp, withList, withListBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_list", map[string]any{
				"projectSlug": listProject.Slug, "includeImages": true,
			})
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_list with images status=%d response=%+v", resp.StatusCode, withList)
			}
			membershipMCPData(t, transport, withList)
			resp, withoutList, withoutListBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_list", map[string]any{
				"projectSlug": listProject.Slug, "includeImages": false,
			})
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_list without images status=%d response=%+v", resp.StatusCode, withoutList)
			}
			membershipMCPData(t, transport, withoutList)
			measurements["members_list"] = measuredSize{withImages: withListBytes, withoutImages: withoutListBytes}

			addProject := fixture.createProject(t, "size-add")
			addTarget := fixture.createServiceUser(t, "size-add-target")
			addArgs := map[string]any{"projectSlug": addProject.Slug, "userId": addTarget.user.ID, "role": "viewer", "includeImages": true}
			resp, withAdd, withAddBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_add", addArgs)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_add with images status=%d response=%+v", resp.StatusCode, withAdd)
			}
			membershipMCPData(t, transport, withAdd)
			if _, err := fixture.db.Exec(`DELETE FROM project_members WHERE project_id = ? AND user_id = ?`, addProject.ID, addTarget.user.ID); err != nil {
				t.Fatalf("reset add size target: %v", err)
			}
			addArgs["includeImages"] = false
			resp, withoutAdd, withoutAddBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_add", addArgs)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_add without images status=%d response=%+v", resp.StatusCode, withoutAdd)
			}
			membershipMCPData(t, transport, withoutAdd)
			measurements["members_add"] = measuredSize{withImages: withAddBytes, withoutImages: withoutAddBytes}

			updateProject := fixture.createProject(t, "size-update")
			updateTarget := fixture.createServiceUser(t, "size-update-target")
			if err := fixture.store.AddProjectMember(fixture.ownerCtx, fixture.ownerID, updateProject.ID, updateTarget.user.ID, store.RoleContributor); err != nil {
				t.Fatalf("seed update size target: %v", err)
			}
			updateArgs := map[string]any{"projectSlug": updateProject.Slug, "userId": updateTarget.user.ID, "role": "contributor", "includeImages": true}
			resp, withUpdate, withUpdateBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_updateRole", updateArgs)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_updateRole with images status=%d response=%+v", resp.StatusCode, withUpdate)
			}
			membershipMCPData(t, transport, withUpdate)
			updateArgs["includeImages"] = false
			resp, withoutUpdate, withoutUpdateBytes := callMemberImageMCPRaw(t, fixture.client, fixture.serverURL, transport, "members_updateRole", updateArgs)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("members_updateRole without images status=%d response=%+v", resp.StatusCode, withoutUpdate)
			}
			membershipMCPData(t, transport, withoutUpdate)
			measurements["members_updateRole"] = measuredSize{withImages: withUpdateBytes, withoutImages: withoutUpdateBytes}

			for _, tool := range []string{"members_list", "members_add", "members_updateRole"} {
				measurement := measurements[tool]
				if measurement.withoutImages >= measurement.withImages {
					t.Fatalf("%s includeImages=false bytes=%d must be smaller than true bytes=%d", tool, measurement.withoutImages, measurement.withImages)
				}
				t.Logf("%s %s raw response: includeImages=true %d bytes, false %d bytes, savings %d bytes", transport, tool, measurement.withImages, measurement.withoutImages, measurement.withImages-measurement.withoutImages)
			}
		})
	}
}
