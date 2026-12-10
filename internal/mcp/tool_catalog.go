package mcp

import (
	"scrumboy/internal/store"
)

// mcpToolDef is the MCP-spec shape returned by tools/list for each tool.
type mcpToolDef struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	InputSchema  any    `json:"inputSchema"`
	OutputSchema any    `json:"outputSchema,omitempty"`
}

func projectsListOutputSchema() map[string]any {
	project := jsonSchema("object", map[string]any{
		"projectSlug":        jsonProp("string", "Project identifier (slug)"),
		"projectId":          jsonProp("integer", "Project database ID"),
		"name":               jsonProp("string", "Project name"),
		"dominantColor":      jsonProp("string", "Project dominant color"),
		"defaultSprintWeeks": jsonProp("integer", "Default sprint duration in weeks"),
		"expiresAt":          jsonPropWithNull("string", "Expiration timestamp for temporary projects"),
		"createdAt":          jsonProp("string", "Creation timestamp in RFC3339 format"),
		"updatedAt":          jsonProp("string", "Last update timestamp in RFC3339 format"),
		"role":               jsonProp("string", "Authenticated user's project role"),
	}, []string{"projectSlug", "projectId", "name", "dominantColor", "defaultSprintWeeks", "expiresAt", "createdAt", "updatedAt", "role"})
	return jsonSchema("object", map[string]any{
		"items": map[string]any{
			"type":  "array",
			"items": project,
		},
		"nextCursor": jsonPropWithNull("string", "Cursor for the next page, or null on the final page"),
		"hasMore":    jsonProp("boolean", "Whether another page is available"),
	}, []string{"items", "nextCursor", "hasMore"})
}

