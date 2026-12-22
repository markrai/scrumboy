export const SUPPORTED_LOCALES = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "id", "ur", "ru", "de", "ja", "sw", "vi", "tr", "ko", "fa", "th", "it", "ms", "pl", "uk", "pseudo"] as const;
export type LocaleId = typeof SUPPORTED_LOCALES[number];
export const PUBLIC_LOCALES = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "id", "ur", "ru", "de", "ja", "sw", "vi", "tr", "ko", "fa", "th", "it", "ms", "pl", "uk"] as const;
export type PublicLocaleId = typeof PUBLIC_LOCALES[number];
export type PublicLocaleOption = { id: PublicLocaleId; label: string; flagSrc: string };
export type MessageCatalog = Record<string, string>;
export type MessageValues = Record<string, string | number | boolean | null | undefined>;

export const LOCALE_STORAGE_KEY = "scrumboy.locale";
export const I18N_LOCALE_CHANGED = "scrumboy:i18n-locale-changed";
const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
export const LOCALE_LABELS: Record<LocaleId, string> = {
  en: "English",
  de: "Deutsch",
  it: "Italiano",
  ms: "Bahasa Melayu",
  pl: "Polski",
  uk: "Українська",
  fr: "Français",
  bn: "বাংলা",
  pt: "Português (Brasil)",
  es: "Español (Latinoamérica)",
  ar: "العربية",
  ru: "Русский",
  ja: "日本語",
  sw: "Kiswahili",
  tr: "Türkçe",
  ko: "한국어",
  zh: "简体中文",
  id: "Bahasa Indonesia",
  vi: "Tiếng Việt",
  th: "ไทย",
  ur: "اردو",
  fa: "فارسی",
  hi: "हिन्दी",
  pseudo: "Pseudo",
};

export const PUBLIC_LOCALE_FLAG_PATHS: Record<PublicLocaleId, string> = {
  en: "/assets/flags/us.svg",
  de: "/assets/flags/de.svg",
  it: "/assets/flags/it.svg",
  ms: "/assets/flags/my.svg",
  pl: "/assets/flags/pl.svg",
  uk: "/assets/flags/ua.svg",
  fr: "/assets/flags/fr.svg",
  bn: "/assets/flags/bd.svg",
  pt: "/assets/flags/br.svg",
  es: "/assets/flags/mx.svg",
  ar: "/assets/flags/sa.svg",
  ru: "/assets/flags/ru.svg",
  ja: "/assets/flags/jp.svg",
  sw: "/assets/flags/tz.svg",
  tr: "/assets/flags/tr.svg",
  ko: "/assets/flags/kr.svg",
  zh: "/assets/flags/cn.svg",
  id: "/assets/flags/id.svg",
  vi: "/assets/flags/vn.svg",
  th: "/assets/flags/th.svg",
  ur: "/assets/flags/pk.svg",
  fa: "/assets/flags/ir.svg",
  hi: "/assets/flags/in.svg",
};

