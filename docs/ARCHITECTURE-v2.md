# AngelFin Platform Architecture & Specification

> **Status:** DRAFT — for review  
> **Version:** 0.2 (2026-11-28)  
> **Supersedes:** v0.1 (2026-11-27)  
> **Architecture decision:** three deployable products — Plugin, Studio, Community.  
> **Review checklist:** §12

---

## 1. Vision & Product Thesis

AngelFin is an open, community-powered content-filtering platform for personal media servers. Users watch media they already have through Jellyfin, with machine- or community-authored filters that mute profanity and sexual dialogue or skip unwanted visual content.

Filtering has three separable jobs:

1. **Execution — AngelFin Plugin:** the primary product, installed in Jellyfin. Owns library discovery, filter matching, local caching, preferences, playback orchestration and generation requests.
2. **Authoring — AngelFin Studio:** an optional self-hosted Docker application containing the existing Next.js editor and analysis engine. Creates, reviews and corrects filters using local media inputs and optional AI services.
3. **Distribution — AngelFin Community:** a hosted Next.js application and PostgreSQL registry for searching, retrieving, saving, publishing, reviewing and versioning filter metadata. No access to users' Jellyfin servers is required.

The portable AngelFin Filter document (§3) connects all three. Most users need only the plugin; contributors optionally install Studio. The hosted community does not perform inference or playback enforcement in v1.

### Non-goals (v1)

- Modifying or re-encoding media files; playback actions are mute and seek.
- Hosting movies, subtitles, audio or Trickplay images in Community.
- Mandatory GPUs, AI subscriptions, accounts for public reads, or Studio installations for consumers.
- Maintaining a Moonfin fork or promising support for every Jellyfin client.
- Plex/Emby, hosted inference, payments and registry federation. Preserve extensibility without building these now.

### Success metrics (proposed)

- Usable, edition-compatible filter coverage for the top 1,000 popular movies, by content category.
- Plugin installs and weekly active filtering sessions (only with opt-in telemetry).
- Community reuse rate, author-to-consumer ratio and percentage of downloads of verified revisions.
- Missed content, false skips/mutes, timing error and unsupported-client rates; measure locally and through voluntary reports.

---

## 2. Roles & Users

| Role | What they do | Requirements |
|---|---|---|
| Consumer | Discover, download and execute community filters | Jellyfin + Plugin; no Studio or AI required |
| Automated author | Generate filters from local subtitles and Trickplay | Plugin + Studio; optional AI endpoint |
| Subtitle-only author | Generate language/dialogue filters from a local SRT | Studio; Jellyfin optional for standalone import |
| Manual author | Create or correct timestamps in a timeline editor | Studio; no AI required |
| Contributor | Review and explicitly publish filter metadata | Studio/Plugin + Community account |
| Curator/moderator | Review revisions, resolve reports, verify or revoke filters | Community moderation UI |

Browsing and playback should be free and near-zero-config. Private filters remain local unless deliberately published. Community accounts may save favorites and pin revisions without exposing a user's entire media library.

---

## 3. AngelFin Filter Document (schema v1, proposed)

One portable JSON contract. A logical filter has a stable identity; each published revision is immutable. Local drafts can be edited and exported without a Community account. Example values are illustrative, not verified movie data.

```jsonc
{
  "schemaVersion": 1,
  "filterId": "flt_01HQ...",
  "revisionId": "rev_01HR...",       // assigned on publication
  "revision": 1,
  "supersedes": null,
  "work": {
    "tmdbId": 1316092,
    "imdbId": "tt32897959",
    "title": "Wuthering Heights",
    "year": 2026,
    "mediaType": "movie"
  },
  "edition": {
    "name": "theatrical",
    "runtimeMs": 7200000,
    "frameRate": 23.976,
    "audioLanguage": "en",
    "subtitleFingerprint": null,
    "timelineFingerprint": null
  },
  "coverage": {
    "language": "notAnalyzed",
    "sexNudity": "partial",
    "violence": "notAnalyzed",
    "substances": "notAnalyzed",
    "misc": "notAnalyzed"
  },
  "entries": [
    {
      "startMs": 5273000,
      "endMs": 5310000,
      "recommendedAction": "skip",
      "category": "sexNudity",
      "subcategory": "nudity-brief",
      "severity": 3,
      "label": "Brief nudity",
      "provenance": {
        "source": "vision-sweep",
        "confidence": 0.80,
        "reviewed": false
      }
    }
  ],
  "meta": {
    "label": "Family-friendly (strict)",
    "description": "Illustrative partial visual scan",
    "language": "en",
    "author": { "userId": "usr_...", "displayName": "chris" },
    "license": "CC-BY-4.0",
    "generatedBy": {
      "pipeline": "angelfin-llm-vision",
      "model": "configured-model",
      "generatedAt": "2026-11-27T12:00:00Z"
    },
    "counts": { "mute": 0, "skip": 1 }
  }
}
```

