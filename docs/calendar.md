# Agenda (calendar events and story deadlines)

Agenda adds an extra lane on a **durable** board. It shows **today’s** events from subscribed iCalendar (ICS) feeds and open stories due today in a 24-hour timeline. Calendar cards are read-only; story deadline cards open the existing story dialog with the member's usual permissions. Neither can be dragged or dropped in Agenda.

Temporary Boards, anonymous boards, and public read-only boards do not have Agenda.

All members of the project see the same events, deadlines, timezone, lane name, and lane color.

## Requirements

- Full mode, durable project (open a claimed project board, not `/anon`).
- **`SCRUMBOY_ENCRYPTION_KEY`** is required for ICS feeds only; deadlines work without feeds or a key. Feed URLs are stored encrypted (same key as 2FA / password-reset tokens). Without it, adding a feed fails with “calendar feeds are not configured.” Generate with `openssl rand -base64 32`. See [FAQ](../FAQ.md#how-do-i-generate-scrumboy_encryption_key).
- **Maintainer or higher** to enable Agenda, add or remove feeds, or change timezone / lane name / color. Contributors and viewers can still set their own start-of-day and now-line preferences.

## Set up a board

1. Open the board → **Settings** → **Agenda**.
2. Turn on **Enable Agenda for this board**.
3. Choose the **board timezone**. “Today” and event times use this zone for everyone. You can select **Use device timezone** to save your current device's region to the board.
4. Optionally set **lane name** and **lane color** (defaults: `Agenda` and indigo).
5. Optionally, under **Add ICS feed**, enter a display name and an **HTTPS** iCalendar URL, then **Add feed**.

**Daylight saving time:** Choose a named regional IANA timezone, such as `America/New_York` or `Europe/Berlin`. Scrumboy automatically uses the correct standard or summer-time offset for each event date; there is no manual DST switch. `UTC` and fixed-offset zones do not automatically adjust. The board timezone is shared by everyone, so choosing your device's timezone changes the board setting for all members. Explicit `TZID` values supplied by an ICS feed are respected; floating calendar times use the board timezone.

Outlook and Microsoft 365 feeds may use Windows time zone names such as `Pacific Standard Time` instead of IANA names. Scrumboy supports these identifiers through the Unicode CLDR Windows-to-IANA mapping. It uses CLDR's territory `001` (global default) entry because an ICS `TZID` does not provide the user's territory. A territory-specific CLDR entry can differ from that global default, so feeds that need a particular regional rule should use an explicit IANA identifier. Unknown or malformed identifiers are rejected; Scrumboy does not interpret arbitrary `VTIMEZONE` definitions.

Up to **8** feeds per board. Disable a feed without deleting it; use **Refresh** to fetch immediately; **Remove** deletes it.

The URL is stored encrypted and is never shown again. Settings only keeps a hostname preview such as `https://calendar.google.com/…`.

### Which URL to paste

Paste the provider’s **secret or published ICS address**, not a calendar webpage. The file must start with `BEGIN:VCALENDAR`. Share pages and sign-in HTML produce **invalid calendar data**.

| Provider | Where to copy the URL |
| -------- | --------------------- |
| Google Calendar | Calendar settings → Integrate calendar → **Secret address in iCal format** (`https://calendar.google.com/calendar/ical/…/basic.ics`) |
| Outlook | Calendar settings → **Publish a calendar** → ICS link |
| Apple / iCloud | An `https://` calendar URL. `webcal://` is rejected. |

Only `https` is accepted. Userinfo in the URL (`https://user:pass@…`) is rejected. Loopback, private, and link-local destinations are blocked when the server stores or fetches a feed. Address classification is shared with outbound webhook delivery.

## Using the lane

Timed events sit on the hour grid; all-day events sit above it. Each card shows title, start–end time, and location when the feed includes one.

Story deadlines appear at their exact due time, without an implied event duration. They use a distinct border and an overdue label after the due time. Completed and archived stories, stories without deadlines, and deadlines outside the current board-local day are excluded. Agenda includes all eligible stories in the project, independently of Kanban search, filters, and pagination. Stories stay in their original workflow lanes.

The lane header shows a small host badge per subscribed calendar that has events today (Google, Apple, or a generic calendar icon) plus that calendar’s count. A separate clock badge counts story deadlines.

Agenda is not a workflow column: you cannot drop todos onto it.

### Mobile

On a narrow screen, Agenda is a tab on the left like the other lanes. The tab shows a calendar-days icon and a **single count** of today’s events across every feed plus story deadlines. The board name stays in the lane header when you open the tab.

### Personal layout (this browser)

These are **not** project settings:

- **Start of day** — initial scroll position unless an earlier event or deadline exists.
- **Prominent now line** — solid red current-time line instead of the dotted line.

They follow the signed-in user (or this browser) via user preferences.

## Refresh

Story changes refresh the Agenda projection through the normal board refresh flow. While the board stays open, the current-time tick updates overdue styling and expires the previous day's Agenda at board-local midnight. A guarded board refresh loads the new day; if its snapshot is still stale, another attempt is made at a bounded cadence while visible.

There is no background cron. Feeds are fetched when someone loads the board:

| Age of last snapshot | Behavior |
| -------------------- | -------- |
| Under **15 minutes** | Reuse the cached snapshot |
| 15–30 minutes | Serve the cache, then refresh in the background |
| **30 minutes** or older | Show **Calendar may be out of date**, then refresh in the background |
| Never fetched | Show that the feed has not been fetched yet |

**Refresh** in Settings ignores the 15-minute window and fetches now. A successful fetch notifies open boards (`agenda_updated`). Each fetch waits up to about **10 seconds**.

Typical errors:

| Message | Meaning |
| ------- | ------- |
| invalid calendar data | Body was not usable ICS (HTML page, missing `DTSTART`, bad recurrence, …) |
| calendar feed request failed | HTTP error, DNS, TLS, or empty unexpected response |
| calendar feed timed out | Provider did not answer in time |
| calendar feed too large | Download over **32 MiB** |
| calendar has too many recurring events to process | Recurrence expansion exceeded limits |
| unsupported calendar timezone | ICS timezone the server cannot load |
| calendar feed address is not allowed | Private/blocked destination or disallowed URL |

## Backup

JSON export/import copies Agenda **enabled / timezone / title / color**. **Feed URLs are not exported.** After a JSON restore, add the ICS feeds again.

A full disaster-recovery restore is the instance `DATA_DIR` (SQLite) **together with** `SCRUMBOY_ENCRYPTION_KEY`. Rotating or losing the key makes stored feed URLs unreadable.

## Limits (server)

- 8 ICS feeds per project
- 32 MiB feed body
- 5,000 expanded event instances in the fetch window
- HTTPS only

## Maintaining the Windows time zone mapping

The embedded mapping is generated from Unicode CLDR 49's `common/supplemental/windowsZones.xml` at revision `96e54b273d2da4ec6fbad350ba19ff23fa24a588`. Its Unicode License v3 notice is included in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

To verify or update it, download `windowsZones.xml` from the intended CLDR revision, review the upstream license and release notes, update the pinned release and revision in `scripts/generate-windows-zones/main.go`, and run:

```sh
go run ./scripts/generate-windows-zones -input /path/to/windowsZones.xml
```

The generator extracts only territory `001` rows and writes `internal/calendar/ics/windows_zones.go`. Review the generated diff, confirm every IANA target loads with the application's embedded time zone data, and rerun the calendar and full Go test suites. Runtime calendar processing remains entirely local and never contacts CLDR or another time zone service.

Scrumboy is not affiliated with, endorsed by, or sponsored by Google LLC, Apple Inc., or Microsoft. Google Calendar, Apple Calendar / iCloud, Outlook, and their logos and marks are trademarks of their respective owners. Host badges in the Agenda lane identify the calendar provider only.
