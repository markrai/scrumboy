package ics

import (
	"errors"
	"fmt"
	"testing"
	"time"

	ical "github.com/arran4/golang-ical"
)

func TestWindowsTZIDWinterAndSummerOffsets(t *testing.T) {
	tests := []struct {
		windows      string
		winterOffset int
		summerOffset int
	}{
		{windows: "Pacific Standard Time", winterOffset: -8 * 60 * 60, summerOffset: -7 * 60 * 60},
		{windows: "W. Europe Standard Time", winterOffset: 1 * 60 * 60, summerOffset: 2 * 60 * 60},
		{windows: "South Africa Standard Time", winterOffset: 2 * 60 * 60, summerOffset: 2 * 60 * 60},
	}
	for _, tt := range tests {
		t.Run(tt.windows, func(t *testing.T) {
			loc, err := loadTZID(tt.windows)
			if err != nil {
				t.Fatal(err)
			}
			_, winterOffset := time.Date(2026, time.January, 15, 12, 0, 0, 0, loc).Zone()
			_, summerOffset := time.Date(2026, time.July, 15, 12, 0, 0, 0, loc).Zone()
			if winterOffset != tt.winterOffset || summerOffset != tt.summerOffset {
				t.Fatalf("offsets winter=%d summer=%d, want winter=%d summer=%d", winterOffset, summerOffset, tt.winterOffset, tt.summerOffset)
			}
		})
	}
}

func TestExpandRecurringWindowsTZIDKeepsWallClockAcrossDST(t *testing.T) {
	loc, err := loadTZID("Pacific Standard Time")
	if err != nil {
		t.Fatal(err)
	}
	body := []byte(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:windows-dst-series
DTSTART;TZID=Pacific Standard Time:20260301T090000
DTEND;TZID=Pacific Standard Time:20260301T100000
RRULE:FREQ=WEEKLY;COUNT=37
SUMMARY:Weekly meeting
END:VEVENT
END:VCALENDAR
`)
	windowStart := time.Date(2026, time.March, 1, 0, 0, 0, 0, loc)
	windowEnd := time.Date(2026, time.November, 9, 0, 0, 0, 0, loc)
	events, err := Expand(body, time.UTC, windowStart, windowEnd)
	if err != nil {
		t.Fatalf("Expand: %v", err)
	}
	if len(events) != 37 {
		t.Fatalf("events=%d, want 37", len(events))
	}
	utcHourByDate := map[string]int{
		"2026-03-01": 17,
		"2026-03-08": 16,
		"2026-10-25": 16,
		"2026-11-01": 17,
	}
	seen := map[string]bool{}
	for _, event := range events {
		local := event.StartsAt.In(loc)
		if local.Hour() != 9 || local.Minute() != 0 {
			t.Fatalf("local start=%s, want 09:00", local)
		}
		date := local.Format("2006-01-02")
		if wantUTCHour, ok := utcHourByDate[date]; ok {
			seen[date] = true
			if event.StartsAt.UTC().Hour() != wantUTCHour {
				t.Fatalf("%s UTC hour=%d, want %d", date, event.StartsAt.UTC().Hour(), wantUTCHour)
			}
		}
	}
	for date := range utcHourByDate {
		if !seen[date] {
			t.Fatalf("missing occurrence on %s", date)
		}
	}
}

func TestExpandWindowsTZIDAcrossRecurrenceProperties(t *testing.T) {
	loc, err := loadTZID("Pacific Standard Time")
	if err != nil {
		t.Fatal(err)
	}
	body := []byte(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:windows-properties
DTSTART;TZID=Pacific Standard Time:20260302T090000
DTEND;TZID=Pacific Standard Time:20260302T100000
RRULE:FREQ=DAILY;COUNT=5
EXDATE;TZID=Pacific Standard Time:20260303T090000
RDATE;TZID=Pacific Standard Time:20260308T090000
SUMMARY:Series
END:VEVENT
BEGIN:VEVENT
UID:windows-properties
RECURRENCE-ID;TZID=Pacific Standard Time:20260304T090000
DTSTART;TZID=Pacific Standard Time:20260304T090000
DTEND;TZID=Pacific Standard Time:20260304T100000
STATUS:CANCELLED
SUMMARY:Cancelled occurrence
END:VEVENT
BEGIN:VEVENT
UID:windows-properties
RECURRENCE-ID;TZID=Pacific Standard Time:20260305T090000
DTSTART;TZID=Pacific Standard Time:20260305T130000
DTEND;TZID=Pacific Standard Time:20260305T140000
SUMMARY:Moved occurrence
END:VEVENT
END:VCALENDAR
`)
	windowStart := time.Date(2026, time.March, 2, 0, 0, 0, 0, loc)
	windowEnd := time.Date(2026, time.March, 9, 0, 0, 0, 0, loc)
	events, err := Expand(body, time.UTC, windowStart, windowEnd)
	if err != nil {
		t.Fatalf("Expand: %v", err)
	}
	got := make([]string, 0, len(events))
	for _, event := range events {
		localStart := event.StartsAt.In(loc)
		localEnd := event.EndsAt.In(loc)
		got = append(got, fmt.Sprintf("%s@%s-%s", event.Title, localStart.Format("02T15:04"), localEnd.Format("15:04")))
	}
	want := []string{"Series@02T09:00-10:00", "Moved occurrence@05T13:00-14:00", "Series@06T09:00-10:00", "Series@08T09:00-10:00"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("events=%v, want %v", got, want)
	}
}

