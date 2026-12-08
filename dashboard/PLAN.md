# Admin dashboard rework

Replaced the static dashboard that was in `src/services/admin/ui/` (served at `/admin`) in one cut-over, once everything below
works on staging (the Pi, `root@pi`, anonymized sample from `scripts/pull-sample.sh`).

## Decisions

| Topic | Decision |
| --- | --- |
| Where | `dashboard/` in this repo, Next.js (App Router), its own image and compose service `dashboard` |
| Reach | Tailscale only: `tailscale serve` on the VPS gives `https://<vps>.<tailnet>.ts.net` (HTTPS from Tailscale). No public route; nginx-proxy never routes to it |
| Sign-in | Illusi admin email + password on top of the tailnet. The dashboard server keeps the API refresh token in an encrypted httpOnly cookie; the browser never sees a token |
| Data | Through the API only. Server components call `/api/v1/admin/*` with the admin's token; new features are new admin routes |
| Live | Server-sent events from the API (`GET /admin/events`), fed by the existing event bridge plus new job/log/backup events; the dashboard proxies the stream |
| UI | Tailwind + shadcn/ui (Radix), TanStack Table/Query, Recharts. Illusi-branded, deliberately not template-looking (see Design) |
| Devices | Desktop first, fully usable on a phone |
| Host actions | `illusi-agent`: a small, locked-down host service (see Host agent) |
| Safety | Every destructive action previews exactly what changes, then confirms. Merges and deletes are undoable for 7 days |
| Sentry | Read-only auth token (`project:read`, `event:read`, `org:read`) in the dashboard's env |

## Design

Illusi's own palette (lib-origin `Prefs.dark_theme` / `light_theme`), dark by default with the warm light theme as the
alternative:

- dark: background `#0d1016`, surfaces `#131213` / `#161b22`, lines `#303040`, text `#ffffff` / `#d0d0d0`, muted
  `#8c939d`, primary `#7400fe`, secondary `#fc00c9`
- light: background `#f7f3ef`, card `#f0ebe4`, line `#e0d8d0`, text `#2c2319`, muted `#8a7d72`, secondary `#c46a8f`

Not "vibecoded": no gradient hero cards, no emoji, no default shadcn grey-on-grey. A real type scale (a characterful
display face for headings, a neutral UI sans, tabular monospace for ids and numbers), information-dense tables,
artwork and video used as content (covers on track/album pages, animated covers playing), status shown with small
precise marks rather than big colored pills, motion only where it carries meaning (live updates, playback).

## Foundation

- App shell: sidebar (collapsible, bottom sheet on phones), breadcrumbs, live connection indicator
- ⌘K command palette: tracks, albums, artists, users, playlists, request ids, resource ids, pages and actions
- Paste anything: Spotify/Apple/YouTube/SoundCloud/Genius URLs, ISRCs, UUIDs, request ids → the matching entity
- Deep links everywhere: every id in logs, audit, tables links to its page, with hover previews
- Shared pieces: entity chips, data table (sort, filter, column picker, sticky header, virtualized), JSON viewer,
  diff view, confirm-with-preview dialog, undo toast, audio/video player

## Pages

Ports of today's pages, all improved: Status, Logs, Backups, Review, Backpack, Tracks, Users, Tables, Audit.

### Catalog

- **Track**: media played inline with a waveform; file facts (codec, bitrate, size, disk or bucket, uploader);
  analyzer output on the waveform (vocals, beats/downbeats, speech, words); mood/tempo/key/VibeNet; re-run analysis.
  Every artwork (thumbnails by source and size, custom artwork, album cover, animated covers playing) with replace,
  remove, refetch. Lyrics workbench: every version side by side, parse errors, word-synced karaoke against the media,
  choose or edit the served one. Identity and history: service ids with links out, iTunes/Genius matches,
  provenance per field, audit, merge/split history, redirects, who has it and who plays it. Review and merge from here
- **Album**: track list with media/lyrics/analysis status per track, cover and animated cover, Apple/iTunes data,
  "look up animated cover now"