// toolCatalogDefinitions holds MCP metadata for every callable tool.
func toolCatalogDefinitions() map[string]mcpToolDef {
	return map[string]mcpToolDef{
		"system_getCapabilities": {
			Name:        "system_getCapabilities",
			Description: "Return adapter capabilities, auth mode, and the list of implemented MCP tools.",
			InputSchema: jsonSchema("object", map[string]any{}, nil),
		},
		"me_get": {
			Name:        "me_get",
			Description: "Return the identity the current credential authenticates as, including service classification and project-creation capability. Requires sign-in.",
			InputSchema: jsonSchema("object", map[string]any{}, nil),
		},
		"projects_list": {
			Name:        "projects_list",
			Description: "List a page of projects visible to the authenticated user, with their role in each project.",
			InputSchema: jsonSchema("object", map[string]any{
				"limit": map[string]any{
					"type":        []string{"integer", "null"},
					"description": "Maximum results to return (default 20, max 100)",
					"default":     20,
					"minimum":     1,
					"maximum":     100,
				},
				"cursor": jsonPropWithNull("string", "Pagination cursor from a previous projects_list call"),
			}, nil),
			OutputSchema: projectsListOutputSchema(),
		},
		"projects_create": {
			Name:        "projects_create",
			Description: "Create a new project as a human identity. Service accounts cannot create projects. The creating user becomes maintainer. Custom workflow columns are not set here; use the workflow_* tools afterward.",
			InputSchema: jsonSchema("object", map[string]any{
				"name": jsonProp("string", "Project name"),
			}, []string{"name"}),
		},
		"projects_update": {
			Name:        "projects_update",
			Description: "Update a project. Only the fields present in the patch object are changed. Requires maintainer or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"patch": jsonObjectProp("Fields to update. Only included fields are changed.", map[string]any{
					"name":               jsonProp("string", "New project name"),
					"defaultSprintWeeks": jsonProp("integer", "Default sprint length in weeks (1 or 2)"),
				}, nil),
			}, []string{"projectSlug", "patch"}),
		},
		"projects_delete": {
			Name:        "projects_delete",
			Description: "Delete a project. Requires maintainer or higher. Anonymous temporary boards cannot be deleted this way.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"todos_create": {
			Name:        "todos_create",
			Description: "Create a new todo item in a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":      jsonProp("string", "Project identifier (slug)"),
				"title":            jsonProp("string", "Title of the todo"),
				"body":             jsonProp("string", "Body or description of the todo"),
				"tags":             jsonArrayProp("string", "Tags to attach to the todo"),
				"columnKey":        jsonProp("string", "Workflow column key (for example backlog, doing, or done)"),
				"estimationPoints": jsonPropWithNull("integer", "Story points estimate"),
				"sprintId":         jsonPropWithNull("integer", "Sprint ID to assign"),
				"assigneeUserId":   jsonPropWithNull("integer", "User ID to assign"),
				"priorityKey":      jsonPropWithNull("string", "Priority tier key to assign"),
				"dueAt":            jsonPropWithNull("string", "Due date as an RFC 3339 timestamp (for example 2026-11-01T17:00:00Z)"),
				"customFields":     jsonObjectProp("Initial custom field values keyed by field key (see customFields_list): a string for text/url fields, a number for number fields", map[string]any{}, nil),
				"position": jsonObjectProp("Position hint within the target column", map[string]any{
					"afterLocalId":  jsonPropWithNull("integer", "Place after this todo local ID"),
					"beforeLocalId": jsonPropWithNull("integer", "Place before this todo local ID"),
				}, nil),
			}, []string{"projectSlug", "title"}),
		},
		"todos_get": {
			Name:        "todos_get",
			Description: "Get a single todo by its project-scoped local ID.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localId":     jsonProp("integer", "Project-scoped todo ID"),
				"brief":       jsonProp("boolean", "Omit the body from the returned todo to save tokens"),
			}, []string{"projectSlug", "localId"}),
		},
		"todos_search": {
			Name:        "todos_search",
			Description: "Search todo link targets in a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":     jsonProp("string", "Project identifier (slug)"),
				"query":           jsonProp("string", "Search query"),
				"limit":           jsonPropWithNull("integer", "Maximum results to return"),
				"excludeLocalIds": jsonArrayProp("integer", "Todo local IDs to exclude"),
			}, []string{"projectSlug"}),
		},
		"todos_update": {
			Name:        "todos_update",
			Description: "Update fields on an existing todo. Only the fields present in the patch object are changed.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localId":     jsonProp("integer", "Project-scoped todo ID"),
				"brief":       jsonProp("boolean", "Omit the body from the returned todo to save tokens"),
				"patch": jsonObjectProp("Fields to update. Only included fields are changed.", map[string]any{
					"title":            jsonProp("string", "New title"),
					"body":             jsonProp("string", "New body or description"),
					"bodyAppend":       jsonProp("string", "Text appended to the body after a blank line (applied after body when both are given)"),
					"tags":             jsonArrayProp("string", "Replace tags with this list"),
					"estimationPoints": jsonPropWithNull("integer", "Story points estimate"),
					"assigneeUserId":   jsonPropWithNull("integer", "Assignee user ID"),
					"createdByUserId":  map[string]any{"type": "integer", "minimum": 1, "description": "Correct the historical creator attribution to an existing user ID; requires project Maintainer access, cannot be cleared, and grants no membership or permissions"},
					"sprintId":         jsonPropWithNull("integer", "Sprint ID"),
					"priorityKey":      jsonPropWithNull("string", "Priority tier key"),
					"dueAt":            jsonPropWithNull("string", "Due date as an RFC 3339 timestamp; null clears it"),
					"customFields":     jsonObjectProp("Custom field values keyed by field key (see customFields_list): a string for text/url fields, a number for number fields, null to clear. Unlisted fields are unchanged.", map[string]any{}, nil),
				}, nil),
			}, []string{"projectSlug", "localId", "patch"}),
		},
		"todos_countCompleted": {
			Name:        "todos_countCompleted",
			Description: "Count todos completed in one project during a bounded calendar period using authoritative completion timestamps and the complete project scope.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"period":      jsonStringEnumProp("Bounded completion period", []string{"this-week"}),
				"timezone":    jsonProp("string", "IANA timezone used for Monday calendar-week boundaries; defaults to UTC"),
			}, []string{"projectSlug", "period"}),
		},
		"todos_delete": {
			Name:        "todos_delete",
			Description: "Delete a todo by its project-scoped local ID.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localId":     jsonProp("integer", "Project-scoped todo ID"),
			}, []string{"projectSlug", "localId"}),
		},
		"todos_archive": {
			Name:        "todos_archive",
			Description: "Archive one or more todos without changing their workflow state or historical timestamps. Requires maintainer access.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localIds":    map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "minItems": 1, "maxItems": store.MaxTodoArchiveBatch, "uniqueItems": true},
			}, []string{"projectSlug", "localIds"}),
		},
		"todos_restore": {
			Name:        "todos_restore",
			Description: "Restore one or more archived todos, preserving their workflow state and historical timestamps.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localIds":    map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "minItems": 1, "maxItems": store.MaxTodoArchiveBatch, "uniqueItems": true},
			}, []string{"projectSlug", "localIds"}),
		},
		"todos_listArchived": {
			Name:        "todos_listArchived",
			Description: "List archived todos of a project, newest archived first, in cursor-paginated pages. Pass the returned nextCursor as cursor to fetch the next page.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"limit":       jsonProp("integer", "Page size, 1-100 (default 50)"),
				"cursor":      jsonProp("string", "nextCursor from the previous page"),
			}, []string{"projectSlug"}),
		},
		"todos_move": {
			Name:        "todos_move",
			Description: "Move a todo to another workflow column, optionally relative to a neighbor.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"localId":       jsonProp("integer", "Project-scoped todo ID"),
				"toColumnKey":   jsonProp("string", "Target workflow column key"),
				"afterLocalId":  jsonPropWithNull("integer", "Place after this todo local ID"),
				"beforeLocalId": jsonPropWithNull("integer", "Place before this todo local ID"),
				"brief":         jsonProp("boolean", "Omit the body from the returned todo to save tokens"),
			}, []string{"projectSlug", "localId", "toColumnKey"}),
		},
		"todos_linksList": {
			Name:        "todos_linksList",
			Description: "List the linked stories for a todo. Returns outbound links (edges where this todo is the source) and inbound links (edges where this todo is the target).",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"localId":     jsonProp("integer", "Project-scoped todo ID"),
			}, []string{"projectSlug", "localId"}),
		},
		"todos_linkAdd": {
			Name:        "todos_linkAdd",
			Description: "Link a todo to another todo (a \"linked story\"). The edge is directed from localId to targetLocalId, and the type describes localId as the subject: for blocks, localId blocks targetLocalId; for parent, localId is the parent of targetLocalId; for duplicates, localId duplicates targetLocalId; relates_to (the default) is a directed related-to edge with the same orientation.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"localId":       jsonProp("integer", "Project-scoped todo ID to link from (the subject of the link type)"),
				"targetLocalId": jsonProp("integer", "Project-scoped todo ID to link to (the object of the link type)"),
				"linkType":      jsonStringEnumProp("Link type describing localId as the subject: relates_to (default), blocks (localId blocks target), duplicates (localId duplicates target), or parent (localId is parent of target)", []string{"relates_to", "blocks", "duplicates", "parent"}),
			}, []string{"projectSlug", "localId", "targetLocalId"}),
		},
		"todos_linkRemove": {
			Name:        "todos_linkRemove",
			Description: "Remove a linked story. Deletes only the directed edge from localId to targetLocalId (the same orientation used by todos_linkAdd); the reverse edge, if any, is left intact.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"localId":       jsonProp("integer", "Project-scoped todo ID to unlink from (link source)"),
				"targetLocalId": jsonProp("integer", "Project-scoped todo ID to unlink (link target)"),
			}, []string{"projectSlug", "localId", "targetLocalId"}),
		},
		"integrations_resourcesList": {
			Name:        "integrations_resourcesList",
			Description: "List external resources explicitly associated with a durable project. Requires membership.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project slug"),
			}, []string{"projectSlug"}),
		},
		"todos_externalLinksList": {
			Name:        "todos_externalLinksList",
			Description: "List external references linked to a card, separate from linked stories.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project slug"),
				"localId":     jsonProp("integer", "Project-scoped card ID"),
			}, []string{"projectSlug", "localId"}),
		},
		"todos_externalLinkAdd": {
			Name:        "todos_externalLinkAdd",
			Description: "Attach a project-associated external resource to a card. Contributor or higher required.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project slug"),
				"localId":     jsonProp("integer", "Project-scoped card ID"),
				"resourceId":  jsonProp("integer", "ID from integrations_resourcesList"),
			}, []string{"projectSlug", "localId", "resourceId"}),
		},
		"todos_externalLinkRemove": {
			Name:        "todos_externalLinkRemove",
			Description: "Unlink an external reference from a card without affecting the provider.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project slug"),
				"localId":     jsonProp("integer", "Project-scoped card ID"),
				"resourceId":  jsonProp("integer", "Linked resource ID"),
			}, []string{"projectSlug", "localId", "resourceId"}),
		},
		"sprints_list": {
			Name:        "sprints_list",
			Description: "List sprints for a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"sprints_get": {
			Name:        "sprints_get",
			Description: "Get a sprint by ID within a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonProp("integer", "Sprint ID"),
			}, []string{"projectSlug", "sprintId"}),
		},
		"sprints_getActive": {
			Name:        "sprints_getActive",
			Description: "Get the currently active sprint for a project, if any.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"sprints_create": {
			Name:        "sprints_create",
			Description: "Create a new sprint in a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":    jsonProp("string", "Project identifier (slug)"),
				"name":           jsonProp("string", "Sprint name"),
				"plannedStartAt": jsonProp("string", "Planned start timestamp in RFC3339 format"),
				"plannedEndAt":   jsonProp("string", "Planned end timestamp in RFC3339 format"),
			}, []string{"projectSlug", "name", "plannedStartAt", "plannedEndAt"}),
		},
		"sprints_activate": {
			Name:        "sprints_activate",
			Description: "Activate a planned sprint.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonProp("integer", "Sprint ID"),
			}, []string{"projectSlug", "sprintId"}),
		},
		"sprints_close": {
			Name:        "sprints_close",
			Description: "Close an active sprint.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonProp("integer", "Sprint ID"),
			}, []string{"projectSlug", "sprintId"}),
		},
		"sprints_update": {
			Name:        "sprints_update",
			Description: "Update a sprint. Only the fields present in patch are changed.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonProp("integer", "Sprint ID"),
				"patch": jsonObjectProp("Fields to update on the sprint.", map[string]any{
					"name":           jsonProp("string", "New sprint name"),
					"plannedStartAt": jsonProp("integer", "Planned start timestamp in Unix milliseconds"),
					"plannedEndAt":   jsonProp("integer", "Planned end timestamp in Unix milliseconds"),
				}, nil),
			}, []string{"projectSlug", "sprintId", "patch"}),
		},
		"sprints_delete": {
			Name:        "sprints_delete",
			Description: "Delete a sprint from a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonProp("integer", "Sprint ID"),
			}, []string{"projectSlug", "sprintId"}),
		},
		"tags_listProject": {
			Name:        "tags_listProject",
			Description: "List project-scoped tags and their counts.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"tags_listMine": {
			Name:        "tags_listMine",
			Description: "List the signed-in user's personal tag library.",
			InputSchema: jsonSchema("object", map[string]any{}, nil),
		},
		"tags_updateMineColor": {
			Name:        "tags_updateMineColor",
			Description: "Set or clear the current user's color preference for a personal tag.",
			InputSchema: jsonSchema("object", map[string]any{
				"tagId": jsonProp("integer", "Tag ID"),
				"color": jsonPropWithNull("string", "Color value; null clears the preference"),
			}, []string{"tagId"}),
		},
		"tags_deleteMine": {
			Name:        "tags_deleteMine",
			Description: "Delete a personal tag.",
			InputSchema: jsonSchema("object", map[string]any{
				"tagId": jsonProp("integer", "Tag ID"),
			}, []string{"tagId"}),
		},
		"tags_updateProjectColor": {
			Name: "tags_updateProjectColor",
			Description: "Set or clear color for a tag in a project. Provide exactly one of tagId or tagName. " +
				"tagName targets a grouped personal label on a durable project and sets only the caller's own " +
				"display color (any authenticated project member); it is rejected on temporary boards, which " +
				"list every tag row with a real tagId. tagId targets a board-scoped tag and updates the " +
				"shared color for everyone (maintainer+). The tag must appear in that project's tags_listProject set.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"tagId":       jsonProp("integer", "Board-scoped tag ID (mutually exclusive with tagName)"),
				"tagName":     jsonProp("string", "Canonical tag name for a personal label on a durable project (mutually exclusive with tagId)"),
				"color":       jsonPropWithNull("string", "Color value; null clears the color"),
			}, []string{"projectSlug"}),
		},
		"tags_deleteProject": {
			Name:        "tags_deleteProject",
			Description: "Delete a project-scoped tag.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"tagId":       jsonProp("integer", "Tag ID"),
			}, []string{"projectSlug", "tagId"}),
		},
		"members_list": {
			Name:        "members_list",
			Description: "List members of a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"includeImages": jsonProp("boolean", "Include inline member images (default true). Set false to omit the base64 image data and shrink the response."),
			}, []string{"projectSlug"}),
		},
		"members_listAvailable": {
			Name:        "members_listAvailable",
			Description: "List users who can be added to a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"members_add": {
			Name:        "members_add",
			Description: "Add a user to a project with the given role.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"userId":        jsonProp("integer", "User ID"),
				"role":          jsonProp("string", "Project role"),
				"includeImages": jsonProp("boolean", "Include the inline member image in the result (default true). Set false to omit it."),
			}, []string{"projectSlug", "userId", "role"}),
		},
		"members_updateRole": {
			Name:        "members_updateRole",
			Description: "Change a project member's role.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":   jsonProp("string", "Project identifier (slug)"),
				"userId":        jsonProp("integer", "User ID"),
				"role":          jsonProp("string", "Project role"),
				"includeImages": jsonProp("boolean", "Include the inline member image in the result (default true). Set false to omit it."),
			}, []string{"projectSlug", "userId", "role"}),
		},
		"members_remove": {
			Name:        "members_remove",
			Description: "Remove a user from a project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"userId":      jsonProp("integer", "User ID"),
			}, []string{"projectSlug", "userId"}),
		},
		"board_get": {
			Name:        "board_get",
			Description: "Get board columns and paginated todo items for a project board view. Prefer tags for multi-tag AND filtering; tag remains the legacy single-tag input. Do not supply tag and tags together, and do not comma-separate tag names. Returned projectSlug fields use the stored canonical slug.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"tag":         jsonProp("string", "Legacy single-tag filter. Prefer tags. Do not supply together with tags. Commas are literal, not separators."),
				"tags": jsonStringArrayProp(
					"Optional list of up to 20 unique tag names after normalization. Todos must match every selected logical tag. Do not supply together with `tag`.",
					1,
				),
				"search":    jsonProp("string", "Filter by search text"),
				"assignee":  jsonProp("string", "Filter by \"me\", \"unassigned\", or a positive user ID encoded as a string"),
				"priority":  jsonProp("string", "Filter by a priority tier key, or \"**none**\" for todos without a priority; omit for all priorities"),
				"sort":      jsonStringEnumProp("Sort items within each lane by creation time (newest or oldest) or due date (due, with undated items last); omit for manual drag-rank order", []string{"newest", "oldest", "due"}),
				"sprintId":  jsonPropWithNull("integer", "Filter by the stored sprint row ID returned as sprintId by sprints_list; this is not the project-local sprint number returned as number"),
				"columnKey": jsonProp("string", "Restrict the response to a single workflow column key (as returned by workflow_list); other columns are omitted entirely instead of being queried and paginated"),
				"limit":     jsonProp("integer", "Maximum items per column"),
				"cursorByColumn": map[string]any{
					"type":                 "object",
					"description":          "Pagination cursor token per workflow column key",
					"additionalProperties": map[string]any{"type": "string"},
				},
			}, []string{"projectSlug"}),
		},
		"workflow_list": {
			Name:        "workflow_list",
			Description: "List a project's workflow columns (board lanes) in position order.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"workflow_create": {
			Name:        "workflow_create",
			Description: "Add a new non-done workflow column (board lane) before the done column. Requires maintainer role or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"name":        jsonProp("string", "Display name for the new column"),
			}, []string{"projectSlug", "name"}),
		},
		"workflow_update": {
			Name:        "workflow_update",
			Description: "Update a workflow column's display name and color (both required). Requires maintainer role or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"columnKey":   jsonProp("string", "Workflow column key to update"),
				"name":        jsonProp("string", "New display name"),
				"color":       jsonProp("string", "New color as a #RRGGBB hex value"),
			}, []string{"projectSlug", "columnKey", "name", "color"}),
		},
		"workflow_delete": {
			Name:        "workflow_delete",
			Description: "Delete an empty non-done workflow column. Requires maintainer role or higher. Rejects the done column, non-empty columns, and deletes that would leave fewer than 2 columns.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"columnKey":   jsonProp("string", "Workflow column key to delete"),
			}, []string{"projectSlug", "columnKey"}),
		},
		"priorities_list": {
			Name:        "priorities_list",
			Description: "List a project's priority tiers in position order.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"priorities_create": {
			Name:        "priorities_create",
			Description: "Add a new priority tier, appended after the existing tiers. Requires maintainer role or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"name":        jsonProp("string", "Display name for the new priority tier"),
			}, []string{"projectSlug", "name"}),
		},
		"priorities_update": {
			Name:        "priorities_update",
			Description: "Update a priority tier's display name and color (both required). Requires maintainer role or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"priorityKey": jsonProp("string", "Priority tier key to update"),
				"name":        jsonProp("string", "New display name"),
				"color":       jsonProp("string", "New color as a #RRGGBB hex value"),
			}, []string{"projectSlug", "priorityKey", "name", "color"}),
		},
		"priorities_delete": {
			Name:        "priorities_delete",
			Description: "Delete an empty priority tier. Requires maintainer role or higher. Rejects non-empty tiers and deletes that would leave zero tiers.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"priorityKey": jsonProp("string", "Priority tier key to delete"),
			}, []string{"projectSlug", "priorityKey"}),
		},
		"customFields_list": {
			Name:        "customFields_list",
			Description: "List a project's custom field definitions (key, name, type text|url|number) in position order. Values are set through todos_update patch.customFields and returned on todos_get.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"customFields_create": {
			Name:        "customFields_create",
			Description: "Define a typed custom field on a project (for example a url field holding a merge request link). Requires maintainer role or higher. At most 25 fields per project.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"name":        jsonProp("string", "Display name"),
				"type":        jsonProp("string", "Field type: text, url (http/https only) or number"),
				"key":         jsonProp("string", "Optional stable key (lowercase letters, digits, underscore); derived from the name when omitted"),
			}, []string{"projectSlug", "name", "type"}),
		},
		"customFields_delete": {
			Name:        "customFields_delete",
			Description: "Delete a custom field definition and every todo value stored under it. Requires maintainer role or higher.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"key":         jsonProp("string", "Custom field key to delete"),
			}, []string{"projectSlug", "key"}),
		},
		"dashboard_getSummary": {
			Name:        "dashboard_getSummary",
			Description: "Get the signed-in user's cross-project dashboard summary: assigned work, completion metrics, WIP, and weekly throughput.",
			InputSchema: jsonSchema("object", map[string]any{
				"timezone": jsonProp("string", "IANA timezone name used for calendar-week boundaries (for example America/New_York); defaults to UTC"),
			}, nil),
		},
		"dashboard_listTodos": {
			Name:        "dashboard_listTodos",
			Description: "List todos assigned to the signed-in user across all projects, paginated.",
			InputSchema: jsonSchema("object", map[string]any{
				"limit":  jsonPropWithNull("integer", "Maximum results to return (default 20, max 100)"),
				"cursor": jsonPropWithNull("string", "Pagination cursor from a previous call"),
				"sort":   jsonProp("string", "Sort order: activity (default) or board"),
			}, nil),
		},
		"metrics_getBurndown": {
			Name:        "metrics_getBurndown",
			Description: "Get real burndown data (fixed scope from window start) for a project, or for a single sprint when sprintId is given.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"sprintId":    jsonPropWithNull("integer", "Sprint ID to scope the burndown to"),
			}, []string{"projectSlug"}),
		},
		"metrics_getBacklogSize": {
			Name:        "metrics_getBacklogSize",
			Description: "Get backlog size data for a project (incomplete count and total scope over time).",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
			}, []string{"projectSlug"}),
		},
		"admin_listUsers": {
			Name:        "admin_listUsers",
			Description: "List all users on the system. Requires the owner or admin system role.",
			InputSchema: jsonSchema("object", map[string]any{}, nil),
		},
		"admin_updateUserRole": {
			Name:        "admin_updateUserRole",
			Description: "Change a user's system role to admin, user, or guest. Requires the owner system role. Promotion to owner is not supported through this tool, and the last owner cannot be demoted.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "User ID"),
				"role":   jsonProp("string", "New system role: admin, user, or guest"),
			}, []string{"userId", "role"}),
		},
		"admin_updateUser": {
			Name:        "admin_updateUser",
			Description: "Change a user's display name and/or email. Requires the owner system role. Service accounts cannot be changed through this tool, and an email already used by another user is rejected.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "User ID"),
				"name":   jsonProp("string", "New display name"),
				"email":  jsonProp("string", "New email address"),
			}, []string{"userId"}),
		},
		"admin_deleteUser": {
			Name:        "admin_deleteUser",
			Description: "Delete a user from the system. Requires the owner system role. A user cannot delete themselves, and the last owner cannot be deleted.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "User ID"),
			}, []string{"userId"}),
		},
		"admin_createServiceAccount": {
			Name:        "admin_createServiceAccount",
			Description: "Create a non-interactive service account without issuing a credential. Requires the owner or admin system role.",
			InputSchema: jsonSchema("object", map[string]any{
				"name": jsonProp("string", "Service account display name"),
			}, []string{"name"}),
		},
		"admin_listServiceAccounts": {
			Name:        "admin_listServiceAccounts",
			Description: "List a bounded page of service accounts. Requires the owner or admin system role.",
			InputSchema: jsonSchema("object", map[string]any{
				"limit":  jsonPropWithNull("integer", "Maximum results to return (default 20, max 100)"),
				"cursor": jsonPropWithNull("string", "Pagination cursor from a previous call"),
			}, nil),
		},
		"admin_deleteServiceAccount": {
			Name:        "admin_deleteServiceAccount",
			Description: "Delete a service account and all remaining credentials. Requires the owner system role and refuses human targets or deletion that would strand a durable project.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "Service account user ID"),
			}, []string{"userId"}),
		},
		"admin_setServiceAccountAutoJoin": {
			Name:        "admin_setServiceAccountAutoJoin",
			Description: "Set only the future-project auto-join policy for a service account. Role is viewer, contributor or maintainer; null/omitted disables it without revoking memberships. Existing projects are never changed. Off by default. Requires the owner system role.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "Service account user ID"),
				"role":   jsonPropWithNull("string", "viewer, contributor or maintainer; null or omitted turns the option off"),
			}, []string{"userId"}),
		},
		"admin_backfillServiceAccountProjects": {
			Name:        "admin_backfillServiceAccountProjects",
			Description: "One-time grant of missing memberships on existing durable projects. Preserves existing roles and does not change the future-project auto-join policy. Requires the owner system role.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "Service account user ID"),
				"role":   jsonProp("string", "Role to grant: viewer, contributor or maintainer"),
			}, []string{"userId", "role"}),
		},
		"admin_createServiceToken": {
			Name:        "admin_createServiceToken",
			Description: "Issue a service-account credential. Requires the owner system role. The plaintext token is returned only by this successful call.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "Service account user ID"),
				"name":   jsonPropWithNull("string", "Optional credential name"),
			}, []string{"userId"}),
		},
		"admin_listServiceTokens": {
			Name:        "admin_listServiceTokens",
			Description: "List bounded, non-secret credential metadata for a service account. Requires the owner or admin system role.",
			InputSchema: jsonSchema("object", map[string]any{
				"userId": jsonProp("integer", "Service account user ID"),
				"limit":  jsonPropWithNull("integer", "Maximum results to return (default 20, max 100)"),
				"cursor": jsonPropWithNull("string", "Pagination cursor from a previous call"),
			}, []string{"userId"}),
		},
		"admin_revokeServiceToken": {
			Name:        "admin_revokeServiceToken",
			Description: "Revoke a service-account credential by token ID. Requires the owner or admin system role and is idempotent for an already-revoked credential.",
			InputSchema: jsonSchema("object", map[string]any{
				"tokenId": jsonProp("integer", "Service credential token ID"),
			}, []string{"tokenId"}),
		},
		"webhooks_create": {
			Name:        "webhooks_create",
			Description: "Create a webhook as a current project Maintainer. Omit serviceAccountUserId for self-ownership, or specify an explicit service-account member as owner. Signing secrets are accepted but never returned.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug":          jsonProp("string", "Project identifier (slug)"),
				"url":                  jsonProp("string", "HTTPS or HTTP destination URL accepted by webhook destination security policy"),
				"events":               jsonStringArrayProp("Event types or * wildcard", 1),
				"secret":               jsonPropWithNull("string", "Optional HMAC-SHA256 signing secret; write-only"),
				"serviceAccountUserId": jsonPropWithNull("integer", "Optional service-account owner user ID; must be an explicit member of this project"),
				"deliveryMode":         jsonPropWithNull("string", "Optional delivery mode: best_effort (default) or durable; durable currently supports only todo.created"),
			}, []string{"projectSlug", "url", "events"}),
		},
		"webhooks_list": {
			Name:        "webhooks_list",
			Description: "List a bounded page of non-secret webhook metadata for one project. Owners receive their complete destination; cross-owner Maintainer rows contain only an explicitly redacted destination preview.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"limit":       jsonPropWithNull("integer", "Maximum results to return (default 20, max 100)"),
				"cursor":      jsonPropWithNull("string", "Pagination cursor from a previous call"),
			}, []string{"projectSlug"}),
		},
		"webhooks_delete": {
			Name:        "webhooks_delete",
			Description: "Delete an owned webhook, or delete a service-owned webhook as a current project Maintainer. Maintainers cannot delete another human's webhook.",
			InputSchema: jsonSchema("object", map[string]any{
				"projectSlug": jsonProp("string", "Project identifier (slug)"),
				"webhookId":   jsonProp("integer", "Webhook subscription ID"),
			}, []string{"projectSlug", "webhookId"}),
		},
	}
}