const BOOTSTRAP_EN_CATALOG: MessageCatalog = {
  "common.add": "Add",
  "common.apply": "Apply",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.confirm": "Confirm",
  "common.delete": "Delete",
  "common.prompt": "Prompt",
  "common.remove": "Remove",
  "common.save": "Save",
  "common.value": "Value",
  "auth.2fa.accountFallback": "your account",
  "auth.2fa.failed": "Verification failed.",
  "auth.2fa.helper": "Enter the 6-digit code from your authenticator app, or a recovery code.",
  "auth.2fa.placeholder": "Code for {account}",
  "auth.2fa.submit": "Verify",
  "auth.2fa.title": "Two-factor authentication",
  "auth.actions.bootstrap": "Bootstrap",
  "auth.actions.login": "Sign in with your Scrumboy password",
  "auth.actions.resetPassword": "Reset Password",
  "auth.bootstrap.failed": "Setup failed.",
  "auth.bootstrap.title": "First-time setup",
  "auth.fields.confirmPassword.label": "Confirm password",
  "auth.fields.confirmPassword.placeholder": "Confirm new password",
  "auth.fields.email.placeholder": "Email",
  "auth.fields.name.placeholder": "Name",
  "auth.fields.newPassword.label": "New password",
  "auth.fields.newPassword.placeholder": "Min 8 characters",
  "auth.fields.password.placeholder": "Password",
  "auth.forgot.backToSignIn": "Back to sign in",
  "auth.forgot.failed": "Could not request a password reset.",
  "auth.forgot.helper": "Enter your email to reset your Scrumboy password. If you sign in with SSO, reset your SSO credentials through your organization’s identity provider.",
  "auth.forgot.link": "Forgot your Scrumboy password?",
  "auth.forgot.submit": "Send reset link",
  "auth.forgot.success": "If an account exists for that email address, a password reset email has been sent.",
  "auth.forgot.title": "Reset your password",
  "auth.login.failed": "Login failed.",
  "auth.oidc.button": "Continue with SSO",
  "auth.oidc.error.email": "A verified email address is required.",
  "auth.oidc.error.auth_time": "Your SSO provider did not supply a valid recent-authentication time. Ask the operator to verify max_age and auth_time support.",
  "auth.oidc.error.identity_mismatch": "The SSO identity did not match the account being verified.",
  "auth.oidc.error.link_rejected": "SSO could not be connected. Verify that the provider email matches your Scrumboy email.",
  "auth.oidc.error.domain_not_allowed": "Sign-up is restricted to specific email domains, and your account's email is not on the list. Contact an administrator for access.",
  "auth.oidc.error.link_required": "This SSO identity cannot be signed in automatically. Sign in with your Scrumboy password and use Connect SSO.",
  "auth.oidc.error.session_changed": "Your Scrumboy session changed during SSO verification. Start again.",
  "auth.oidc.error.generic": "Authentication failed.",
  "auth.oidc.error.provider": "The identity provider returned an error.",
  "auth.oidc.error.state_invalid": "Login session expired or invalid. Please try again.",
  "auth.oidc.error.token": "Authentication failed. Please try again.",
  "auth.password.hide": "Hide password",
  "auth.password.show": "Show password",
  "auth.reset.helper": "Enter your new password. The link expires in 30 minutes.",
  "auth.reset.invalidLink": "Invalid or missing reset link",
  "auth.reset.invalidOrExpiredToken": "Invalid or expired reset token",
  "auth.reset.passwordsMismatch": "Passwords do not match",
  "auth.reset.success": "Password reset successfully. Please log in.",
  "auth.reset.title": "Reset Password",
  "auth.shared.helper": "Authentication is enabled for this instance. Anonymous boards remain shareable by URL; durable projects require sign-in.",
  "auth.shared.or": "or",
  "auth.signIn.title": "Sign in",
  "board.actions.changeProjectImage": "Change project image",
  "board.actions.clearSearch": "Clear search",
  "board.actions.deleteProject": "Delete project",
  "board.actions.manageMembers": "Members",
  "board.actions.newTodo": "New Todo",
  "board.actions.openWall": "Open wall",
  "board.actions.openArchive": "Archive",
  "board.actions.renameProject": "Rename",
  "board.actions.settings": "Settings",
  "board.backToProjects": "\u2190 Projects",
  "board.bulkEdit.editingMultiple": "Editing {count} todos.",
  "board.bulkEdit.editingSingle": "Editing 1 todo.",
  "board.bulkEdit.noTodosSelected": "No todos on the board to edit.",
  "board.bulkEdit.nothingToUpdate": "Nothing to update.",
  "board.bulkEdit.removeTag": "Remove tag",
  "board.bulkEdit.title": "Bulk edit",
  "board.bulkEdit.updatedMultiple": "Updated {count} todos",
  "board.bulkEdit.updatedPartial": "Updated {success} of {total} todos ({failed} failed)",
  "board.bulkEdit.updatedSingle": "Updated 1 todo",
  "board.filters.all": "All",
  "board.filters.allSprints": "All sprints",
  "board.filters.allAssignees": "All assignees",
  "board.filters.allPriorities": "All priorities",
  "board.filters.assignee": "Assignee",
  "board.filters.clearTag": "Clear tag filter {name}",
  "board.filters.assignedToMe": "Assigned to me",
  "board.filters.defaultOrder": "Default order",
  "board.filters.filteringOn": "Filtering: {value}",
  "board.filters.label": "Tags:",
  "board.filters.newestFirst": "Newest first",
  "board.filters.next": "Next tags",
  "board.filters.noPriority": "No priority",
  "board.filters.oldestFirst": "Oldest first",
  "board.filters.dueSoon": "Due soon",
  "board.filters.openFilters": "Filters",
  "board.filters.previous": "Previous tags",
  "board.filters.priority": "Priority",
  "board.filters.scheduled": "Scheduled",
  "board.filters.sort": "Sort",
  "board.filters.sprint": "Sprint",
  "board.filters.sortedBy": "Sorted: {value}",
  "board.filters.unassigned": "Unassigned",
  "board.filters.unscheduled": "Unscheduled",
  "board.loadMore": "Load more",
  "board.loadMoreFailed": "Failed to load more",
  "board.members.addFailed": "Failed to add member",
  "board.members.addMember": "Add Member",
  "board.members.addNewMember": "Add New Member",
  "board.members.added": "Member added successfully",
  "board.members.allUsersAreMembers": "All users are already members",
  "board.members.close": "Close",
  "board.members.currentMembers": "Current Members",
  "board.members.demoteAction": "Demote",
  "board.members.demoteConfirm": "Demote {name} to {role}?",
  "board.members.demoteTitle": "Demote member?",
  "board.members.dialogTitle": "Manage Members",
  "board.members.dialogTitleReadOnly": "Members",
  "board.members.loadFailed": "Failed to load members",
  "board.members.noMembers": "No members yet",
  "board.members.projectLabel": "Project: {name}",
  "board.members.remove": "Remove",
  "board.members.removeConfirm": "Remove {name} from this project?",
  "board.members.removeFailed": "Failed to remove member",
  "board.members.removeFromProject": "Remove from project",
  "board.members.removeTitle": "Remove member?",
  "board.members.removed": "Member removed from project",
  "board.members.role": "Role",
  "board.members.role.contributor": "Contributor",
  "board.members.role.maintainer": "Maintainer",
  "board.members.role.viewer": "Viewer",
  "board.members.roleUpdated": "Role updated",
  "board.members.selectUser": "Select a user...",
  "board.members.thisMember": "this member",
  "board.members.updateRoleFailed": "Failed to update role",
  "board.members.user": "User",
  "board.noResults": "No todos found matching \"{search}\"",
  "board.openTodo.accessDenied": "You don't have access to this todo",
  "board.openTodo.failed": "Failed to load todo",
  "board.openTodo.notFound": "Todo not found",
  "board.project.imageUpdated": "Project image updated",
  "board.project.imageUploadFailed": "Upload failed",
  "board.project.deleteFailed": "Failed to delete project",
  "board.project.nameLabel": "Project Name",
  "board.project.namePlaceholder": "Project name",
  "board.project.renamed": "Project renamed",
  "board.project.renameAction": "Rename",
  "board.project.renameFailed": "Failed to rename project",
  "board.project.renameTitle": "Rename Project",
  "board.refreshFailed": "Failed to refresh board",
  "board.search.placeholder.desktop": "Search todos...",
  "board.search.placeholder.mobile": "Search",
  "board.selection.multiple": "Edit {count} selected",
  "board.selection.single": "Edit 1 selected",
  "board.status.backlog": "Backlog",
  "board.todo.dragCard": "Drag card",
  "board.todo.moveFailed": "Failed to move todo",
  "board.todo.movedTo": "Todo moved to {lane}",
  "board.voice.boardChanged": "The board changed before commands opened",
  "board.voice.loadFailed": "Commands failed to load",
  "board.voice.unavailable": "Commands are unavailable for this board",
  "board.wallOpenFailed": "Could not open the wall",
  "dashboard.empty.assignedTodos": "No todos assigned to you.",
  "dashboard.loadMore.action": "Load more",
  "dashboard.loadMore.loading": "Loading...",
  "dashboard.loadMore.loadingAria": "Loading more",
  "dashboard.loading.assignedTodos": "Loading assigned todos...",
  "dashboard.project.openTitle": "Open {name}",
  "dashboard.sort.activity": "Activity",
  "dashboard.sort.board.long": "Board Order (per project)",
  "dashboard.sort.board.short": "Board Order",
  "dashboard.sort.hint": "Order matches each project's board: column, then drag order. Projects appear in a fixed order (not alphabetical or by activity).",
  "dashboard.sort.label": "Sort",
  "dashboard.sprint.unscheduled": "Unscheduled",
  "dashboard.stats.assigned": "ASSIGNED",
  "dashboard.stats.avgLeadTime": "Avg. lead time",
  "dashboard.stats.currentSprint": "CURRENT SPRINT",
  "dashboard.stats.inProgress": "In progress",
  "dashboard.stats.leadTimeValue": "{days}d",
  "dashboard.stats.oldestInProgress": "Oldest in progress",
  "dashboard.stats.oldestWipValue": "#{localId} {title} — {ageDays}d ({projectName})",
  "dashboard.stats.pointsOnly": "{points} pts",
  "dashboard.stats.pointsTodos": "{points} pts · {todos} todos",
  "dashboard.stats.storiesPoints": "Stories: {stories}% · Points: {points}%",
  "dashboard.stats.teamCompletion": "TEAM COMPLETION",
  "dashboard.stats.testing": "Testing",
  "dashboard.stats.throughputLast4Weeks": "Throughput (last 4 weeks)",
  "dashboard.stats.totalAssigned": "Total assigned",
  "dashboard.stats.totalPrefix": "Total:",
  "dashboard.stats.wip": "WIP",
  "dashboard.stats.yourCompletion": "YOUR COMPLETION",
  "dashboard.stats.yourFlow": "YOUR FLOW",
  "dashboard.stats.yourWorkload": "YOUR WORKLOAD",
  "dashboard.tabs.dashboard": "Dashboard",
  "dashboard.tabs.projects": "Projects",
  "dashboard.throughput.barTitle": "{weekStart}: {stories} stories, {points} pts",
  "dashboard.title": "Dashboard",
  "dashboard.todo.estimationPointsAria": "Estimation points",
  "errors.BAD_REQUEST": "Bad request",
  "errors.CONFLICT": "Conflict",
  "errors.CONFLICT.already_member": "This user is already a member of the project.",
  "errors.CONFLICT.attachment_duplicate_content": "This file is already attached as {filename}.",
  "errors.CONFLICT.attachment_duplicate_name": "An attachment named {filename} already exists in this project.",
  "errors.CONFLICT.cannot_demote_last_maintainer": "The last maintainer cannot be demoted.",
  "errors.CONFLICT.cannot_demote_self": "You cannot demote yourself.",
  "errors.CONFLICT.custom_field_key_exists": "A custom field with this key already exists.",
  "errors.CONFLICT.email_in_use": "That email address is already in use.",
  "errors.CONFLICT.owns_projects": "This account owns projects. Transfer ownership or delete them first.",
  "errors.CONFLICT.priority_tier_in_use": "This priority tier is assigned to one or more todos.",
  "errors.CONFLICT.sole_maintainer": "This account is the only maintainer of a project. Add another maintainer or delete the project first.",
  "errors.CONFLICT.notes_ink_version_conflict": "The handwriting format changed. Reload the note before editing handwriting.",
  "errors.FORBIDDEN": "Forbidden",
  "errors.INTERNAL": "Something went wrong.",
  "errors.INTERNAL.import_internal_redacted": "Import failed due to an internal error.",
  "errors.METHOD_NOT_ALLOWED": "Method not allowed",
  "errors.NOT_FOUND": "Not found",
  "errors.PAYLOAD_TOO_LARGE": "Upload is too large.",
  "errors.PAYLOAD_TOO_LARGE.archive_too_large": "The backup archive is too large.",
  "errors.PAYLOAD_TOO_LARGE.attachment_too_large": "The attachment is too large.",
  "errors.PAYLOAD_TOO_LARGE.image_too_large": "The image is too large.",
  "errors.RATE_LIMITED": "Too many attempts. Try again later.",
  "errors.SERVICE_UNAVAILABLE": "Service unavailable.",
  "errors.UNAUTHORIZED": "Unauthorized",
  "errors.VALIDATION_ERROR": "Please check the request and try again.",
  "errors.VALIDATION_ERROR.active_sprint_only_end_at": "Only the end date can be changed for an active sprint.",
  "errors.VALIDATION_ERROR.assignee_not_found": "Assignee not found.",
  "errors.VALIDATION_ERROR.assignee_not_project_member": "Assignee is not a project member.",
  "errors.VALIDATION_ERROR.assignment_not_allowed_anonymous": "Assignment is not available on anonymous boards.",
  "errors.VALIDATION_ERROR.attachment_type_deferred": "This attachment type is not currently available.",
  "errors.VALIDATION_ERROR.body_too_large": "Notes can be at most 20,000 characters.",
  "errors.VALIDATION_ERROR.calendar_source_limit_reached": "A project can have at most 8 calendar sources.",
  "errors.VALIDATION_ERROR.cannot_delete_done_workflow_column": "The done workflow column cannot be deleted.",
  "errors.VALIDATION_ERROR.cannot_delete_last_owner": "The last owner cannot be deleted.",
  "errors.VALIDATION_ERROR.cannot_delete_self": "You cannot delete your own account.",
  "errors.VALIDATION_ERROR.cannot_demote_last_owner": "The last owner cannot be demoted.",
  "errors.VALIDATION_ERROR.cannot_link_todo_to_itself": "A todo cannot be linked to itself.",
  "errors.VALIDATION_ERROR.cannot_remove_last_maintainer": "The last maintainer cannot be removed.",
  "errors.VALIDATION_ERROR.closed_sprint_dates_locked": "Dates cannot be changed for a closed sprint.",
  "errors.VALIDATION_ERROR.color_required": "Please choose a color.",
  "errors.VALIDATION_ERROR.custom_field_limit_reached": "A project can have at most 25 custom fields.",
  "errors.VALIDATION_ERROR.custom_field_number_out_of_range": "Enter a finite number with an absolute value strictly less than {max}.",
  "errors.VALIDATION_ERROR.custom_field_unknown": "This field no longer exists on the project.",
  "errors.VALIDATION_ERROR.custom_field_value_empty": "This field cannot be empty. Clear it instead.",
  "errors.VALIDATION_ERROR.custom_field_value_not_number": "Enter a finite number.",
  "errors.VALIDATION_ERROR.custom_field_value_not_text": "Enter text for this field.",
  "errors.VALIDATION_ERROR.custom_field_value_not_url": "Enter a full link starting with http:// or https://.",
  "errors.VALIDATION_ERROR.custom_field_value_too_long": "This field can have at most 2,000 characters.",
  "errors.VALIDATION_ERROR.default_sprint_weeks_required": "Please choose a default sprint length.",
  "errors.VALIDATION_ERROR.duplicate_workflow_column_key": "Workflow column keys must be unique.",
  "errors.VALIDATION_ERROR.edge_id_required": "Wall edge ID is required.",
  "errors.VALIDATION_ERROR.endpoint_required": "Endpoint is required.",
  "errors.VALIDATION_ERROR.empty_attachment": "Empty attachments are not supported.",
  "errors.VALIDATION_ERROR.file_must_be_image": "Please choose an image file.",
  "errors.VALIDATION_ERROR.image_too_large": "The image is too large.",
  "errors.VALIDATION_ERROR.image_wallpaper_requires_upload": "Image wallpaper must be uploaded first.",
  "errors.VALIDATION_ERROR.import_duplicate_slug": "The import file has a duplicate project slug \"{slug}\".",
  "errors.VALIDATION_ERROR.import_file_invalid": "Import rejected: {rule}.",
  "errors.VALIDATION_ERROR.import_full_scope_anonymous_forbidden": "Full-scope imports are not allowed in anonymous mode.",
  "errors.VALIDATION_ERROR.import_invalid_link": "Project \"{project}\" has an invalid todo link ({rule}).",
  "errors.VALIDATION_ERROR.import_project_missing_name": "A project in the import is missing a name.",
  "errors.VALIDATION_ERROR.import_project_missing_slug": "Project \"{project}\" is missing a slug required for merge.",
  "errors.VALIDATION_ERROR.import_record_invalid": "Import rejected for project \"{project}\": {rule}.",
  "errors.importRules.archive_required": "archive format required",
  "errors.importRules.archived_at_future": "archived-at timestamp is implausibly far in the future",
  "errors.importRules.archived_at_negative": "archived-at timestamp must not be negative",
  "errors.importRules.archived_at_version_mismatch": "archive version mismatch",
  "errors.importRules.due_at_out_of_range": "due date out of range",
  "errors.importRules.duplicate_priority_key": "duplicate priority key",
  "errors.importRules.duplicate_sprint_number": "duplicate sprint number",
  "errors.importRules.duplicate_todo_local_id": "duplicate todo local ID",
  "errors.importRules.duplicate_workflow_column_key": "duplicate workflow column key",
  "errors.importRules.empty_tag_name": "tag name cannot be empty",
  "errors.importRules.invalid_link_type": "unsupported link type",
  "errors.importRules.invalid_sprint_state": "invalid sprint state",
  "errors.importRules.invalid_workflow_column_color": "invalid workflow column color",
  "errors.importRules.invalid_workflow_key": "invalid workflow column key",
  "errors.importRules.max_projects": "projects",
  "errors.importRules.max_todos": "stories",
  "errors.importRules.missing_export_data": "missing export data",
  "errors.importRules.self_link": "a todo cannot link to itself",
  "errors.importRules.sprint_end_before_start": "sprint end must be after start",
  "errors.importRules.unknown_from_local_id": "source todo does not exist",
  "errors.importRules.unknown_to_local_id": "target todo does not exist",
  "errors.importRules.unsupported_archive_version": "unsupported archive version",
  "errors.importRules.unsupported_export_version": "unsupported export version",
  "errors.importRules.workflow_column_empty_key": "workflow column key cannot be empty",
  "errors.importRules.workflow_column_name_required": "workflow column name required",
  "errors.importRules.workflow_orphan_columns": "workflow has orphaned columns",
  "errors.VALIDATION_ERROR.import_todo_invalid_estimation": "Todo \"{todo}\" in project \"{project}\" has an invalid estimation.",
  "errors.VALIDATION_ERROR.import_todo_missing_local_id": "A todo in project \"{project}\" is missing a local ID.",
  "errors.VALIDATION_ERROR.import_todo_missing_title": "Todo local ID {localId} in project \"{project}\" is missing a title.",
  "errors.VALIDATION_ERROR.import_todo_unknown_column": "Todo \"{todo}\" in project \"{project}\" references unknown workflow column \"{column}\".",
  "errors.VALIDATION_ERROR.import_todo_unknown_priority": "Todo \"{todo}\" in project \"{project}\" references unknown priority \"{priority}\".",
  "errors.VALIDATION_ERROR.import_todo_unknown_sprint": "Todo \"{todo}\" in project \"{project}\" references unknown sprint {sprint}.",
  "errors.VALIDATION_ERROR.import_work_limit_exceeded": "This import exceeds the allowed {rule} limit of {max}.",
  "errors.VALIDATION_ERROR.import_workflow_done_column_required": "Project \"{project}\" workflow must have exactly one done column.",
  "errors.VALIDATION_ERROR.import_workflow_min_columns": "Project \"{project}\" workflow must have at least 2 columns.",
  "errors.VALIDATION_ERROR.invalid_agenda_color": "Colors must be in #RRGGBB format.",
  "errors.VALIDATION_ERROR.invalid_agenda_timezone": "Choose a valid time zone.",
  "errors.VALIDATION_ERROR.invalid_agenda_title": "The agenda title is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_calendar_source_name": "A calendar name is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_calendar_source_type": "Choose a valid calendar type.",
  "errors.VALIDATION_ERROR.invalid_calendar_url": "Enter an https:// calendar link without a username or password.",
  "errors.VALIDATION_ERROR.invalid_created_by_user_id": "Please select a valid story creator.",
  "errors.VALIDATION_ERROR.invalid_custom_field_key": "A custom field key can only contain lowercase letters, numbers and underscores, up to 32 characters.",
  "errors.VALIDATION_ERROR.invalid_custom_field_name": "A custom field name is required and can be at most 100 characters.",
  "errors.VALIDATION_ERROR.invalid_custom_field_type": "A custom field type must be text, URL or number.",
  "errors.VALIDATION_ERROR.invalid_custom_fields": "Custom field values must be text or numbers.",
  "errors.VALIDATION_ERROR.invalid_due_at": "The due date must be between 1970 and 2099.",
  "errors.VALIDATION_ERROR.invalid_due_reminder_lead_hours": "The reminder lead time must be a whole number of hours between 0 and 2160.",
  "errors.VALIDATION_ERROR.invalid_priority_key": "Please choose a valid priority tier.",
  "errors.VALIDATION_ERROR.invalid_priority_tier_name": "Please enter a valid priority tier name.",
  "errors.VALIDATION_ERROR.invalid_priority_tier_color": "Colors must be in #RRGGBB format.",
  "errors.VALIDATION_ERROR.missing_name": "Please enter a name.",
  "errors.VALIDATION_ERROR.priority_tier_limit_reached": "A project can have at most 12 priority tiers.",
  "errors.VALIDATION_ERROR.priority_tier_minimum_required": "A project must keep at least one priority tier.",
  "errors.VALIDATION_ERROR.invalid_color": "Colors must be in #RRGGBB format.",
  "errors.VALIDATION_ERROR.invalid_column_key": "Please choose a valid workflow column.",
  "errors.VALIDATION_ERROR.invalid_default_sprint_weeks": "Default sprint length must be 1 or 2 weeks.",
  "errors.VALIDATION_ERROR.invalid_email": "Please enter a valid email address.",
  "errors.VALIDATION_ERROR.invalid_estimation_points": "Estimation points must be 1, 2, 3, 5, 8, 13, 20 or 40.",
  "errors.VALIDATION_ERROR.invalid_image": "Please choose a valid image.",
  "errors.VALIDATION_ERROR.invalid_attachment": "The attachment is invalid.",
  "errors.VALIDATION_ERROR.invalid_import_mode": "Please choose a valid import mode.",
  "errors.VALIDATION_ERROR.invalid_json": "Please provide valid JSON.",
  "errors.VALIDATION_ERROR.invalid_link": "Please choose a valid todo link.",
  "errors.VALIDATION_ERROR.invalid_link_type": "Please choose a valid link type.",
  "errors.VALIDATION_ERROR.invalid_name": "Please enter a valid name.",
  "errors.VALIDATION_ERROR.invalid_project_id": "Please choose a valid project.",
  "errors.VALIDATION_ERROR.invalid_project_name": "A project name is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_request_body": "Please provide a valid request body.",
  "errors.VALIDATION_ERROR.invalid_role": "Please choose a valid role.",
  "errors.VALIDATION_ERROR.invalid_slug": "A slug can only contain lowercase letters, numbers and single hyphens, up to 32 characters.",
  "errors.VALIDATION_ERROR.invalid_sprint_id": "Please choose a valid sprint.",
  "errors.VALIDATION_ERROR.invalid_sprint_name": "A sprint name is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_system_role": "Please choose a valid system role.",
  "errors.VALIDATION_ERROR.invalid_tag": "Tags: max 32 chars; letters/numbers, spaces, hyphens.",
  "errors.VALIDATION_ERROR.invalid_tag_color": "Please choose a valid tag color.",
  "errors.VALIDATION_ERROR.invalid_tag_id": "Please choose a valid tag.",
  "errors.VALIDATION_ERROR.invalid_tag_name": "Tags: max 32 chars; letters/numbers, spaces, hyphens.",
  "errors.VALIDATION_ERROR.invalid_target_local_id": "Please choose a valid target todo.",
  "errors.VALIDATION_ERROR.invalid_title": "A title is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_todo_id": "Please choose a valid todo.",
  "errors.VALIDATION_ERROR.invalid_todo_local_id": "Please choose a valid todo.",
  "errors.VALIDATION_ERROR.invalid_token_id": "Please choose a valid token.",
  "errors.VALIDATION_ERROR.invalid_trello_json": "Please provide valid Trello JSON.",
  "errors.VALIDATION_ERROR.invalid_user_id": "Please choose a valid user.",
  "errors.VALIDATION_ERROR.invalid_webhook_id": "Please choose a valid webhook.",
  "errors.VALIDATION_ERROR.invalid_workflow_column_color": "Colors must be in #RRGGBB format.",
  "errors.VALIDATION_ERROR.invalid_workflow_column_name": "A column name is required and can be at most 200 characters.",
  "errors.VALIDATION_ERROR.invalid_workflow_key": "Please choose a valid workflow column.",
  "errors.VALIDATION_ERROR.missing_assignee_user_id": "Please choose an assignee.",
  "errors.VALIDATION_ERROR.missing_body": "Please provide a request body.",
  "errors.VALIDATION_ERROR.missing_data": "Please provide import data.",
  "errors.VALIDATION_ERROR.missing_to_column_key": "Please choose a destination column.",
  "errors.VALIDATION_ERROR.name_based_tag_route_not_allowed": "Please use the tag ID route for this project.",
  "errors.VALIDATION_ERROR.name_required": "Please enter a name.",
  "errors.VALIDATION_ERROR.notes_ink_layout_mismatch": "The handwriting does not match the current notes. Reload before drawing.",
  "errors.VALIDATION_ERROR.note_id_required": "Wall note ID is required.",
  "errors.VALIDATION_ERROR.password_required": "Please enter your password.",
  "errors.VALIDATION_ERROR.processed_image_too_large": "The processed image is too large.",
  "errors.VALIDATION_ERROR.project_missing_name": "The imported project is missing a name.",
  "errors.VALIDATION_ERROR.project_missing_slug": "The imported project is missing a slug.",
  "errors.VALIDATION_ERROR.project_name_no_slug": "The project name must include at least one letter (A-Z) or number.",
  "errors.VALIDATION_ERROR.project_slug_required": "Open the anonymous board you want to back up and try again.",
  "errors.VALIDATION_ERROR.project_workflow_done_column_required": "Workflow must have exactly one done column.",
  "errors.VALIDATION_ERROR.project_workflow_min_columns": "Workflow must have at least 2 columns.",
  "errors.VALIDATION_ERROR.publication_slug_reserved": "This project's address is reserved and can't be published. Choose a different project name.",
  "errors.VALIDATION_ERROR.push_subscription_keys_required": "Push subscription keys are required.",
  "errors.VALIDATION_ERROR.replace_all_anonymous_forbidden": "Replace All is not allowed in anonymous mode.",
  "errors.VALIDATION_ERROR.replace_confirmation_required": "Type REPLACE to confirm replace mode.",
  "errors.VALIDATION_ERROR.self_edges_not_allowed": "A wall item cannot link to itself.",
  "errors.VALIDATION_ERROR.setup_token_and_code_required": "Setup token and code are required.",
  "errors.VALIDATION_ERROR.sprint_activate_requires_planned": "Only planned sprints can be activated.",
  "errors.VALIDATION_ERROR.sprints_disabled": "Sprints are disabled for this project.",
  "errors.VALIDATION_ERROR.sprint_end_before_start": "Sprint end date must be on or after the start date.",
  "errors.VALIDATION_ERROR.sprint_end_in_past": "Sprint end date must be in the future.",
  "errors.VALIDATION_ERROR.sprint_name_exists": "A sprint with this name already exists.",
  "errors.VALIDATION_ERROR.sprint_not_found": "Sprint not found.",
  "errors.VALIDATION_ERROR.sprint_not_in_project": "Sprint does not belong to this project.",
  "errors.VALIDATION_ERROR.target_board_not_anonymous": "The target board is not an anonymous board.",
  "errors.VALIDATION_ERROR.target_local_id_required": "Please choose a target todo.",
  "errors.VALIDATION_ERROR.temp_token_and_code_required": "Temporary token and code are required.",
  "errors.VALIDATION_ERROR.todo_missing_local_id": "The imported todo is missing a local ID.",
  "errors.VALIDATION_ERROR.todo_missing_title": "The imported todo is missing a title.",
  "errors.VALIDATION_ERROR.too_many_tag_filters": "You can filter by at most {max} tags at once.",
  "errors.VALIDATION_ERROR.too_many_tags": "A todo can have at most 20 tags.",
  "errors.VALIDATION_ERROR.trello_import_validation_failed": "Trello import validation failed.",
  "errors.VALIDATION_ERROR.unsupported_export_version": "This export version is not supported.",
  "errors.VALIDATION_ERROR.unsupported_attachment_type": "This attachment type is not supported.",
  "errors.VALIDATION_ERROR.use_null_to_clear_avatar": "Use null to clear the avatar.",
  "errors.VALIDATION_ERROR.wall_edge_endpoints_required": "Wall edge endpoints are required.",
  "errors.VALIDATION_ERROR.wall_edge_invalid_story_endpoint": "Invalid Wall story endpoint.",
  "errors.VALIDATION_ERROR.wall_edge_limit_reached": "A wall can have at most 2,000 connections.",
  "errors.VALIDATION_ERROR.wall_note_limit_reached": "A wall can have at most 500 notes.",
  "errors.VALIDATION_ERROR.wall_note_too_long": "Wall notes can be at most 4,000 characters.",
  "errors.VALIDATION_ERROR.workflow_column_limit_reached": "A workflow can have at most 12 columns.",
  "errors.VALIDATION_ERROR.workflow_column_name_required": "Please enter a workflow column name.",
  "errors.generic": "Something went wrong.",
  "errors.httpStatus": "HTTP {status}",
  "nav.temporaryBoards.long": "Temporary Boards",
  "nav.temporaryBoards.short": "Temporary",
  "projects.actions.create": "Create",
  "projects.actions.createTemporaryBoard": "Create Temporary Board",
  "projects.actions.delete": "Delete",
  "projects.actions.rename": "Rename",
  "projects.actions.renameProject": "Rename project",
  "projects.actions.settings": "Settings",
  "projects.create.failed": "Failed to create project",
  "projects.delete.confirmMessage": "Delete this project and all its todos?",
  "projects.delete.failed": "Failed to delete project",
  "projects.empty.projects": "No projects yet.",
  "projects.empty.temporary": "No temporary boards yet.",
  "projects.fields.namePlaceholder": "New project name",
  "projects.rename.confirmAction": "Rename",
  "projects.rename.failed": "Failed to rename project",
  "projects.rename.label": "Project Name",
  "projects.rename.placeholder": "Project name",
  "projects.rename.success": "Project renamed",
  "projects.rename.title": "Rename Project",
  "projects.tabs.dashboard": "Dashboard",
  "projects.tabs.projects": "Projects",
  "projects.title": "Projects",
  "projects.validation.nameRequired": "Project name is required.",
  "projects.view.grid": "Grid view",
  "projects.view.list": "List view",
  "projects.workflow.addLaneAction": "Add",
  "projects.workflow.addLaneAriaLabel": "Add lane",
  "projects.workflow.addLanePlaceholder": "Add lane...",
  "projects.workflow.cancelAction": "Cancel",
  "projects.workflow.confirmAction": "Confirm",
  "projects.workflow.creating": "Creating...",
  "projects.workflow.doneLabel": "Done",
  "projects.workflow.helper": "Configure lanes before creating the project.",
  "projects.workflow.laneColor": "Lane color for {name}",
  "projects.workflow.reorderLane": "Reorder lane",
  "projects.workflow.setDoneLane": "Set {name} as done lane",
  "projects.workflow.title": "Customize Workflow",
  "projects.workflow.validation.duplicateKey": "Duplicate lane keys. Rename lanes to fix.",
  "projects.workflow.validation.emptyName": "Lane names cannot be empty.",
  "projects.workflow.validation.exactlyOneDone": "Exactly one lane must be marked as Done.",
  "projects.workflow.validation.invalidColor": "Lane colors must be valid hex colors.",
  "projects.workflow.validation.invalidKey": "Lane keys must be snake_case (letters, numbers, underscore).",
  "projects.workflow.validation.minLanes": "Workflow must have at least 2 lanes.",
  "realtime.assigned": "Assigned: {title}",
  "realtime.todoFallback": "Todo",
  "shell.bulkEdit.addTags": "Add tags",
  "shell.bulkEdit.assignSprint": "Assign sprint",
  "shell.bulkEdit.assignTo": "Assign to",
  "shell.bulkEdit.assignUser": "Assign user",
  "shell.bulkEdit.changeStatus": "Change status",
  "shell.bulkEdit.estimationPoints": "Estimation points",
  "shell.bulkEdit.noEstimate": "No estimate",
  "shell.bulkEdit.setEstimationPoints": "Set estimation points",
  "shell.bulkEdit.sprint": "Sprint",
  "shell.bulkEdit.status": "Status",
  "shell.bulkEdit.tagsPlaceholder": "Type tag and press Enter",
  "shell.contextMenu.newTodo": "New Todo",
  "settings.backup.delete.action": "Delete project",
  "settings.backup.delete.dangerZone": "Danger zone",
  "settings.backup.delete.description": "Permanently delete this project and all its todos.",
  "settings.backup.delete.title": "Delete project",
  "settings.language.description": "Choose the language used for Scrumboy on this browser.",
  "settings.language.selectLabel": "Language",
  "settings.language.title": "Language",
  "settings.tabs.backup": "Backup / Delete",
  "todo.assignee.current": "Current: {name}",
  "todo.assignee.me": "Me",
  "todo.assignee.unassigned": "Unassigned",
  "todo.confirm.deleteAction": "Delete",
  "todo.confirm.deleteMessage": "Delete this todo?",
  "todo.confirm.deleteTitle": "Delete",
  "todo.confirm.discardAction": "Discard",
  "todo.confirm.discardMessage": "You have unsaved changes. Discard them?",
  "todo.confirm.discardTitle": "Unsaved changes",
  "todo.created": "Todo created",
  "todo.deleteFailed": "Failed to delete todo",
  "todo.dialog.title.edit": "Edit Todo",
  "todo.dialog.title.new": "New Todo",
  "todo.dialog.title.view": "View Todo",
  "todo.estimation.none": "No estimate",
  "todo.fields.assignedTo": "Assigned to",
  "todo.fields.estimationPoints": "Estimation Points",
  "todo.fields.linkedStories": "Linked Stories",
  "todo.fields.notes": "Notes",
  "todo.fields.sprint": "Sprint",
  "todo.fields.status": "Status",
  "todo.fields.tags": "Tags",
  "todo.fields.title": "Title",
  "todo.links.addPrompt": "Type #id or title, then tap Add",
  "todo.links.cannotShare": "Cannot share: no story in context",
  "todo.links.copySuccess": "Link copied",
  "todo.links.linkFailed": "Failed to link story",
  "todo.links.remove": "Remove link",
  "todo.links.removeFailed": "Failed to remove link",
  "todo.links.searchFailed": "Failed to search stories",
  "todo.links.searchPlaceholder": "Search by #id or title...",
  "todo.links.shareAriaLabel": "Share story link",
  "todo.links.shareFailed": "Share failed",
  "todo.links.shareSuccess": "Link shared",
  "todo.links.shareUnsupported": "Share not supported",
  "todo.links.storyFallbackTitle": "Story #{id}",
  "todo.loadLinkedFailed": "Failed to load linked stories",
  "todo.notes.markdown": "markdown",
  "todo.notes.modeLabel": "Notes editor mode",
  "todo.notes.preview": "preview",
  "todo.notes.previewUnavailable": "Markdown preview is unavailable",
  "todo.saveFailed": "Failed to save todo",
  "todo.sprint.state.ACTIVE": "Active",
  "todo.sprint.state.CLOSED": "Closed",
  "todo.sprint.state.PLANNED": "Planned",
  "todo.status.backlog": "Backlog",
  "todo.status.done": "Done",
  "todo.status.inProgress": "In Progress",
  "todo.status.notStarted": "Not Started",
  "todo.status.testing": "Testing",
  "todo.tags.placeholder": "Type tag and press Enter or Tab",
  "todo.updated": "Todo updated",
  "tooltips.boardSearch": "Search titles and notes. Combine with tag, sprint, and other filters to narrow the board.",
  "tooltips.doneLane": "Exactly one lane counts as done. Stories there get a completion timestamp used for dashboard stats and burndown, even if the lane is named Shipped instead of Done.",
  "tooltips.estimationPoints": "Relative effort, not hours. Uses a modified Fibonacci scale (1\u201340). Compare to similar work on this board.",
  "tooltips.linkedStories": "Link related stories (dependencies, parent/child, duplicates). Search by local ID (#12) or title. Links are informational \u2014 they do not move cards automatically.",
  "tooltips.memberRole": "Viewer: read-only. Contributor: edit notes when assigned. Maintainer: create, move, assign, sprints, and settings.",
  "tooltips.sprintDefaultWeeks": "When you create a sprint, the end date defaults to this many weeks after the start date.",
  "tooltips.sprintEnd": "Planned end of this sprint. Burndown and dashboard completion stats use the sprint date range.",
  "tooltips.sprintFilterActive": "Currently active iteration \u2014 only one sprint can be active at a time.",
  "tooltips.sprintFilterScheduled": "Stories assigned to any sprint.",
  "tooltips.sprintFilterUnscheduled": "Stories not in a sprint yet (often your backlog).",
  "tooltips.sprintName": "A label for this iteration, e.g. Sprint 12 or 2026 Q1 Sprint 1.",
  "tooltips.sprintStart": "Planned start of this sprint. Burndown and dashboard completion stats use the sprint date range.",
  "tooltips.sprintTodo": "Which time-boxed iteration this story belongs to. Leave empty if not scheduled yet.",
  "tooltips.status": "Which workflow lane this story is in. Done is whichever lane is marked as done in Settings \u2192 Workflow; that lane drives dashboard completion stats.",
  "tooltips.tags": "Free-form labels for filtering and grouping. On shared boards, tag colors are the same for everyone; your personal tag colors apply across your projects.",
  "tooltips.voiceCommand": "Story and todo mean the same thing. Use a local ID (12, #12) or a title phrase. One clear command per line \u2014 no pronouns like it or that.",
  "tooltips.workflowAddLane": "Adds a new column before the done lane. Lane names can be renamed later; internal keys stay fixed.",
  "errors.importRules.invalid_priority_key": "invalid priority key",
  "errors.importRules.invalid_priority_tier_color": "invalid priority tier color",
  "errors.importRules.invalid_priority_tier_name": "invalid priority tier name",
  "errors.importRules.priority_tier_limit_reached": "too many priority tiers",
  "validation.codePointLimit": "Use at most {max} characters.",
  "settings.serviceAccounts.title": "Service accounts",
  "settings.serviceAccounts.description": "Non-interactive identities for integrations. A service account can't sign in, holds no system role, and reaches only the projects it is added to as a member.",
  "settings.serviceAccounts.autoJoin.column": "Auto-join",
  "settings.serviceAccounts.autoJoin.statusEnabled": "Enabled",
  "settings.serviceAccounts.autoJoin.statusEnabledWithRole": "Enabled: {role}",
  "settings.serviceAccounts.autoJoin.manage": "Auto-join settings",
  "settings.serviceAccounts.autoJoin.dialogTitle": "Project access for {name}",
  "settings.serviceAccounts.autoJoin.futureTitle": "Future-project policy",
  "settings.serviceAccounts.autoJoin.currentPolicy": "Current policy: {status}",
  "settings.serviceAccounts.autoJoin.backfillTitle": "One-time existing-project grant",
  "settings.serviceAccounts.autoJoin.backfillDescription": "Adds missing memberships once without enabling or changing the future-project policy. Existing roles are preserved.",
  "settings.serviceAccounts.autoJoin.backfillRoleLabel": "Role for this one-time grant",
  "settings.serviceAccounts.autoJoin.roleLabel": "Role for future projects",
  "settings.serviceAccounts.autoJoin.save": "Save policy",
  "settings.serviceAccounts.autoJoin.disable": "Disable",
  "settings.serviceAccounts.autoJoin.off": "Off",
  "settings.serviceAccounts.autoJoin.backfill": "Add to existing projects",
  "settings.serviceAccounts.autoJoin.help": "Auto-join is off by default. The selected role applies to future durable projects. Maintainer grants project administration, including deletion where permitted. Disabling auto-join does not remove existing memberships.",
  "settings.serviceAccounts.autoJoin.toast.backfilled": "Added {count} existing membership(s).",
  "settings.serviceAccounts.autoJoin.toast.disabled": "Auto-join disabled. Existing memberships were preserved.",
  "settings.serviceAccounts.autoJoin.toast.updated": "Auto-join policy updated.",
  "settings.serviceAccounts.autoJoin.toast.failed": "Failed to update auto-join.",
  "settings.serviceAccounts.autoJoin.backfillConfirmMessage": "Add {name} to every existing durable project where it is not already a member, using the selected {role} role? Existing roles will be preserved.",
  "settings.serviceAccounts.autoJoin.backfillConfirmTitle": "Add to existing projects",
  "settings.serviceAccounts.autoJoin.backfillConfirmAction": "Add memberships",
  "settings.serviceAccounts.empty": "No service accounts yet.",
  "settings.serviceAccounts.loadFailed": "Could not load service accounts.",
  "settings.serviceAccounts.table.name": "Name",
  "settings.serviceAccounts.table.created": "Created",
  "settings.serviceAccounts.actions.tokens": "Tokens",
  "settings.serviceAccounts.actions.delete": "Delete",
  "settings.serviceAccounts.create.nameLabel": "Name",
  "settings.serviceAccounts.create.namePlaceholder": "e.g. plans-bot",
  "settings.serviceAccounts.create.submit": "Create service account",
  "settings.serviceAccounts.toast.created": "Service account created.",
  "settings.serviceAccounts.toast.createFailed": "Failed to create service account.",
  "settings.serviceAccounts.toast.deleted": "Service account deleted.",
  "settings.serviceAccounts.toast.deleteFailed": "Failed to delete service account.",
  "settings.serviceAccounts.delete.confirmTitle": "Delete service account",
  "settings.serviceAccounts.delete.confirmMessage": "This deletes {name}, revokes all of its tokens and removes its project memberships. This can't be undone.",
  "settings.serviceAccounts.delete.confirmAction": "Delete",
  "settings.serviceAccounts.tokens.title": "Tokens for {name}",
  "settings.serviceAccounts.tokens.empty": "No tokens yet.",
  "settings.serviceAccounts.tokens.loadFailed": "Could not load tokens.",
  "settings.serviceAccounts.tokens.namePlaceholder": "e.g. production",
  "settings.serviceAccounts.tokens.ownerOnlyMint": "Only the system owner can create service tokens.",
  "settings.serviceAccounts.tokenCreated.title": "Service token created",
  "settings.serviceAccounts.tokenCreated.warning": "Copy this token now — it won't be shown again.",
  "settings.serviceAccounts.tokenCreated.copy": "Copy",
  "settings.serviceAccounts.tokenCreated.done": "Done",
  "settings.serviceAccounts.tokenCreated.copied": "Token copied.",
  "settings.serviceAccounts.tokenCreated.copyManual": "Select the token and copy manually (Ctrl+C)",
};