- **Artist**: discography, features, similar artists, new-release check history, Genius data, merge helper
- **Duplicate finder**: candidates across tracks/albums/artists (ISRC, close names, durations), side-by-side diff, merge
- **Coverage**: tracks without media, lyrics, analysis, Apple id; albums without art; per library, most played first
- **Review / merge**: keyboard-first queue, side-by-side diffs, previews, undo

### Users

- **User 360**: profile, sessions/devices, library size and growth, playlists, plays over time, uploads, exports,
  rate-limit hits, their recent requests
- **Account actions**: verify email, reset link, revoke sessions, role, delete/export (previewed, undoable)
- **Playlists**: any playlist, its inheritance rules and resolved tracks, repair tools

### Operations

- **Jobs**: live board for iTunes lookups, analyzer, animated covers, release checks, reconcile, exports, media mover,
  cleanup (current item, queue depth, rate, ETA, errors); pause/resume and runtime tuning (batch, interval) stored in
  the database; run one item now; failure inbox grouped by error with retry/dismiss
- **Logs**: live tail across api/worker/analyzer with structured filters; request tracing (access line, logs, Sentry
  event on one timeline); metrics from access logs (requests/min, latency percentiles, error rate per route)
- **Sentry**: recent issues and cron monitor states inline
- **Backups**: history and trends (size, duration, failures, retention); back up / restore-test now with live
  output; inspect any dump (tables, row counts, sizes, diff vs live or another dump) and read-only SQL against it, in a
  throwaway Postgres
- **Storage**: disk per folder, media bucket size and growth, orphan finder (files without rows and rows without
  files, e.g. animated covers of merged albums) with cleanup
- **Database**: table/index sizes, slow queries (pg_stat_statements), locks, connections, vacuum/bloat, migrations
- **Containers and deploys**: containers, restarts, memory/CPU, deploy history, rollback
- **SQL console**: read-only role, statement timeout, row limit, saved queries

### Analytics

Usage (DAU/WAU, plays, sessions, retention, signups), catalog growth by source and coverage over time, top charts
(tracks/albums/artists by period, trending), client health (app versions, sync errors, upload failures, slow
endpoints per version).

## Host agent (`illusi-agent`)

The API and dashboard containers never get the Docker socket. Host-level work goes through a small service:

- runs on the VPS as the `illusi` user (systemd, hardened: `NoNewPrivileges`, `ProtectSystem=strict`, own state dir)
- listens only on a Unix socket in a directory mounted into the dashboard container alone; peer credentials checked
- a fixed table of operations with typed, validated arguments: `backup`, `restore-test`, `dump-inspect <file>`,
  `dump-query <file> <sql>` (read-only role in the throwaway container), `docker-ps`, `docker-stats`,
  `deploy <sha>` (existing `scripts/deploy.sh`), `rollback`; never a shell string, never arbitrary paths
- every request is signed with a key shared only with the dashboard, rate-limited, logged with the admin's id, and
  written to the audit log; long operations stream their output and can't run twice at once

## Undo

Built on the audit log's `undo` column (no separate table): merges (tracks, albums, artists), entity and table-row
edits, inserts and deletes, user role/verification changes and review dismissals can be undone from the Audit page for
7 days (`GET/POST /admin/audit/:id/undo`). The preview shows what reverts; an entry changed again since (a later audit
entry on the same ids that wasn't itself undone) is refused until the later change is undone. Not undoable: credit
edits, media deletes (the file is gone), user deletes.

## Order

Everything is built before the cut-over, in this order, each part verified on staging:

1. Foundation, auth over Tailscale, SSE, design system, ports of every current page
2. Catalog pages, review/merge, duplicates, coverage, undo
3. Jobs, logs, tracing, metrics, Sentry
4. Host agent, backups, storage, database, containers/deploys, SQL console
5. Users and analytics
6. Cut-over (done): removed `src/services/admin/ui`, tailscale serve on the VPS, dashboard in the deploy scripts, docs
