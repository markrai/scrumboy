package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"scrumboy/internal/store"
)

func (s *Server) handleBackup(w http.ResponseWriter, r *http.Request, rest []string) {
	// /api/backup/{action}
	if len(rest) != 1 {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	action := rest[0]

	switch action {
	case "export":
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}

		ctx := s.requestContext(r)
		mode := s.storeMode()

		if mode == store.ModeAnonymous {
			if !s.admitAnonymousExport(w, r) {
				return
			}
			if !s.acquireAnonymousExportSlot(w) {
				return
			}
			defer s.releaseAnonymousExportSlot()
		}

		// In full mode, require authentication
		if mode == store.ModeFull {
			if _, ok := store.UserIDFromContext(ctx); !ok {
				if n, err := s.store.CountUsers(ctx); err == nil && n > 0 {
					writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
					return
				}
			}
		}

		// Native (Capacitor) clients buffer whole responses through a base64 bridge, so they
		// declare a byte ceiling; the server refuses before writing any body it cannot hold.
		clientMaxBytes, guarded, ok := parseClientMaxBytes(r)
		if !ok {
			writeValidationError(w, "clientMaxBytes must be between 1 and 67108864", "invalid_client_max_bytes", nil)
			return
		}

		requestedSlug := strings.TrimSpace(r.URL.Query().Get("projectSlug"))
		var data *store.ExportData
		var err error
		if requestedSlug != "" {
			if exporter, ok := s.store.(interface {
				ExportProject(context.Context, store.Mode, string) (*store.ExportData, error)
			}); ok {
				data, err = exporter.ExportProject(ctx, mode, requestedSlug)
			} else {
				data, err = s.store.ExportAllProjects(ctx, mode)
			}
		} else {
			data, err = s.store.ExportAllProjects(ctx, mode)
		}
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		if requestedSlug != "" {
			found := -1
			for i := range data.Projects {
				if data.Projects[i].Slug == requestedSlug {
					found = i
					break
				}
			}
			if found < 0 {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
				return
			}
			data.Projects = []store.ProjectExport{data.Projects[found]}
			data.Scope = "project"
		}
		if data.Scope == "full" {
			todos := 0
			for _, p := range data.Projects {
				todos += len(p.Todos)
			}
			if len(data.Projects) > s.abusePolicy.Safety.MaxProjectsPerImport || todos > s.abusePolicy.Safety.MaxTodosPerImport {
				writeError(w, http.StatusRequestEntityTooLarge, "BACKUP_AGGREGATE_TOO_LARGE",
					"aggregate backup exceeds the configured import work limits; export projects individually or use full-instance disaster recovery",
					map[string]any{"projects": len(data.Projects), "todos": todos})
				return
			}
		}

		now := time.Now()
		// Format: scrumboy-backup-2026-01-24-03-45-PM.json
		stem := fmt.Sprintf("scrumboy-backup-%s-%s", now.Format("2006-01-02"), now.Format("03-04-PM"))

		if store.ExportHasAssets(data) || store.ExportHasDrawings(data) || store.ExportHasAttachments(data) {
			if guarded {
				writeError(w, http.StatusConflict, "ARCHIVE_EXPORT_UNSUPPORTED_CLIENT", "this backup contains uploaded files or drawings; export it from a web browser", nil)
				return
			}
			s.writeArchiveExport(w, data, stem+".sbz")
			return
		}

		// Convert to JSON
		jsonData := exportDataToJSON(data)
		if guarded {
			var buf bytes.Buffer
			if err := json.NewEncoder(&buf).Encode(jsonData); err != nil {
				writeInternal(w, err)
				return
			}
			if int64(buf.Len()) > clientMaxBytes {
				writeError(w, http.StatusRequestEntityTooLarge, "EXPORT_TOO_LARGE_FOR_CLIENT", "backup is too large for this app; export it from a web browser", map[string]any{"bytes": buf.Len()})
				return
			}
		}

		// Set headers for download
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", stem+".json"))
		writeJSON(w, http.StatusOK, jsonData)
		return

	case "preview":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		if s.isArchiveBackupRequest(r) {
			s.handleArchiveBackup(w, r, "preview")
			return
		}

		var in struct {
			Data       *store.ExportData `json:"data"`
			ImportMode string            `json:"importMode"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}

		if in.Data == nil {
			writeValidationError(w, "missing data", "missing_data", nil)
			return
		}

		ctx := s.requestContext(r)
		mode := s.storeMode()
		if mode == store.ModeAnonymous && !s.admitAnonymousImport(w, r, 0) {
			return
		}

		result, err := s.store.PreviewImport(ctx, in.Data, mode, in.ImportMode)
		if err != nil {
			s.logger.Printf("BACKUP PREVIEW ERROR: %s", formatErrorWithCause(err))
			writeImportStoreErr(w, err)
			return
		}

		writeJSON(w, http.StatusOK, previewResultToJSON(result))
		return

	case "import":
		s.logger.Printf("BACKUP IMPORT: method=%s, content-length=%s", r.Method, r.Header.Get("Content-Length"))
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		if s.isArchiveBackupRequest(r) {
			s.handleArchiveBackup(w, r, "import")
			return
		}

		var in struct {
			Data         *store.ExportData `json:"data"`
			ImportMode   string            `json:"importMode"`
			Confirmation string            `json:"confirmation,omitempty"`
			TargetSlug   string            `json:"targetSlug,omitempty"`
		}
		s.logger.Printf("BACKUP IMPORT: about to read JSON, maxBody=%d", s.maxBody)
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			s.logger.Printf("BACKUP IMPORT: readJSON error: %v", err)
			return
		}
		if in.Data == nil {
			s.logger.Printf("BACKUP IMPORT: ERROR - missing data")
			writeValidationError(w, "missing data", "missing_data", nil)
			return
		}
		s.logger.Printf("BACKUP IMPORT: JSON read successfully, importMode=%s, projects=%d", in.ImportMode, len(in.Data.Projects))

		// Validate confirmation for replace mode
		if in.ImportMode == "replace" && in.Confirmation != "REPLACE" {
			s.logger.Printf("BACKUP IMPORT: ERROR - replace mode requires confirmation")
			writeValidationError(w, "replace mode requires confirmation: type REPLACE", "replace_confirmation_required", nil)
			return
		}

		ctx := s.requestContext(r)
		mode := s.storeMode()
		if mode == store.ModeAnonymous {
			targetSlug := strings.TrimSpace(in.TargetSlug)
			if targetSlug != "" {
				pc, err := s.store.GetProjectContextBySlug(ctx, targetSlug, mode)
				if err != nil {
					writeImportStoreErr(w, err)
					return
				}
				if pc.Project.ExpiresAt == nil {
					writeImportStoreErr(w, fmt.Errorf("%w: target board is not an anonymous board", store.ErrValidation))
					return
				}
				if !s.admitAnonymousTargetedImport(w, r, pc.Project) {
					return
				}
			} else if !s.admitAnonymousImport(w, r, len(in.Data.Projects)) {
				return
			}
		}
		s.logger.Printf("BACKUP IMPORT: Calling ImportProjects with mode=%s, importMode=%s, targetSlug=%s", mode, in.ImportMode, in.TargetSlug)

		result, err := s.store.ImportProjectsWithTarget(ctx, in.Data, mode, in.ImportMode, in.TargetSlug)
		if err != nil {
			s.logger.Printf("BACKUP IMPORT: ERROR from ImportProjects: %s", formatErrorWithCause(err))
			writeImportStoreErr(w, err)
			return
		}
		// Phase 2 contract: import does not emit SSE events.
		// Clients reconcile on next board load/focus.
		s.logger.Printf("BACKUP IMPORT: Success - imported=%d, created=%d, updated=%d", result.Imported, result.Created, result.Updated)

		writeJSON(w, http.StatusOK, importResultToJSON(result))
		return

	default:
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
}
