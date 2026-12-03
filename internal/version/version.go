package version

const Version = "3.45.0"

// ExportFormatVersion is the version of the backup/export data format.
// Only increment this when the ExportData structure changes in a breaking way.
// This is separate from the app version to maintain export/import compatibility.
const ExportFormatVersion = "1.2" // 1.2: additive archival state with presence-aware import semantics

// ArchiveExportFormatVersion is the manifest version inside .sbz archives, which add per-project
// image assets, Story and Wall drawings (since 1.4), and project attachments (since 1.5). JSON
// exports keep ExportFormatVersion so compatible attachment-free backups stay at 1.2.
const ArchiveExportFormatVersion = "1.5"

const PreviousArchiveExportFormatVersion = "1.4"

const LegacyArchiveExportFormatVersion = "1.3"

func IsSupportedArchiveVersion(v string) bool {
	return v == ArchiveExportFormatVersion || v == PreviousArchiveExportFormatVersion || v == LegacyArchiveExportFormatVersion
}

func ArchiveSupportsDrawings(v string) bool {
	return v == ArchiveExportFormatVersion || v == PreviousArchiveExportFormatVersion
}

// AppName is the application name.
const AppName = "scrumboy"
