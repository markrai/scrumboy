const app = document.getElementById("app");
const toast = document.getElementById("toast");

const todoDialog = document.getElementById("todoDialog");
const todoForm = document.getElementById("todoForm");
const todoDialogTitle = document.getElementById("todoDialogTitle");
const todoTitle = document.getElementById("todoTitle");
const todoBody = document.getElementById("todoBody");
const todoBodyToggle = document.getElementById("todoBodyToggle");
const todoBodyWriteTab = document.getElementById("todoBodyWriteTab");
const todoBodyLiveTab = document.getElementById("todoBodyLiveTab");
const todoBodyDrawTab = document.getElementById("todoBodyDrawTab");
// The legacy id fallback keeps isolated dialog fixtures and cached HTML shells safe while the
// application index moves Preview outside the three-state editor controller.
const todoBodyPreviewButton = document.getElementById("todoBodyPreviewButton") ?? document.getElementById("todoBodyPreviewTab");
const todoBodyPreview = document.getElementById("todoBodyPreview");
const todoTags = document.getElementById("todoTags");
const addTagBtn = document.getElementById("addTagBtn");
const todoStatus = document.getElementById("todoStatus");
const todoEstimationField = document.getElementById("todoEstimationField");
const todoEstimationPoints = document.getElementById("todoEstimationPoints");
const todoPriority = document.getElementById("todoPriority");
const todoDueAt = document.getElementById("todoDueAt");
const deleteTodoBtn = document.getElementById("deleteTodoBtn");
const archiveTodoBtn = document.getElementById("archiveTodoBtn");
const restoreTodoBtn = document.getElementById("restoreTodoBtn");
const closeTodoBtn = document.getElementById("closeTodoBtn");
const shareTodoBtn = document.getElementById("shareTodoBtn");

const settingsDialog = document.getElementById("settingsDialog");
const closeSettingsBtn = document.getElementById("closeSettingsBtn");

const wallDialog = document.getElementById("wallDialog");
const wallSurface = document.getElementById("wallSurface");
const closeWallBtn = document.getElementById("closeWallBtn");
const wallTrash = document.getElementById("wallTrash");

const bulkEditBar = document.getElementById("bulkEditBar");
const bulkEditBarBtn = document.getElementById("bulkEditBarBtn");
const bulkEditDialog = document.getElementById("bulkEditDialog");
const bulkEditForm = document.getElementById("bulkEditForm");

export {
  app,
  toast,
  todoDialog,
  todoForm,
  todoDialogTitle,
  todoTitle,
  todoBody,
  todoBodyToggle,
  todoBodyWriteTab,
  todoBodyLiveTab,
  todoBodyDrawTab,
  todoBodyPreviewButton,
  todoBodyPreview,
  todoTags,
  addTagBtn,
  todoStatus,
  todoEstimationField,
  todoEstimationPoints,
  todoPriority,
  todoDueAt,
  deleteTodoBtn,
  archiveTodoBtn,
  restoreTodoBtn,
  closeTodoBtn,
  shareTodoBtn,
  settingsDialog,
  closeSettingsBtn,
  wallDialog,
  wallSurface,
  closeWallBtn,
  wallTrash,
  bulkEditBar,
  bulkEditBarBtn,
  bulkEditDialog,
  bulkEditForm,
};
