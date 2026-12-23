package calendar

import (
	"context"
	"testing"
	"time"

	"scrumboy/internal/store"
)

type agendaDeadlineStoreFake struct {
	projectID int64
	start     time.Time
	end       time.Time
	calls     int
}

func (f *agendaDeadlineStoreFake) ListAgendaDeadlines(_ context.Context, projectID int64, start, end time.Time) ([]store.AgendaDeadline, error) {
	f.projectID, f.start, f.end = projectID, start, end
	f.calls++
	return []store.AgendaDeadline{{LocalID: 7, Title: "Deadline", ColumnKey: "backlog", DueAt: start.UTC()}}, nil
}

func TestReadAgendaDeadlineCivilDay(t *testing.T) {
	for _, tc := range []struct {
		name string
		now  time.Time
		day  string
		span time.Duration
	}{
		{"spring", time.Date(2026, 3, 8, 12, 0, 0, 0, time.UTC), "2026-03-08", 23 * time.Hour},
		{"fall", time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC), "2026-11-01", 25 * time.Hour},
		{"local yesterday", time.Date(2026, 3, 8, 2, 0, 0, 0, time.UTC), "2026-03-07", 24 * time.Hour},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sources := &calendarSourceStoreFake{settings: store.ProjectAgendaSettings{Enabled: true, Timezone: "America/New_York"}}
			deadlines := &agendaDeadlineStoreFake{}
			svc := NewAgendaService(AgendaServiceDependencies{
				Sources:   sources,
				Snapshots: &snapshotStoreFake{},
				Deadlines: deadlines,
				Now:       func() time.Time { return tc.now },
			})
			view, err := svc.ReadAgenda(context.Background(), 9)
			if err != nil {
				t.Fatal(err)
			}
			if view.Day != tc.day || deadlines.projectID != 9 || deadlines.start.Format("2006-01-02 15:04") != tc.day+" 00:00" || deadlines.end.Sub(deadlines.start) != tc.span {
				t.Fatalf("day=%s range=%s to %s project=%d", view.Day, deadlines.start, deadlines.end, deadlines.projectID)
			}
			if len(view.Deadlines) != 1 || len(view.Events) != 0 || view.Stale || view.Error != "" {
				t.Fatalf("deadlines without feeds: %+v", view)
			}
			sources.settings.Enabled = false
			view, err = svc.ReadAgenda(context.Background(), 9)
			if err != nil || view.Enabled || len(view.Deadlines) != 0 || deadlines.calls != 1 {
				t.Fatalf("disabled agenda: %+v calls=%d err=%v", view, deadlines.calls, err)
			}
		})
	}
}
