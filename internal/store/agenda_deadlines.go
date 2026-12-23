package store

import (
	"context"
	"fmt"
	"time"
)

type AgendaDeadline struct {
	LocalID   int64
	Title     string
	ColumnKey string
	DueAt     time.Time
}

func (s *Store) ListAgendaDeadlines(ctx context.Context, projectID int64, start, end time.Time) ([]AgendaDeadline, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT t.local_id, t.title, t.column_key, t.due_at
FROM todos t
JOIN projects p ON p.id = t.project_id
JOIN project_workflow_columns c ON c.project_id = t.project_id AND c.key = t.column_key
WHERE t.project_id = ?
  AND p.expires_at IS NULL AND p.import_batch_id IS NULL
  AND t.archived_at IS NULL AND t.due_at IS NOT NULL
  AND t.due_at >= ? AND t.due_at < ?
  AND c.is_done = 0
ORDER BY t.due_at, t.id`, projectID, start.UnixMilli(), end.UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("list agenda deadlines: %w", err)
	}
	defer rows.Close()

	out := make([]AgendaDeadline, 0)
	for rows.Next() {
		var item AgendaDeadline
		var dueAt int64
		if err := rows.Scan(&item.LocalID, &item.Title, &item.ColumnKey, &dueAt); err != nil {
			return nil, fmt.Errorf("scan agenda deadline: %w", err)
		}
		item.DueAt = time.UnixMilli(dueAt).UTC()
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list agenda deadlines: %w", err)
	}
	return out, nil
}