### 3.1 Action semantics

- `mute`: video continues; audio is inaudible from `startMs − lead` to `endMs + tail` on a compatible client.
- `skip`: seek forward just before `startMs` to `endMs + landing`.
- `recommendedAction` describes the suggested treatment, not a mandatory user policy. Default: profanity and sexual dialogue mute; sexual activity, nudity and graphic violence skip. Users can override by category/subcategory or disable categories.
- Lead/tail, fade, landing, clustering, review mode and severity thresholds are local preferences, not published timing data. Fades are optional and require client capability; not a v1 contract requirement.
- Store atomic content annotations, including overlapping categories. Compile a normalized playback plan after applying preferences; skip takes precedence over mute during the skipped interval.

### 3.2 Validation rules

Registry, Studio and Plugin validate against a shared JSON Schema with cross-language test fixtures (TypeScript/Zod and C#). Reject unsupported schema versions, unknown required action/category values and invalid timestamps. Ignore unknown optional fields.

- Integer millisecond offsets on the media playback timeline; start inclusive, end exclusive.
- `0 <= startMs < endMs <= edition.runtimeMs`; maximum single interval 600,000 ms by default (§7).
- Sort entries by start time; allow overlapping raw annotations, normalize execution intervals.
- Severity is 1–5; machine confidence, when present, is 0–1 and is not a calibrated probability unless validated.
- Counts recomputed on publication. Registry derives author identity, revision metadata and verification status rather than trusting uploaded claims.
- Published revision content is immutable; a digest of canonical JSON can support integrity checks (canonicalization must be specified before implementation).

### 3.3 Media identity and edition matching

A TMDB/IMDb ID identifies a work, not a particular timeline. Theatrical, extended, international and differently paced releases may have incompatible timestamps. Multiple encodes can share an edition if their timelines match.

- Require runtime for publication and matching; preserve optional edition labels, frame rate, audio language and versioned fingerprints.
- Resolve work via Jellyfin ProviderIds; title/year is a discovery fallback only.
- Compare local runtime, edition hints and available fingerprints before applying filters. Runtime alone is insufficient to prove an exact match.
- **v1 matching predicate (ship with schema validation):** a match is *confirmed* when the TMDB id matches AND local runtime is within ±60s of the edition's declared `runtimeMs` (and edition label matches, if both declare one). Any other case is *unconfirmed* → enforce only after the user explicitly accepts the binding; otherwise report-only. Fingerprint matching extends but never replaces this predicate.
- Distinguish confirmed compatible, probable/unconfirmed and incompatible matches. Require local confirmation or stronger evidence before enforcing an unconfirmed match; otherwise offer report-only mode or local generation.
- Bind dialogue filters to the relevant audio language/track; subtitle language alone does not establish spoken-language compatibility. At playback, revalidate the binding when the audio track changes (or the session's track is discovered): if the active track's language is unknown or differs from the filter's `audioLanguage`, degrade `language`-category mutes for that session to report-only rather than muting wrong-track dialogue. Skips for visual categories are unaffected (they are track-independent for a given edition).
- Cache the selected revision and local media-source binding. Revalidate when a file/edition or audio track changes.
- Defer automatic offset correction, subtitle alignment and perceptual fingerprint matching until after the initial proof of concept. Fingerprint formats and tolerances remain open design decisions.

### 3.4 Coverage and provenance

Coverage per category: `notAnalyzed`, `partial`, or `complete` (the declared analysis scope, not a guarantee of detection). Record method, sampling interval and analysis limitations in provenance as available. A 10-second visual sweep can miss short scenes; zero detections do not establish that a movie is safe.

Sources: `wordlist`, `llm`, `vision-confirm`, `vision-sweep`, `manual`, `imported`. Keep generation method, entry review, full-timeline review, edition match and moderator verification separate. Verification is revision-specific. Human review can outperform automated generation; do not rank filters solely by pipeline type.

### 3.5 Revisions and composition

Stable `filterId`, immutable `revisionId`, monotonically increasing revision and optional `supersedes`. Support explicit revision pins, rollback, revocation and conditional fetch (ETag). Do not silently replace an active session's filter; apply approved updates at the next playback start. One selected filter per media source in v1; allow future composition without losing provenance.

---

## 4. Filter Preferences Document (Plugin-side)

Per Jellyfin user, with server defaults. Proposed starting values, subject to Moonfin timing tests:

```jsonc
{
  "muteLeadMs": 1500,
  "muteTailMs": 200,
  "skipLeadMs": 800,
  "skipLandingMs": 500,
  "clusterSkipGapMs": 60000,
  "categories": {
    "language": true, "sexNudity": true, "violence": true,
    "substances": false, "misc": true
  },
  "actionOverrides": {},
  "minSeverity": 1,
  "onlyReviewed": false,
  "mode": "enforce"
}
```

Modes: `enforce`, `notify` (if supported), `report-only`. Clamp padding to runtime and apply limits after clustering and overrides. Clustering default: 60s gap (the value validated live on Wuthering Heights across 15s/30s/60s experiments; it is a user preference and remains adjustable per-user in the plugin). Never unmute a user who was already muted where state is observable. Provide a clear local status when a category lacks coverage or a client cannot enforce an action. Do not silently claim filtering succeeded.

---

## 5. System Architecture

```mermaid
flowchart TD
    C[AngelFin Community - hosted Next.js + PostgreSQL]
    subgraph Local[User-controlled environment]
      P[AngelFin Plugin - C# inside Jellyfin]
      S[AngelFin Studio - optional Docker container]
      M[Local media / subtitles / Trickplay]
      A[Optional AI endpoint - local GPU or configured provider]
      J[Jellyfin playback client - Moonfin first]
      P <-->|Local authenticated API: jobs and filters| S
      P -->|Jellyfin APIs| M
      S -->|Scoped input retrieval| M
      S <-->|Inference| A
      P -->|Session commands / segments| J
    end
    P <-->|HTTPS: filter metadata only| C
    S -->|Reviewed draft to Plugin for publication| P
```

### 5.1 Deployable products

| Product | Technology / location | Responsibilities |
|---|---|---|
| AngelFin Plugin | C#/.NET, inside Jellyfin | Library events, edition matching, Community client, local cache, user preferences, generation orchestration, publishing and playback enforcement |
| AngelFin Studio | Existing Next.js UI + analysis worker, optional Docker deployment | Subtitle/vision analysis, job queue, manual authoring, timeline review, draft validation and export |
| AngelFin Community | Hosted Next.js + PostgreSQL | Public catalog, search/download, account favorites, immutable revisions, publication, moderation and reports |

Suggested logical code boundaries: `angelfin-plugin`, `angelfin-studio`, `angelfin-community` and a shared schema directory/package. A monorepo or separate repositories are both acceptable; avoid premature code duplication. Studio editor and worker ship as one deployable product initially, even if internally separate processes are needed.

### 5.2 Plugin as control plane

- Discover newly added/updated items and scan selected libraries via Jellyfin scheduled tasks.
- Search Community in bounded batches before generating anything; disclose that queries reveal requested work identifiers to the registry. Provide opt-out and private/local-only mode.
- Match a compatible revision, fetch/cache locally and bind it to the media source.
- If no acceptable filter exists, queue a Studio job only when enabled. Otherwise mark the item as uncovered; playback must not be described as filtered.
- Store private filters and local preferences; expose generation/review links and explicit publication controls.
- Serve as the playback coordinator. No AI inference or long-running heavy analysis inside Jellyfin.
- Consumers require no Studio, GPU or Community write token. A registry outage does not prevent use of valid cached filters; report stale status.

### 5.3 Plugin playback model (v1)

Moonfin is the first validation target, using an unmodified client. Other clients are supported only after capability testing. The current Node watcher is a migration fallback, not a second simultaneous executor.

- Subscribe to Jellyfin playback start/progress/stop events and available pause/seek state. Resolve the selected media source, filter revision and user preferences before enforcement.
- Playback reports may be infrequent. Maintain a monotonic estimated playback clock anchored to the latest client position, schedule commands between reports, and reconcile on fresh events. Stop extrapolation on pause, known buffering, stale or unreliable state; invalidate timers on seeks, session changes and disconnects.
- Mute via supported session Mute/Unmute commands, preserving user mute state when observable. Port the existing watcher's `mutedByUs` / `userWasMuted` behavior and handle manual volume changes, passthrough and unsupported controls. Do not assume command acceptance proves audible muting.
- Skip via supported SeekTo commands or native Media Segments where appropriate. Track pending seeks and acknowledgments; avoid repeated seek loops, and rearm appropriately if a user deliberately seeks backward. Do not execute native skip and remote skip for the same interval.
- Compile normalized intervals with skip precedence, handle overlapping mutes, and cancel pending actions at session end. Reconcile plugin-owned mute on stop/disable where possible.
- Validate actual audio/video behavior, not only API success, against pause, seek, resume, buffering, disconnect, concurrent users and audio passthrough scenarios.
- If reliable remote muting cannot be achieved, expose the limitation and pursue a generic upstream auto-mute segment capability in Jellyfin/Moonfin. Do not require a fork or automatically substitute skip for mute without user consent.

### 5.4 Deployment and connectivity

Studio can run on the Jellyfin host, NAS, a separate CPU machine or a GPU server (e.g., DGX Spark). Plugin and Studio communicate over a private authenticated REST API. Studio accesses only required subtitle/Trickplay inputs via a constrained local integration or explicitly configured read-only paths; avoid blanket filesystem mounts and public exposure of Jellyfin credentials.

Studio can call local inference (Ollama/vLLM or another compatible endpoint) or an explicitly configured external model API. External inference may transmit subtitles/images to that provider; require separate consent and disclose the provider/data flow. No such inputs are sent to Community. Secrets stay local, never in filters or job logs.

---

## 6. Authoring & Generation (Studio)

| Path | Inputs | Analysis | Output |
|---|---|---|---|
| A. Full pipeline | Jellyfin item, subtitles, Trickplay | Wordlist, optional LLM, vision confirmation and sweep | Local draft with declared coverage |
| B. Subtitle-only | Local SRT/SDH | Wordlist and optional contextual LLM | Language/dialogue draft; visual coverage not established |
| C. Manual | Human timestamps | Human review | Local draft |
| D. Import | Existing JSON | Validation and edition checks | Local draft |

All paths use the existing timeline editor for review, corrections, preview and publication approval. A draft can remain private indefinitely. Community verification is distinct from author review.

### 6.1 Generation workflow

1. Plugin discovers an item and searches for compatible community metadata.
2. If absent/insufficient, Plugin submits a generation job to configured Studio with local item/media-source reference, edition information and requested categories.
3. Studio acquires authorized local inputs, runs enabled analysis, and records stage progress and coverage.
4. Studio produces a schema-valid draft; contributor reviews and edits it using the local timeline UI.
5. Plugin imports the draft into its local cache, binds it to the edition, and uses it for playback after local approval.
6. Contributor optionally approves publication; Plugin submits only the filter document to Community with a scoped token. Returned revision identity is stored locally.

Basic profanity analysis should run on CPU without an LLM. Reuse existing TypeScript generation logic and editor rather than rewriting them in C#. Use a persistent simple job queue initially (e.g., a database-backed queue); defer Redis/BullMQ unless load warrants it. Jobs should be resumable, cancellable, and idempotent per media source, requested categories and pipeline configuration. Limit concurrency to avoid degrading playback.

### 6.2 Visual analysis and Trickplay

- Reuse Jellyfin-generated Trickplay sprite sheets when available. Split locally according to actual tile dimensions, interval and thumbnail count; do not assume default settings.
- Default proposed visual scope: PG-13, R, NC-17 and unrated/unknown movies; optional PG scanning. Ratings are imperfect hints, not safety guarantees; allow overrides. Profanity scanning can run across all ratings.
- Existing 10-second thumbnails are useful for initial sweeps, but may miss brief content. Prefer configurable denser sampling for generation where justified; use local temporary frame extraction if supported and necessary, then delete temporary inputs. No need to regenerate an entire library solely for AngelFin.
- Combine subtitle context with lightweight visual classification and optional vision-model review. Refine candidate boundaries when denser inputs are available. Subtitle gaps are weak evidence, not proof of visual content.
- Keep all Trickplay images local; no frame contribution endpoints or central image repository in v1. Record sampling limitations rather than claiming complete detection.

### 6.3 Proposed private Studio API

Base `/api/studio/v1`; authenticated local service-to-service access. Endpoint names are design proposals, not implemented contracts.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Readiness and supported pipelines |
| POST | `/jobs` | Submit idempotent generation request |
| GET | `/jobs/{jobId}` | State, progress, errors and resulting draft ID |
| POST | `/jobs/{jobId}/cancel` | Cancel queued/running job |
| GET | `/drafts/{draftId}` | Retrieve validated local draft |
| PUT | `/drafts/{draftId}` | Save reviewed edits with optimistic concurrency |
| POST | `/drafts/{draftId}/approve` | Mark draft ready for Plugin import |

Use queued/running/review-ready/failed/cancelled states. Protect editor access with local authentication. Plugin can poll status or use authenticated callbacks later; no Community connectivity is needed to generate private filters.

---

## 7. Trust, Safety & Abuse Model

Filters are playback-control data; treat them as untrusted input.

- Enforce schema and sanity limits independently at Studio, Community and Plugin. Max single entry 10 minutes; proposed 15% cumulative skip warning and 30% hard default cap; enforce a configurable cumulative mute cap (initial proposal 30%). Count union durations after padding/clustering, not double-counted annotations.
- Clamp to local runtime; only forward automatic seeks. Invalid or incompatible filters are quarantined, not executed.
- Publish only after explicit consent. No automatic uploads of library inventories, media, raw subtitles, audio, frames, credentials or local paths. Labels should describe content, not reproduce dialogue.
- Moderators verify individual immutable revisions. Support reports for false positives, missed content, edition mismatch and timing errors; maintain revocation and rollback. Revoked revisions must not be selected when revocation is known; cached offline status may be stale and must be surfaced.
- Separate provenance, entry review, whole-timeline review, match confidence and coverage. Model confidence alone is not a trust guarantee.
- Use scoped revocable tokens, TLS for Community, authenticated private Studio access, payload limits, rate limits, audit logs and safe rendering of user-supplied metadata. No executable code or arbitrary URLs in filter documents.
- Provide local report-only mode and visible enforcement capability/coverage status. No guarantee of objectionable-content-free playback, particularly on unsupported clients or incompletely analyzed editions.
- Default to metadata-only Community storage. Contributor terms, licensing and privacy policy need review before public launch; owning a movie does not by itself authorize distribution of its frames.

---

## 8. Community Registry API (v1)

Base `/api/registry/v1`. Hosted Community is the default registry; a compatible self-hosted registry is optional later. Public reads may be anonymous/rate-limited. Writes require authenticated accounts or scoped device tokens. Token scopes separate publish, report and account operations; tokens are revocable.

| Method | Path | Purpose |
|---|---|---|
| GET | `/filters?tmdbId=&imdbId=&q=&category=&verified=` | Search metadata and edition summaries |
| POST | `/matches` | Bounded batch lookup of work IDs and optional edition hints |
| GET | `/filters/{filterId}` | Logical filter metadata / current revision pointer |
| GET | `/filters/{filterId}/latest` | Latest non-revoked published revision pointer |
| GET | `/filters/{filterId}/revisions/{revisionId}` | Immutable filter document (ETag) |
| POST | `/filters` | Publish a reviewed initial revision |
| POST | `/filters/{filterId}/revisions` | Publish a new immutable revision (authorized author/editor) |
| POST | `/filters/{filterId}/report` | Report issue tied to a specific revision |
| GET | `/movies/{tmdbId}` | Work record and available filter/edition summaries |
| GET | `/me/saved-filters` | Account favorites / pinned revisions |
| PUT | `/me/saved-filters/{filterId}` | Save or pin a filter |
| DELETE | `/me/saved-filters/{filterId}` | Remove saved filter |

Moderator endpoints for verification/revocation are internal or privileged. No `/frames` or subtitle upload endpoints. Registry never calls users' Jellyfin servers. Drafts are local by default; no hosted draft generation in v1. Define pagination, request size limits, error format, idempotency, token lifecycle and revocation freshness before publishing the API contract.

---

## 9. Deployment, Storage & Product Model

| Concern | Plugin-only consumer | Plugin + Studio contributor | Hosted Community |
|---|---|---|---|
| Install | Jellyfin plugin catalog/repository | Plugin plus optional Docker deployment | Managed web service |
| Media access | Local Jellyfin | Authorized local inputs | None |
| Generation | None required | CPU/GPU or configured AI provider | None in v1 |
| Storage | Cached filters, local bindings/preferences | Drafts, queue, temporary inputs | PostgreSQL metadata/revisions/accounts |
| Execution | Plugin + compatible client | Same | None |
| Auth | Jellyfin users; optional registry token | Local Studio auth + optional write token | Community accounts and scoped device tokens |
| Cost model | Free | User-provided compute/API costs | Free search/download/contribution proposed |

At an illustrative 50 KB per published revision, 100,000 revisions consume ~5 GB raw JSON before database indexes/backups. Community can start with Next.js and PostgreSQL; no hosted GPUs or media object storage are required.

Migration: preserve existing app and watcher as a working release. Reuse the current Next.js timeline and generation code in Studio, extract registry/catalog functionality into Community, and port only control-plane/execution functions into the C# Plugin. Use feature flags or separate deployment entrypoints during transition. Disable the watcher once the plugin is enabled for a session. Existing filters require migration and edition revalidation; do not promise a non-breaking automatic conversion without testing.

Potential later features: hosted inference (separate service, privacy/legal review), optional self-hosted registry, paid generation credits, TV episodes and other media servers. No payment or federation infrastructure required now.

---

## 10. Roadmap (proposed)

**Phase 0 — Stabilize and benchmark existing app**
- [ ] Tag working release of app + watcher; document current data format and `resolveAction` behavior.
- [ ] Establish annotated test movies and multiple editions; capture missed content, false actions and actual timing.
- [ ] Benchmark existing mute lead/tail settings; retain 1500 ms lead as a starting point only.

**Phase 1 — Plugin proof of concept (highest technical risk)**

Known constraints carried over from the watcher validation (2026-11-25/27, Moonfin on macOS/Android TV — treat as test-plan inputs, not open questions):
- Remote Mute/Unmute: works, ~0.5s state change.
- Remote Seek: ONLY the query-param form (`POST /Sessions/{id}/Playing/Seek?seekPositionTicks=N`) executes; the JSON-body form returns 204 and is silently ignored.
- Dominant timing error is position-report lag (~1s on Moonfin); mute lead of 1500ms covers it.
- Moonfin's reported `IsMuted` state is not fully reliable — track plugin-issued mutes as ground truth (the watcher's `mutedByUs` pattern), never trust session state alone.

- [ ] C# plugin skeleton, manifest, configuration and local JSON import; minimal provisional filter contract.
- [ ] Validate Mute/Unmute and SeekTo with unmodified Moonfin; measure audible leakage, excess muting and seek accuracy.
- [ ] Implement clock reconciliation, per-session state, cancellation and user mute preservation.
- [ ] Test unsupported capability behavior, pause/seek/buffering/passthrough, concurrency and recovery.
- [ ] Gate: demonstrate acceptable playback behavior on the target client before committing to broad public distribution; agree measurable thresholds using test results. If unmet, investigate upstream support.

**Phase 2 — Portable schema and Plugin control plane**
- [ ] Shared JSON Schema + TS/C# fixtures, edition matching, coverage, revisions, validation.
- [ ] Export/import existing filters; confirm editions and preserve provenance.
- [ ] Library discovery, cache, local preferences, report-only mode and registry client abstraction.

**Phase 3 — AngelFin Studio**
- [ ] Package existing Next.js editor and analysis logic as optional local Docker deployment.
- [ ] Private authenticated generation API, persistent job queue and review/import workflow.
- [ ] Reuse local Trickplay, configurable ratings/sampling, optional inference endpoints.
- [ ] Verify consumer playback works with Studio stopped and no GPU.

**Phase 4 — AngelFin Community**
- [ ] Registry API, PostgreSQL persistence, search/catalog, revisions and compatibility summaries.
- [ ] Accounts, favorites/pins, scoped tokens, publish workflow, moderation, reports and revocation.
- [ ] Test end-to-end contributor publication and separate consumer download without sharing media.
- [ ] Public plugin distribution via custom Jellyfin repository/GitHub releases initially; consider official catalog later.

**Phase 5 — Expansion (demand-driven)**
- [ ] Additional clients, episode support, stronger timeline fingerprinting and filter composition.
- [ ] Evaluate hosted generation or alternative registries only after adoption and legal/privacy review.

---

## 11. Open Questions & Proposed Decisions

| Question | Proposed direction / remaining work |
|---|---|
| Dialogue policy | Mute profanity and sexual/crude dialogue by default; local overrides. |
| Engine placement | Optional Studio container in user-controlled environment; not inside Jellyfin or Community. |
| Media contributions | Publish metadata only; remove hosted Trickplay sharing. |
| Playback support | Moonfin first, validate before declaring other clients supported. |
| Edition matching | Mandatory runtime; define fingerprint algorithm, compatibility tolerances and confirmation UI. |
| Episodes | Keep schema extensible; implement series/season/episode identity later. |
| Composition | One active filter per source in v1; preserve overlapping annotations for future composition. |
| Federation | Defer. |
| Reporting | Authenticated account or scoped device token initially. |
| License | CC-BY-4.0 retained as draft default; consider CC0 for simpler metadata reuse and obtain legal review. |
| Distribution | Custom Jellyfin repository/GitHub first; official catalog later. |
| Timing and safety limits | Proposed defaults only; benchmark before finalizing. |
| Repository layout | Logical component separation agreed; monorepo versus separate repos not yet decided. |

---

## 12. Review Checklist

- [ ] Confirm Plugin is primary product; Studio optional authoring tool; Community metadata-only registry.
- [ ] Confirm no hosted frame/subtitle storage and no hosted inference in v1.
- [ ] Validate unmodified Moonfin playback feasibility and decide acceptable timing/error thresholds.
- [ ] Approve schema: edition identity, coverage, recommended actions, overlap handling and immutable revisions.
- [ ] Finalize local Studio authentication/input access and external AI consent policy.
- [ ] Approve preferences, cumulative limits, revocation and offline behavior.
- [ ] Confirm licensing, repository layout and contributor terms before public publication.
- [ ] Approve revised roadmap: playback proof of concept before registry investment.

### Revision history

- **v0.2.1:** Review amendments — clustering default restored to 60s (validated live; user-adjustable in plugin preferences); Phase 1 test plan now cites known Moonfin constraints (query-param-only seek, ~1s position lag, unreliable IsMuted reporting); v1 edition-matching predicate defined (TMDB id + runtime ±60s = confirmed, else user-confirmed or report-only); audio-track language binding specified for dialogue mutes.
- **v0.2:** Three deployable products; local Studio authoring; metadata-only Community; Plugin control plane; edition-aware schema; revised trust, API and roadmap. Incorporates architecture discussion and review recommendations as draft design choices, not implemented or benchmarked capabilities.
- **v0.1:** Initial two-component web platform/plugin split, including proposed hosted generation and frame contribution.
