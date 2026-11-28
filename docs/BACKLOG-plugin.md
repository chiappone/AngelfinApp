# AngelFin Plugin — Development Backlog

> **Source of truth:** `docs/ARCHITECTURE-v2.md` (v0.2.1). Ticket IDs are stable — use them in commits/issues. Order within an epic is build order; epics map to spec Phase 1 → Phase 2.
> **Priority:** P0 = gate blocker, P1 = core, P2 = polish, P3 = later/deferred.

---

## Epic PLG-0 — Skeleton & Proof Environment (P0)

- [ ] **PLG-001** C# .NET Jellyfin plugin skeleton: manifest (`.ab`/meta), plugin class, config page (registry URL placeholder, Angelfin base URL, device token field), DI/logging wiring.
- [ ] **PLG-002** Load a filter document from local JSON (provisional schema v1 shape from §3) into an in-memory index; validate with sanity limits (§7) on ingest; quarantine invalid.
- [ ] **PLG-003** Local debug harness: scripted test media + a stub filter for a known movie (start with Wuthering Heights TMDB 1316092 data as fixture), dev docs for `dotnet build` → Jellyfin plugin dir deployment.
- [ ] **PLG-004** Session event plumbing: subscribe to `PlaybackStart`/`PlaybackProgress`/`PlaybackStop`; log item id, position, audio track, session/user. No actions yet.

## Epic PLG-1 — Playback Proof of Concept (P0 — Phase 1 gate)

*Known constraints to encode (from watcher validation, spec §10): query-param-only seek; ~1s position-report lag; unreliable client `IsMuted`; ~0.5s mute command round-trip.*

- [ ] **PLG-010** Monotonic estimated playback clock: anchored to latest client position report; pause/seek/stale-state invalidation (§5.3). Unit tests with simulated report cadence.
- [ ] **PLG-011** Mute execution: on clock entering `[startMs − lead, endMs + tail]` of a mute entry → send `Command/Mute` / `Command/Unmute` (ticks = ms × 10,000). Track plugin-issued mutes as ground truth (`mutedByUs`); never unmute user-initiated mutes; reconcile on stop.
- [ ] **PLG-012** Mute test matrix on unmodified Moonfin: word-level muting accuracy, audible leakage, manual volume change mid-mute, audio passthrough, user-already-muted, pause/resume mid-mute, disconnect mid-mute. Record measured thresholds (gate evidence).
- [ ] **PLG-013** Skip execution: seek via **query-param** `Playing/Seek?seekPositionTicks=` to `endMs + landing`; per-session fired-segments set to prevent seek loops; re-arm if user deliberately seeks backward into a pending segment.
- [ ] **PLG-014** Skip test matrix on Moonfin: seek accuracy (landing offset), seek during buffering, concurrent sessions, seek ignored/error handling, repeated-seek suppression.
- [ ] **PLG-015** Overlap/compilation engine: merge overlapping annotations → normalized playback plan; **skip precedence over mute**; apply category toggles, severity floor, action overrides (§3.1, §4). Pure unit-testable service.
- [ ] **PLG-016** Scene clustering: merge same-category skips with gap ≤ `clusterSkipGapMs` (default 60s, user-adjustable) into single skip blocks *after* preference filtering (§4).
- [ ] **PLG-017** **Phase 1 GATE review:** demo on Moonfin (macOS + Fire TV), record vs. thresholds; go/no-go decision + doc. If mute enforcement unreliable → investigate upstream Moonfin/Jellyfin auto-mute segments (§5.3) before any distribution.

## Epic PLG-2 — Edition Matching & Item Resolution (P1)

- [ ] **PLG-020** Item → work resolution via Jellyfin `ProviderIds` (Tmdb/Imdb); title+year as logged low-confidence fallback only.
- [ ] **PLG-021** v1 matching predicate: confirmed = TMDB id match AND |runtime diff| ≤ 60s (± edition label when both declare). Anything else = unconfirmed → report-only until user accepts binding (§3.3).
- [ ] **PLG-022** Edition metadata capture: local runtime, edition hints; persist filter↔media-source binding; revalidate on file/edition change.
- [ ] **PLG-023** Audio-track language binding: resolve session audio language; on unknown/mismatched track, degrade `language`-category mutes to report-only; visual skips unaffected (§3.3).
- [ ] **PLG-024** Manual binding UI: when unconfirmed match, plugin surfaces "accept this filter for this file?" prompt + list of available revisions.