type LocaleLoader = (locale: LocaleId) => Promise<MessageCatalog>;

export interface InitI18nOptions {
  locale?: string | null;
  storage?: Storage | null;
  languages?: readonly string[];
  documentElement?: HTMLElement | null;
  loadLocale?: LocaleLoader;
  persist?: boolean;
}

export interface DetectLocaleOptions {
  storage?: Storage | null;
  languages?: readonly string[];
}

export interface ApiErrorMessageOptions {
  fallbackKey?: string;
}

type ApiErrorBody = {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown> | null;
  };
};

const HYDRATION_BINDINGS = [
  ["data-i18n-text", "textContent"],
  ["data-i18n-aria-label", "aria-label"],
  ["data-i18n-placeholder", "placeholder"],
  ["data-i18n-title", "title"],
] as const;

let activeLocale: LocaleId = "en";
let activeCatalog: MessageCatalog = BOOTSTRAP_EN_CATALOG;
let englishCatalog: MessageCatalog = BOOTSTRAP_EN_CATALOG;
let loader: LocaleLoader = defaultLoadLocale;
const catalogCache = new Map<LocaleId, MessageCatalog>();
const warnedMissingKeys = new Set<string>();

function getNodeEnv(): string {
  return String(((globalThis as unknown as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV) || "");
}

function getDefaultStorage(): Storage | null {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function getDefaultLanguages(): readonly string[] {
  const nav = globalThis.navigator;
  if (Array.isArray(nav?.languages) && nav.languages.length > 0) {
    return nav.languages;
  }
  return nav?.language ? [nav.language] : [];
}

function getDefaultDocumentElement(): HTMLElement | null {
  return globalThis.document?.documentElement || null;
}

function getStoredLocale(storage: Storage | null): LocaleId | null {
  try {
    return normalizeLocale(storage?.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function normalizeLocale(value: string | null | undefined): LocaleId | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase().replace("_", "-");
  if (normalized === "pseudo") return "pseudo";
  if (normalized === "de" || normalized.startsWith("de-")) return "de";
  if (normalized === "it" || normalized.startsWith("it-")) return "it";
  if (normalized === "ms" || normalized === "ms-my" || normalized.startsWith("ms-")) return "ms";
  if (normalized === "pl" || normalized.startsWith("pl-")) return "pl";
  if (normalized === "uk" || normalized === "uk-ua" || normalized.startsWith("uk-")) return "uk";
  if (normalized === "fr" || normalized.startsWith("fr-")) return "fr";
  if (normalized === "bn" || normalized === "bn-bd" || normalized === "bn-in" || normalized.startsWith("bn-")) return "bn";
  if (normalized === "pt" || normalized.startsWith("pt-")) return "pt";
  if (normalized === "es" || normalized.startsWith("es-")) return "es";
  if (normalized === "ar" || normalized.startsWith("ar-")) return "ar";
  if (normalized === "ru" || normalized.startsWith("ru-")) return "ru";
  if (normalized === "ja" || normalized.startsWith("ja-")) return "ja";
  if (normalized === "sw" || normalized === "sw-tz" || normalized.startsWith("sw-")) return "sw";
  if (normalized === "tr" || normalized.startsWith("tr-")) return "tr";
  if (normalized === "ko" || normalized.startsWith("ko-")) return "ko";
  if (
    normalized === "zh"
    || normalized === "zh-cn"
    || normalized === "zh-hans"
    || normalized === "zh-sg"
    || normalized.startsWith("zh-cn-")
    || normalized.startsWith("zh-hans-")
  ) {
    return "zh";
  }
  if (normalized === "id" || normalized.startsWith("id-")) return "id";
  if (normalized === "vi" || normalized.startsWith("vi-")) return "vi";
  if (normalized === "th" || normalized.startsWith("th-")) return "th";
  if (normalized === "ur" || normalized.startsWith("ur-")) return "ur";
  if (normalized === "fa" || normalized === "fa-ir" || normalized === "fa-af" || normalized.startsWith("fa-")) return "fa";
  if (normalized === "hi" || normalized.startsWith("hi-")) return "hi";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  return null;
}

export function isRtlLocale(locale: LocaleId): boolean {
  return locale === "ar" || locale === "ur" || locale === "fa";
}

export function documentDirection(locale: LocaleId): "ltr" | "rtl" {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}

export function isPublicLocale(locale: string): locale is PublicLocaleId {
  return (PUBLIC_LOCALES as readonly string[]).includes(locale);
}

export function publicLocaleOptions(): PublicLocaleOption[] {
  return PUBLIC_LOCALES.map((id) => ({
    id,
    label: LOCALE_LABELS[id],
    flagSrc: PUBLIC_LOCALE_FLAG_PATHS[id],
  }));
}

function normalizeBrowserLanguageTag(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, "-");
}

export function browserLanguageMatchesPublicLocale(
  landingLocale: PublicLocaleId,
  languages: readonly string[],
): boolean {
  const locale = landingLocale.toLowerCase();
  for (const language of languages) {
    const tag = normalizeBrowserLanguageTag(String(language));
    if (!tag) continue;
    if (tag === locale || tag.startsWith(`${locale}-`)) {
      return true;
    }
  }
  return false;
}

export function detectLocale(options: DetectLocaleOptions = {}): LocaleId {
  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  const stored = getStoredLocale(storage);
  if (stored) return stored;

  const languages = options.languages ?? getDefaultLanguages();
  for (const language of languages) {
    const locale = normalizeLocale(language);
    if (locale) return locale;
  }
  return "en";
}

function getAppVersion(): string {
  const meta = globalThis.document?.querySelector?.('meta[name="app-version"]');
  return meta?.getAttribute("content") || "";
}

async function defaultLoadLocale(locale: LocaleId): Promise<MessageCatalog> {
  if (typeof fetch !== "function") {
    throw new Error("Cannot load i18n catalog: fetch is unavailable");
  }
  const version = getAppVersion();
  const suffix = version ? `?v=${encodeURIComponent(version)}` : "";
  const res = await fetch(`/dist/i18n/locales/${locale}.json${suffix}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to load i18n catalog ${locale}: HTTP ${res.status}`);
  }
  return normalizeCatalog(await res.json(), locale);
}

function normalizeCatalog(raw: unknown, locale: LocaleId): MessageCatalog {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid i18n catalog ${locale}: expected object`);
  }
  const catalog: MessageCatalog = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "string") {
      throw new Error(`Invalid i18n catalog ${locale}: ${key} must be a string`);
    }
    catalog[key] = value;
  }
  return catalog;
}

async function ensureLocaleLoaded(locale: LocaleId): Promise<MessageCatalog> {
  const cached = catalogCache.get(locale);
  if (cached) return cached;
  const catalog = await loader(locale);
  catalogCache.set(locale, catalog);
  if (locale === "en") englishCatalog = catalog;
  return catalog;
}

function updateDocumentLang(locale: LocaleId, element = getDefaultDocumentElement()): void {
  if (!element) return;
  element.lang = locale === "pseudo" ? "en" : intlLocale(locale);
  element.setAttribute("data-locale", locale);
  const dir = documentDirection(locale);
  if (dir === "rtl") {
    element.setAttribute("dir", "rtl");
  } else {
    element.removeAttribute("dir");
  }
}

function persistLocale(locale: LocaleId, storage = getDefaultStorage()): void {
  try {
    storage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage is best effort; the active in-memory locale still changes.
  }
  persistLocaleCookie(locale);
}

function persistLocaleCookie(locale: LocaleId): void {
  if (isPublicLocale(locale)) {
    writeLocaleCookie(locale);
    return;
  }
  clearLocaleCookie();
}

function writeLocaleCookie(locale: PublicLocaleId): void {
  try {
    const doc = globalThis.document;
    if (!doc) return;
    const secure = globalThis.location?.protocol === "https:" ? "; Secure" : "";
    doc.cookie = `${LOCALE_STORAGE_KEY}=${encodeURIComponent(locale)}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
  } catch {
    // Cookie persistence is best effort and only supports server-side landing negotiation.
  }
}

function clearLocaleCookie(): void {
  try {
    const doc = globalThis.document;
    if (!doc) return;
    const secure = globalThis.location?.protocol === "https:" ? "; Secure" : "";
    doc.cookie = `${LOCALE_STORAGE_KEY}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secure}`;
  } catch {
    // Cookie persistence is best effort and only supports server-side landing negotiation.
  }
}

function dispatchLocaleChanged(locale: LocaleId): void {
  const eventTarget = globalThis.document;
  if (!eventTarget || typeof eventTarget.dispatchEvent !== "function") return;
  eventTarget.dispatchEvent(new CustomEvent(I18N_LOCALE_CHANGED, { detail: { locale } }));
}

export async function initI18n(options: InitI18nOptions = {}): Promise<LocaleId> {
  if (options.loadLocale) {
    loader = options.loadLocale;
    catalogCache.clear();
    activeLocale = "en";
    englishCatalog = BOOTSTRAP_EN_CATALOG;
    activeCatalog = BOOTSTRAP_EN_CATALOG;
  }

  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  const storedLocale = getStoredLocale(storage);
  const desiredLocale =
    normalizeLocale(options.locale) ||
    storedLocale ||
    detectLocale({ storage: null, languages: options.languages });

  const en = await ensureLocaleLoaded("en");
  let nextLocale = desiredLocale;
  let nextCatalog = en;

  if (desiredLocale !== "en") {
    try {
      nextCatalog = await ensureLocaleLoaded(desiredLocale);
    } catch (err) {
      console.warn(`Falling back to English because locale "${desiredLocale}" failed to load.`, err);
      nextLocale = "en";
      nextCatalog = en;
    }
  }

  activeLocale = nextLocale;
  activeCatalog = nextCatalog;
  updateDocumentLang(activeLocale, options.documentElement ?? getDefaultDocumentElement());

  if (options.persist === true && storage) {
    persistLocale(activeLocale, storage);
  } else if (storedLocale && activeLocale === storedLocale) {
    persistLocaleCookie(storedLocale);
  }

  return activeLocale;
}

export async function setLocale(locale: string): Promise<LocaleId> {
  const previousLocale = activeLocale;
  const previousCatalog = activeCatalog;
  const nextLocale = normalizeLocale(locale) || "en";
  const en = await ensureLocaleLoaded("en");
  let nextCatalog = en;
  let resolvedLocale = nextLocale;

  if (nextLocale !== "en") {
    try {
      nextCatalog = await ensureLocaleLoaded(nextLocale);
    } catch (err) {
      console.warn(`Falling back to English because locale "${nextLocale}" failed to load.`, err);
      resolvedLocale = "en";
    }
  }

  activeLocale = resolvedLocale;
  activeCatalog = nextCatalog;
  persistLocale(activeLocale);
  updateDocumentLang(activeLocale);
  if (previousLocale !== activeLocale || previousCatalog !== activeCatalog) {
    dispatchLocaleChanged(activeLocale);
  }
  return activeLocale;
}

export function getLocale(): LocaleId {
  return activeLocale;
}

function hasOwnMessage(catalog: MessageCatalog, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(catalog, key);
}

function strictMissingKeyMode(): "throw" | "warn" | "off" {
  const env = getNodeEnv();
  if (env === "test") return "throw";
  if (env === "development") return "warn";
  if (env === "production") return "off";
  const hostname = globalThis.location?.hostname || "";
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return "warn";
  }
  return "off";
}