func TestExpandWindowsTZIDFractionalHourAndNonDST(t *testing.T) {
	tests := []struct {
		name      string
		tzid      string
		wantStart time.Time
	}{
		{name: "fractional hour", tzid: "Nepal Standard Time", wantStart: time.Date(2026, time.January, 15, 3, 15, 0, 0, time.UTC)},
		{name: "non-DST", tzid: "South Africa Standard Time", wantStart: time.Date(2026, time.January, 15, 7, 0, 0, 0, time.UTC)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := []byte(fmt.Sprintf(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:special-windows-zone
DTSTART;TZID=%s:20260115T090000
DTEND;TZID=%s:20260115T100000
SUMMARY:Meeting
END:VEVENT
END:VCALENDAR`, tt.tzid, tt.tzid))
			windowStart := time.Date(2026, time.January, 15, 0, 0, 0, 0, time.UTC)
			events, err := Expand(body, time.UTC, windowStart, windowStart.AddDate(0, 0, 1))
			if err != nil {
				t.Fatalf("Expand: %v", err)
			}
			if len(events) != 1 || !events[0].StartsAt.Equal(tt.wantStart) {
				t.Fatalf("events=%+v, want start %s", events, tt.wantStart)
			}
		})
	}
}

func TestExpandTZIDParameterNameIsCaseInsensitive(t *testing.T) {
	boardLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name      string
		parameter string
		value     string
	}{
		{name: "uppercase Windows", parameter: "TZID", value: "Pacific Standard Time"},
		{name: "lowercase Windows", parameter: "tzid", value: "Pacific Standard Time"},
		{name: "mixed-case IANA", parameter: "tZiD", value: "America/Los_Angeles"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := []byte(fmt.Sprintf(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:case-insensitive-tzid
DTSTART;%s=%s:20260817T090000
DTEND;%s=%s:20260817T100000
SUMMARY:Pacific meeting
END:VEVENT
END:VCALENDAR`, tt.parameter, tt.value, tt.parameter, tt.value))
			day := time.Date(2026, time.August, 17, 0, 0, 0, 0, boardLoc)
			events, err := Expand(body, boardLoc, day, day.AddDate(0, 0, 1))
			if err != nil {
				t.Fatalf("Expand: %v", err)
			}
			wantStart := time.Date(2026, time.August, 17, 16, 0, 0, 0, time.UTC)
			wantEnd := time.Date(2026, time.August, 17, 17, 0, 0, 0, time.UTC)
			if len(events) != 1 || !events[0].StartsAt.Equal(wantStart) || !events[0].EndsAt.Equal(wantEnd) {
				t.Fatalf("events=%+v, want %s-%s", events, wantStart, wantEnd)
			}
		})
	}
}