## Epic PLG-3 — Preferences & Modes (P1)

- [ ] **PLG-030** Per-Jellyfin-user preferences (§4 document shape): per-user storage with server defaults; config UI in plugin settings.
- [ ] **PLG-031** Modes: `enforce`, `report-only` (log what would have fired, act on nothing); `notify` only if client capability exists — probe and document.
- [ ] **PLG-032** Category toggles + severity floor + action overrides enforcement in the compile engine (with PLG-015 tests).
- [ ] **PLG-033** Coverage/limitation surfacing: when a category is `notAnalyzed`/`partial` in the selected revision, show it in plugin status — never claim filtering succeeded (§4, §7).
- [ ] **PLG-034** Padding/clamping: clamp all padding to runtime; apply sanity caps after clustering + overrides; cumulative skip cap 30% hard / 15% warning; cumulative mute cap 30% (configurable).

## Epic PLG-4 — Cache, Resilience & Lifecycle (P1)

- [ ] **PLG-040** On-disk filter cache keyed by revision id; registry unreachable → play with last-known cached filters, surface "stale" status (§5.2).
- [ ] **PLG-041** Revision update handling: never swap an active session's filter; apply approved updates at next playback start (§3.5).
- [ ] **PLG-042** Session state lifecycle: per-session state machine, cancellation of pending actions on stop/seek/session change, reconciliation of plugin-owned mutes on disable/unload.
- [ ] **PLG-043** Library discovery: scheduled-task scan of selected libraries; maintain item inventory for batch matching (no auto-upload — §7).

## Epic PLG-5 — Studio & Registry Clients (P2 — Phase 2/3)

- [ ] **PLG-050** Registry client abstraction + `GET /matches` bounded-batch lookup; **disclosure + opt-out**: registry queries reveal requested work ids — implement private/local-only mode (§5.2).
- [ ] **PLG-051** Scoped device token auth (read + publish scopes, revocable); token storage in plugin config.
- [ ] **PLG-052** Studio client: submit generation jobs, poll status, fetch/approve drafts (`/api/studio/v1` §6.3); item marked "uncovered" when no Studio configured.
- [ ] **PLG-053** Publication flow: local draft → explicit user approval → POST revision to registry; store returned revision identity locally (§6.1).
- [ ] **PLG-054** ETag/conditional fetch of revisions; revocation freshness handling (revoked = deselect when known; surface stale status).
- [ ] **PLG-055** Reports from the plugin: "this skip was wrong / missed content" one-click report tied to revision id (§7, §8).

## Epic PLG-6 — Watcher Migration & Cutover (P2)

- [ ] **PLG-060** Export existing app filters (filtersJson) → schema v1 documents + edition revalidation script (spec §9 migration).
- [ ] **PLG-061** Watcher/plugin mutual exclusion: plugin enabled for a session → app watcher stands down (feature flag or detection); never double-execute.
- [ ] **PLG-062** Cutover doc: runbook for switching Angelfin's live setup from watcher to plugin; rollback path (watcher re-enable).

## Epic PLG-7 — Distribution & Docs (P3 — Phase 4)

- [ ] **PLG-070** Plugin packaging + custom Jellyfin plugin repository manifest; GitHub releases CI (§11: repo first, official catalog later).
- [ ] **PLG-071** Consumer setup guide: install → point at Community registry (or self-hosted) → token → per-user prefs. Target: <5 min, no Studio.
- [ ] **PLG-072** Contributor guide: Studio setup, draft review, publication flow, licensing (CC-BY-4.0 draft default).
- [ ] **PLG-073** Opt-in telemetry hook for install/active-session metrics (spec §1) — default OFF, documented.
- [ ] **PLG-074** TV episodes: schema already extensible (`mediaType`) — identity per series/season/episode; defer until movies prove out (§11).

---

## Cross-cutting / definition-of-done (all tickets)

- Every executed action is validated behaviorally, not just API-2xx (§5.3).
- No secrets, credentials, or local paths in filter documents or logs.
- Schema validation shared with TS side — fixtures in both C# and Zod (§3.2).
- Unknown optional fields ignored; unknown schema majors rejected.

## Immediate next action

**PLG-001 + PLG-004** (skeleton + session events) — unblocks everything and answers the "can a C# plugin even see sessions reliably" question before any playback code.