func (a *Adapter) toolCatalog() []mcpToolDef {
	defs := toolCatalogDefinitions()
	tools := make([]mcpToolDef, 0, len(a.tools))
	for _, name := range a.implementedTools() {
		if def, ok := defs[name]; ok {
			tools = append(tools, def)
		}
	}
	return tools
}

func (a *Adapter) toolDefinition(name string) (mcpToolDef, bool) {
	def, ok := toolCatalogDefinitions()[name]
	return def, ok
}

// jsonSchema builds a JSON Schema object with additionalProperties: false on the root,
// matching decodeInput/DisallowUnknownFields behavior for tool arguments.
func jsonSchema(typ string, properties map[string]any, required []string) map[string]any {
	s := map[string]any{
		"type":                 typ,
		"additionalProperties": false,
	}
	if properties != nil {
		s["properties"] = properties
	}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func jsonProp(typ, description string) map[string]any {
	return map[string]any{"type": typ, "description": description}
}

// jsonStringEnumProp builds a string property constrained to a fixed set of
// allowed values, so MCP clients can constrain generation to valid inputs.
func jsonStringEnumProp(description string, values []string) map[string]any {
	return map[string]any{
		"type":        "string",
		"description": description,
		"enum":        values,
	}
}

func jsonPropWithNull(typ, description string) map[string]any {
	return map[string]any{
		"type":        []string{typ, "null"},
		"description": description,
	}
}

func jsonArrayProp(itemType, description string) map[string]any {
	return map[string]any{
		"type":        "array",
		"description": description,
		"items":       map[string]any{"type": itemType},
	}
}

func jsonStringArrayProp(description string, minItems int) map[string]any {
	return map[string]any{
		"type":        "array",
		"description": description,
		"items":       map[string]any{"type": "string"},
		"minItems":    minItems,
	}
}

func jsonObjectProp(description string, properties map[string]any, required []string) map[string]any {
	s := jsonSchema("object", properties, required)
	s["description"] = description
	return s
}
