package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"scrumboy/internal/assetrefs"
	attachmentfilename "scrumboy/internal/attachments/filename"
	"scrumboy/internal/attachmentrefs"
)

// ImportStagedAsset is an archive image whose file is already written (under NewUUID) before
// the import's database work begins.
type ImportStagedAsset struct {
	ArchiveID string
	NewUUID   string
	MimeType  string
	SHA256    string
	Name      string
	SizeBytes int64
	Width     int
	Height    int
}

// ImportStagedAttachment is an archive attachment whose exact bytes have already been staged
// under a fresh UUID. Its classification is historical metadata, not current upload admission.
type ImportStagedAttachment struct {
	ArchiveID         string
	NewUUID           string
	Filename          string
	DetectedMediaType string
	FileExtension     string
	ValidationProfile string
	SHA256            string
	UploaderPublicID  string
	UploaderName      string
	SizeBytes         int64
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

// ImportAssetPlan carries staged archive images into an import and reports what happened.
type ImportAssetPlan struct {
	// ByProject maps an index into ExportData.Projects to that project's staged images.
	ByProject            map[int][]ImportStagedAsset
	AttachmentsByProject map[int][]ImportStagedAttachment

	// Filled by the import:
	// UsedNewUUIDs are staged files that ended up with a row (others are removed by the caller).
	UsedNewUUIDs map[string]struct{}
	// RemovedAssets are files of projects deleted by a Replace swap, for post-commit removal.
	RemovedAssets          []AssetFileRef
	UsedNewAttachmentUUIDs map[string]struct{}
	RemovedAttachments     []AttachmentFileRef
	// InstanceReplacementCredit is the combined byte size of projects a successful Replace
	// swap will remove. It prevents safe staging from requiring twice the instance budget.
	InstanceReplacementCredit           int64
	InstanceReplacementAttachmentCredit int
}

func (p *ImportAssetPlan) markAttachmentUsed(uuid string) {
	if p.UsedNewAttachmentUUIDs == nil {
		p.UsedNewAttachmentUUIDs = map[string]struct{}{}
	}
	p.UsedNewAttachmentUUIDs[uuid] = struct{}{}
}

func (p *ImportAssetPlan) markUsed(uuid string) {
	if p.UsedNewUUIDs == nil {
		p.UsedNewUUIDs = map[string]struct{}{}
	}
	p.UsedNewUUIDs[uuid] = struct{}{}
}

// applyImportAssetsTx inserts (or reuses, by content within the target project) the staged
// images of one imported project and returns its todos with image destinations remapped to the
// target asset UUIDs. Only image destinations change: prose, code and links keep their bytes.
// It must run before the todos are written, so their sync links the new rows. With a nil plan
// it returns todos unchanged.
//
// Every manifest image that a story embeds (per assetrefs.Extract) must be staged and must be
// rewritten; otherwise the whole import fails with ErrValidation before anything commits.
func (s *Store) applyImportAssetsTx(ctx context.Context, tx *sql.Tx, plan *ImportAssetPlan, projectIndex int, projectID int64, pExport ProjectExport, nowMs int64) ([]TodoExport, error) {
	todos := pExport.Todos
	if plan == nil {
		return todos, nil
	}
	mapping := map[string]string{}
	for _, staged := range plan.ByProject[projectIndex] {
		if existing, ok, err := findProjectAssetBySHATx(ctx, tx, projectID, staged.SHA256); err != nil {
			return nil, err
		} else if ok {
			if err := refreshDedupedAssetTx(ctx, tx, &existing, nowMs); err != nil {
				return nil, err
			}
			mapping[staged.ArchiveID] = existing.UUID
			continue
		}
		if err := s.checkAssetBudgetWithCreditTx(ctx, tx, projectID, staged.SizeBytes, plan.InstanceReplacementCredit); err != nil {
			return nil, err
		}
		if _, err := insertProjectAssetTx(ctx, tx, NewProjectAsset{
			UUID:         staged.NewUUID,
			ProjectID:    projectID,
			MimeType:     staged.MimeType,
			SizeBytes:    staged.SizeBytes,
			Width:        staged.Width,
			Height:       staged.Height,
			SHA256:       staged.SHA256,
			OriginalName: staged.Name,
		}, nowMs); err != nil {
			return nil, fmt.Errorf("import asset %s: %w", staged.ArchiveID, err)
		}
		plan.markUsed(staged.NewUUID)
		mapping[staged.ArchiveID] = staged.NewUUID
	}
	inManifest := make(map[string]struct{}, len(pExport.Assets))
	for _, a := range pExport.Assets {
		inManifest[a.ID] = struct{}{}
	}
	out := make([]TodoExport, len(todos))
	copy(out, todos)
	for i := range out {
		for _, id := range assetrefs.Extract(out[i].Body) {
			if _, ok := inManifest[id]; !ok {
				continue
			}
			if _, ok := mapping[id]; !ok {
				return nil, fmt.Errorf("%w: story %d embeds image %s, which was not restored", ErrValidation, out[i].LocalID, id)
			}
		}
		if len(mapping) == 0 {
			continue
		}
		body, err := assetrefs.RemapImageDestinations(out[i].Body, mapping)
		if err != nil {
			if errors.Is(err, assetrefs.ErrTooManyReferences) || errors.Is(err, assetrefs.ErrRemapInvariant) || errors.Is(err, assetrefs.ErrUnmappedReference) || errors.Is(err, assetrefs.ErrSharedLinkDestination) || errors.Is(err, assetrefs.ErrNoteTooLarge) {
				return nil, fmt.Errorf("%w: story %d images could not be remapped: %v", ErrValidation, out[i].LocalID, err)
			}
			return nil, err
		}
		out[i].Body = body
	}
	return out, nil
}

func (s *Store) applyImportAttachmentsTx(ctx context.Context, tx *sql.Tx, plan *ImportAssetPlan, projectIndex int, projectID int64, pExport ProjectExport, todos []TodoExport) ([]TodoExport, error) {
	if plan == nil {
		if len(pExport.Attachments) != 0 {
			return nil, fmt.Errorf("%w: attachment archive payload was not staged", ErrValidation)
		}
		return todos, nil
	}
	stagedByArchiveID := map[string]ImportStagedAttachment{}
	for _, staged := range plan.AttachmentsByProject[projectIndex] {
		if _, dup := stagedByArchiveID[staged.ArchiveID]; dup {
			return nil, fmt.Errorf("%w: attachment %s was staged twice", ErrValidation, staged.ArchiveID)
		}
		stagedByArchiveID[staged.ArchiveID] = staged
	}
	mapping := make(map[string]string, len(pExport.Attachments))
	for _, archived := range pExport.Attachments {
		staged, ok := stagedByArchiveID[archived.ID]
		if !ok {
			return nil, fmt.Errorf("%w: attachment %s was not restored", ErrValidation, archived.ID)
		}
		if staged.Filename != archived.Filename || staged.DetectedMediaType != archived.DetectedMediaType ||
			staged.FileExtension != archived.FileExtension || staged.ValidationProfile != archived.ValidationProfile ||
			staged.SizeBytes != archived.SizeBytes || staged.SHA256 != archived.SHA256 ||
			staged.UploaderPublicID != archived.UploaderPublicID || staged.UploaderName != archived.UploaderName ||
			!staged.CreatedAt.Equal(archived.CreatedAt) || !staged.UpdatedAt.Equal(archived.UpdatedAt) {
			return nil, fmt.Errorf("%w: staged attachment %s metadata changed", ErrValidation, archived.ID)
		}
		if err := ValidateAttachmentArchiveMetadata(AttachmentExport{
			ID: staged.NewUUID, Filename: staged.Filename, DetectedMediaType: staged.DetectedMediaType,
			FileExtension: staged.FileExtension, ValidationProfile: staged.ValidationProfile,
			SizeBytes: staged.SizeBytes, SHA256: staged.SHA256, UploaderPublicID: staged.UploaderPublicID,
			UploaderName: staged.UploaderName, CreatedAt: staged.CreatedAt, UpdatedAt: staged.UpdatedAt,
		}); err != nil {
			return nil, err
		}
		if err := checkAttachmentConflictTx(ctx, tx, projectID, 0, staged.Filename, staged.SHA256); err != nil {
			var conflict *AttachmentConflictError
			if errors.As(err, &conflict) {
				return nil, fmt.Errorf("%w: duplicate attachment %q", ErrValidation, conflict.Filename)
			}
			return nil, err
		}
		if err := s.checkAttachmentCountWithCreditTx(ctx, tx, projectID, plan.InstanceReplacementAttachmentCredit); err != nil {
			return nil, err
		}
		if err := s.checkAssetBudgetWithCreditTx(ctx, tx, projectID, staged.SizeBytes, plan.InstanceReplacementCredit); err != nil {
			return nil, err
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO project_attachments(
uuid, project_id, uploader_user_id, uploader_public_id, uploader_name, filename, filename_key,
detected_media_type, file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, staged.NewUUID, projectID,
			staged.UploaderPublicID, staged.UploaderName, staged.Filename, attachmentfilename.Key(staged.Filename), staged.DetectedMediaType,
			staged.FileExtension, staged.ValidationProfile, staged.SizeBytes, staged.SHA256,
			staged.CreatedAt.UTC().UnixMilli(), staged.UpdatedAt.UTC().UnixMilli())
		if err != nil {
			return nil, fmt.Errorf("import attachment %s: %w", staged.ArchiveID, err)
		}
		if _, err := res.LastInsertId(); err != nil {
			return nil, fmt.Errorf("import attachment id: %w", err)
		}
		plan.markAttachmentUsed(staged.NewUUID)
		mapping[staged.ArchiveID] = staged.NewUUID
	}
	if len(stagedByArchiveID) != len(pExport.Attachments) {
		return nil, fmt.Errorf("%w: staged attachment is absent from the manifest", ErrValidation)
	}
	out := append([]TodoExport(nil), todos...)
	for i := range out {
		body, err := attachmentrefs.RemapLinkDestinations(out[i].Body, mapping)
		if err != nil {
			return nil, fmt.Errorf("%w: story %d attachment links could not be remapped: %v", ErrValidation, out[i].LocalID, err)
		}
		out[i].Body = body
	}
	return out, nil
}

// ImportProjectsWithAssets imports an archive (.sbz) whose images were already written to disk.
// It applies the same rules as ImportProjectsWithTarget, plus asset rows, budgets and remapping.
func (s *Store) ImportProjectsWithAssets(ctx context.Context, data *ExportData, mode Mode, importMode string, plan *ImportAssetPlan) (*ImportResult, error) {
	if plan == nil {
		plan = &ImportAssetPlan{}
	}
	return s.importProjects(ctx, data, mode, importMode, "", plan)
}

// PreflightImport runs every validation an import performs before writing, without writing. The
// archive import service calls it before staging any image files.
func (s *Store) PreflightImport(ctx context.Context, data *ExportData, mode Mode, importMode string, fromArchive bool) error {
	if err := requireBoardCreation(ctx, s.db); err != nil {
		return err
	}
	if err := validateBackupData(data, fromArchive); err != nil {
		return err
	}
	if data.Scope == "full" && mode == ModeAnonymous {
		return fmt.Errorf("%w: cannot import full scope into anonymous mode", ErrValidation)
	}
	if importMode == "replace" && mode == ModeAnonymous {
		return fmt.Errorf("%w: Replace All is forbidden in anonymous mode", ErrValidation)
	}
	switch importMode {
	case "replace", "merge", "copy":
	default:
		return fmt.Errorf("%w: invalid import mode %q", ErrValidation, importMode)
	}
	return s.validateImportPreflight(ctx, data, mode, importMode)
}

// PreviewImportArchive previews a supported archive import, including uploaded-file counts.
func (s *Store) PreviewImportArchive(ctx context.Context, data *ExportData, mode Mode, importMode string) (*PreviewResult, error) {
	res, err := s.previewImport(ctx, data, mode, importMode, true)
	if err != nil {
		return nil, err
	}
	for _, p := range data.Projects {
		res.Assets += len(p.Assets)
		for _, a := range p.Assets {
			res.AssetBytes += a.SizeBytes
		}
		res.Attachments += len(p.Attachments)
		for _, a := range p.Attachments {
			res.AttachmentBytes += a.SizeBytes
		}
	}
	return res, nil
}