function reportMissingKey(locale: LocaleId, key: string): void {
  const message = `Missing i18n key "${key}" for locale "${locale}"`;
  const mode = strictMissingKeyMode();
  if (mode === "throw") {
    throw new Error(message);
  }
  if (mode === "warn" && !warnedMissingKeys.has(message)) {
    warnedMissingKeys.add(message);
    console.warn(message);
  }
}

function resolveMessage(key: string): string {
  if (hasOwnMessage(activeCatalog, key)) {
    return activeCatalog[key];
  }
  const fallback = englishCatalog[key];
  reportMissingKey(activeLocale, key);
  return fallback || key;
}

function interpolate(message: string, values: MessageValues): string {
  return message.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => {
    const value = values[name];
    return value == null ? match : String(value);
  });
}

export function t(key: string, values: MessageValues = {}): string {
  return interpolate(resolveMessage(key), values);
}

function elementsForAttribute(root: ParentNode, attributeName: string): Element[] {
  const elements: Element[] = [];
  if (typeof Element !== "undefined" && root instanceof Element && root.hasAttribute(attributeName)) {
    elements.push(root);
  }
  root.querySelectorAll?.(`[${attributeName}]`).forEach((element) => elements.push(element));
  return elements;
}

export function hydrateI18n(root: ParentNode | null | undefined = globalThis.document): void {
  if (!root) return;
  for (const [sourceAttribute, targetAttribute] of HYDRATION_BINDINGS) {
    for (const element of elementsForAttribute(root, sourceAttribute)) {
      const key = element.getAttribute(sourceAttribute);
      if (!key) continue;
      const message = t(key);
      if (targetAttribute === "textContent") {
        element.textContent = message;
      } else {
        element.setAttribute(targetAttribute, message);
      }
    }
  }
}