func TestExpandRejectsDuplicateTZIDParameterNamesAcrossCasing(t *testing.T) {
	boardLoc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	body := []byte(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:duplicate-tzid-casing
DTSTART;TZID=Pacific Standard Time;tZiD=America/New_York:20260817T090000
DTEND;TZID=Pacific Standard Time:20260817T100000
SUMMARY:Ambiguous meeting
END:VEVENT
END:VCALENDAR
`)
	day := time.Date(2026, time.August, 17, 0, 0, 0, 0, boardLoc)
	if _, err := Expand(body, boardLoc, day, day.AddDate(0, 0, 1)); !errors.Is(err, ErrUnknownTimezone) {
		t.Fatalf("Expand duplicate TZID names err=%v, want ErrUnknownTimezone", err)
	}
}

func TestTZIDValidationAndParsingRejectMalformedValuesConsistently(t *testing.T) {
	tests := []struct {
		name   string
		params map[string][]string
	}{
		{name: "empty slice", params: map[string][]string{"TZID": {}}},
		{name: "empty value", params: map[string][]string{"TZID": {""}}},
		{name: "whitespace value", params: map[string][]string{"TZID": {" "}}},
		{name: "multiple valid", params: map[string][]string{"TZID": {"Pacific Standard Time", "UTC"}}},
		{name: "valid plus empty", params: map[string][]string{"TZID": {"Pacific Standard Time", ""}}},
		{name: "duplicate names across casing", params: map[string][]string{
			"TZID": {"Pacific Standard Time"},
			"tzid": {"America/New_York"},
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateTZID(tt.params); !errors.Is(err, ErrUnknownTimezone) {
				t.Fatalf("validateTZID err=%v, want ErrUnknownTimezone", err)
			}
			prop := &ical.IANAProperty{BaseProperty: ical.BaseProperty{
				Value:          "20260817T090000",
				ICalParameters: tt.params,
			}}
			if _, _, err := parseEventTime(prop, time.UTC, false); !errors.Is(err, ErrUnknownTimezone) {
				t.Fatalf("parseEventTime err=%v, want ErrUnknownTimezone", err)
			}
		})
	}

	body := []byte(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:multiple-tzids
DTSTART;TZID=Pacific Standard Time,UTC:20260817T090000
DTEND;TZID=Pacific Standard Time:20260817T100000
SUMMARY:Must not use board timezone
END:VEVENT
END:VCALENDAR
`)
	day := time.Date(2026, time.August, 17, 0, 0, 0, 0, time.UTC)
	if _, err := Expand(body, time.UTC, day, day.AddDate(0, 0, 1)); !errors.Is(err, ErrUnknownTimezone) {
		t.Fatalf("Expand multiple TZID values err=%v, want ErrUnknownTimezone", err)
	}
}

func TestLocationFromTZIDDistinguishesAbsentFromMalformed(t *testing.T) {
	if loc, present, err := locationFromTZID(map[string][]string{"VALUE": {"DATE-TIME"}}); err != nil || present || loc != nil {
		t.Fatalf("absent TZID: loc=%v present=%v err=%v", loc, present, err)
	}
	if loc, present, err := locationFromTZID(map[string][]string{"tZiD": {}}); !errors.Is(err, ErrUnknownTimezone) || !present || loc != nil {
		t.Fatalf("empty TZID slice: loc=%v present=%v err=%v", loc, present, err)
	}
}