export function hasI18nKey(key: string): boolean {
  return hasOwnMessage(activeCatalog, key) || hasOwnMessage(englishCatalog, key);
}

function intlLocale(locale = activeLocale): string {
  if (locale === "pseudo") return "en";
  if (locale === "pt") return "pt-BR";
  if (locale === "es") return "es-MX";
  if (locale === "it") return "it-IT";
  if (locale === "ms") return "ms-MY";
  if (locale === "pl") return "pl-PL";
  if (locale === "uk") return "uk-UA";
  if (locale === "zh") return "zh-CN";
  if (locale === "id") return "id-ID";
  if (locale === "vi") return "vi-VN";
  if (locale === "th") return "th-TH";
  if (locale === "ur") return "ur-PK";
  if (locale === "fa") return "fa-IR";
  if (locale === "hi") return "hi-IN";
  if (locale === "bn") return "bn-BD";
  if (locale === "sw") return "sw-TZ";
  return locale;
}

export function formatDate(
  value: string | number | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat(intlLocale(), options).format(date);
}

function ordinalSuffix(n: number): string {
  const s = n % 100;
  if (s >= 11 && s <= 13) return "th";
  switch (n % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
}

export function formatLongDateWithWeekday(
  value: string | number | Date,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (intlLocale() === "en") {
    return `${formatDate(date, { weekday: "long" })}, ${formatDate(date, { month: "long" })} ${date.getDate()}${ordinalSuffix(date.getDate())} ${date.getFullYear()}`;
  }
  return formatDate(date, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(intlLocale(), options).format(value);
}

function extractErrorBody(err: unknown): ApiErrorBody | null {
  const maybe = err as { data?: unknown };
  const data = maybe?.data ?? err;
  return data && typeof data === "object" ? (data as ApiErrorBody) : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function apiErrorMessage(err: unknown, options: ApiErrorMessageOptions = {}): string {
  const body = extractErrorBody(err);
  const error = body?.error;
  const details = error?.details || undefined;
  const reason = typeof details?.reason === "string" ? details.reason : "";
  const code = typeof error?.code === "string" ? error.code : "";

  // Resolve details.rule through the import-rule registry when a locale key exists.
  // This lets templates like "Import rejected: {rule}" show "projects" instead of "max_projects".
  let resolvedDetails: MessageValues | undefined = details as MessageValues | undefined;
  if (details && typeof (details as Record<string, unknown>).rule === "string") {
    const rawRule = (details as Record<string, unknown>).rule as string;
    const ruleKey = `errors.importRules.${rawRule}`;
    if (rawRule && hasI18nKey(ruleKey)) {
      resolvedDetails = { ...(details as Record<string, unknown>), rule: t(ruleKey) } as MessageValues;
    }
  }

  if (code) {
    const reasonKey = reason ? `errors.${code}.${reason}` : "";
    if (reasonKey && hasI18nKey(reasonKey)) {
      return t(reasonKey, resolvedDetails || {});
    }
    const codeKey = `errors.${code}`;
    if (hasI18nKey(codeKey)) {
      return t(codeKey, resolvedDetails || {});
    }
  }

  if (options.fallbackKey && hasI18nKey(options.fallbackKey)) {
    return t(options.fallbackKey, (details || {}) as MessageValues);
  }

  const rawApiMessage = nonEmptyString(error?.message);
  if (rawApiMessage) {
    return rawApiMessage;
  }

  const rawMessage = nonEmptyString((err as { message?: unknown })?.message);
  if (rawMessage) {
    return rawMessage;
  }

  const status = (err as { status?: unknown })?.status;
  if (typeof status === "number" && Number.isFinite(status)) {
    return t("errors.httpStatus", { status });
  }

  return t("errors.generic");
}

export function apiErrorMessageOrRaw(
  err: unknown,
  options: ApiErrorMessageOptions = {},
): string {
  const body = extractErrorBody(err);
  const error = body?.error;
  const details = error?.details || undefined;
  const reason = typeof details?.reason === "string" ? details.reason : "";
  const code = typeof error?.code === "string" ? error.code : "";
  const reasonKey = code && reason ? `errors.${code}.${reason}` : "";

  if (reasonKey && hasI18nKey(reasonKey)) {
    // Delegate to apiErrorMessage which handles rule-registry resolution.
    return apiErrorMessage(err, options);
  }

  const rawApiMessage = nonEmptyString(error?.message);
  if (rawApiMessage) {
    return rawApiMessage;
  }

  const rawMessage = nonEmptyString((err as { message?: unknown })?.message);
  if (rawMessage) {
    return rawMessage;
  }

  return t(options.fallbackKey || "errors.generic");
}

export function resetI18nForTests(): void {
  activeLocale = "en";
  activeCatalog = BOOTSTRAP_EN_CATALOG;
  englishCatalog = BOOTSTRAP_EN_CATALOG;
  loader = defaultLoadLocale;
  catalogCache.clear();
  warnedMissingKeys.clear();
  clearLocaleCookie();
}
