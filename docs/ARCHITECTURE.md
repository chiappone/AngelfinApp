# Angelfin Platform Architecture & Specification

> **Status:** DRAFT — for review
> **Version:** 0.1 (2026-11-27)
> **Author:** Chris + Hermes (architecture session)
> **Supersedes:** none — first formal architecture doc
> **Review checklist:** see §10

---

## 1. Vision & Product Thesis

Angelfin is a **content-filtering platform** for personal media servers: users get machine- and community-authored content filters (mute profanity, skip sex/violence scenes) that play back through Jellyfin.

**Product thesis:** filtering has three separable jobs, and separating them is what makes a community possible:

1. **Authoring** — creating filter data (automated pipelines + human review/editing)
2. **Distribution** — a registry where filters are published, discovered, and trusted
3. **Execution** — enforcing filters at playback, inside the user's own Jellyfin server

Today's Angelfin app does all three in one self-hosted Next.js app with an in-process watcher. The target architecture splits 1+2 into the **Angelfin web platform** (self-hostable, optionally hosted) and 3 into a **Jellyfin server plugin**. One artifact connects them: the **Angelfin Filter document** (§3).

**Non-goals (v1):**
- Modifying or re-encoding media files. Angelfin only mutes/seeks at playback.
- Hosting or touching user media. Only metadata and derived trickplay sheets.
- Non-Jellyfin players (Plex/Emby) — same schema applies later; do not block on it.

**Success metrics (proposal):**
- Filter coverage: # of popular movies (top 1,000 IMDb) with a usable filter
- Plugin installs & weekly-active filtering sessions
- Author→consumer ratio; % of downloads on `verified` filters
- False-skip/false-mute reports per 100 sessions (quality signal)

---

## 2. Roles & Users

| Role | What they do | What they need |
|---|---|---|
| **Consumer** | Installs plugin, enables filters for their library/users | Jellyfin + plugin + Angelfin account (or self-hosted registry) |
| **Author (automated)** | Generates filters via Angelfin pipelines against their library | Self-hosted Angelfin + Jellyfin with trickplay, or hosted generation (§6) |
| **Author (subtitle-only)** | Uploads an SRT, gets a filter back | Just a browser |
| **Author (manual)** | Hand-writes/edits filter entries from any player | Just a browser |
| **Contributor** | Uploads trickplay sheets for movies they own | Plugin or companion script + their media |
| **Curator/Mod** | Reviews, verifies, deprecates community filters | Hosted moderation UI |

**Audience split (design implication):** consumers vastly outnumber authors. Browsing + executing must be free and near-zero-config. Authoring can cost more effort/money.

---

## 3. The Angelfin Filter Document (schema v1)

The single contract between authoring and execution. JSON, immutable once published (new versions = new documents).

```jsonc
{
  "schemaVersion": 1,                  // required; execution MUST reject unknown major versions
  "id": "flt_01HQ...",                 // ULID, assigned by registry
  "work": {                            // what this filter applies to
    "tmdbId": 1316092,
    "imdbId": "tt32897959",
    "title": "Wuthering Heights",
    "year": 2026,
    "mediaType": "movie",              // v1: movie only; episodes are per-file later
    // v1.1 consideration: runtimeMinutes for sanity checks
  },
  "entries": [                         // sorted by startMs; MUST NOT overlap within same action class
    {
      "startMs": 5273000,
      "endMs": 5310000,                // MUST be > startMs; duration sanity: see §7 limits
      "action": "skip",                // "mute" | "skip" — execution contract, see §3.1
      "category": "sexNudity",         // language | sexNudity | violence | substances | misc
      "subcategory": "nudity-brief",
      "severity": 3,                   // 1–5, informational + user filtering
      "label": "woman bare back in bed",
      "provenance": {                  // how this entry was produced (trust signal)
        "source": "vision-sweep",      // wordlist | llm | vision-confirm | vision-sweep | manual | imported
        "confidence": 0.80,            // 0–1 when machine-produced; absent for manual
        "reviewed": false              // human-confirmed?
      }
    }
  ],
  "meta": {
    "label": "Family-friendly (strict)",
    "description": "…",
    "language": "en",                  // subtitle language used for authoring
    "author": { "userId": "usr_…", "displayName": "chris" },
    "license": "CC-BY-4.0",            // default; registry enforces
    "generatedBy": {                   // absent for fully-manual filters
      "pipeline": "angelfin-llm-vision",
      "model": "GLM-5.3-Flash",
      "generatedAt": "2026-11-27T12:00:00Z"
    },
    "counts": { "mute": 22, "skip": 37 }
  }
}
```

### 3.1 Action semantics (the contract)

- **`mute`** — player keeps playing video; audio inaudible from `startMs − lead` to `endMs + tail`. Lead/tail are *player-side preferences*, not filter data (§4).
- **`skip`** — player seeks from just-before `startMs` to `endMs + landing`. Seek is allowed to be visible; landing offset is *player-side preference*.
- **No `fade` field in v1** (removed vs current internal JSON): audio fade-in/out is a player preference. Internal app may still store `fadeMs`; it is not part of the portable schema.
- **What's content vs preference:** everything in the document above is *content* (any player must honor it identically). Lead times, landing offsets, fades, category-on/off toggles, severity thresholds, review-mode (show-but-flag) are *preferences* owned by the player/plugin/user profile.

### 3.2 Validation rules (registry AND plugin both enforce)

- `startMs >= 0`, `endMs > startMs`, `endMs − startMs <= 600_000` (10 min max single entry; see §7)
- Entries sorted, non-overlapping after normalization
- `schemaVersion` major must match the validator's major
- Unknown fields: **ignored** (forward-compatible), never error
- `counts` must match recomputed counts (or is regenerated on publish)

### 3.3 Scene clustering (was "merge with 60s gap")

Scene-level skipping (merge adjacent same-category skips within a gap tolerance) is a **presentation/execution preference**, not baked into the published document. Rationale: today's 60s tolerance is a taste parameter; a consumer may want fine-grained or aggressive clustering. The registry keeps the *atomic* entries; the plugin/UI offers "cluster skip scenes, gap = Xs" as a playback setting. (The web editor may *preview* clusters.)

---

## 4. Filter Preferences Document (player-side)

Per-user/plugin config, NOT part of the filter:

```jsonc
{
  "muteLeadMs": 1500,          // how early to start muting (default 1500)
  "muteTailMs": 200,
  "skipLeadMs": 800,           // seek trigger before segment start
  "skipLandingMs": 500,        // land past segment end
  "clusterSkipGapMs": 60000,   // scene clustering tolerance (0 = off)
  "categories": { "language": true, "sexNudity": true, "violence": true,
                  "substances": false, "misc": true },
  "minSeverity": 1,            // ignore entries below this severity
  "onlyReviewed": false,       // require provenance.reviewed = true
  "mode": "enforce"            // enforce | notify | report-only
}
```

---

## 5. System Architecture

```
                        ┌──────────────────────────────┐
                        │   ANGELFIN PLATFORM (web)    │
                        │  Next.js (self-host = today, │
                        │  hosted = later, same code)  │
                        │                              │
   Authors ────────────▶│  • Registry API  (§8)        │
   (SRT upload, manual  │  • Catalog UI (browse/search)│
    editor, pipelines)  │  • Generation service        │
                        │    - subtitle pipelines      │
                        │    - LLM + vision workers    │
                        │  • Editor / review UI        │
                        └───────┬──────────────────────┘
                                │ Filter documents (schema v1)
                                ▼
                        ┌──────────────────────────────┐
                        │   JELLYFIN PLUGIN (C#)       │
                        │  • Pulls filters by item     │
                        │  • Watches sessions (events) │
                        │  • Executes mute/skip        │
                        │  • Per-user preferences      │
                        │  • (opt) uploads trickplay   │
                        └───────┬──────────────────────┘
                                ▼
                        Jellyfin server + any client
                        (Moonfin, FireTV, web, …)
```

### 5.1 Components

| Component | Lives in | Notes |
|---|---|---|
| **Registry API** | web app (`/api/registry/*`) | Public, versioned, token-authed for writes (§8) |
| **Catalog UI** | web app | Browse/search by movie, category, quality, verified |
| **Generation service** | web app + background worker container | Job queue; subtitles → wordlist/LLM → vision. Vision stage optional based on frame availability |
| **Editor** | web app | Timeline UI (exists), manual add/edit, cluster preview, publish flow |
| **Jellyfin plugin** | new C# repo | Server-side execution; session-event driven; per-user prefs; registry client |
| **In-app watcher** | web app (self-host only) | Fallback executor when no plugin. Hosted mode: **removed** (execution is plugin-only) |
| **Contributor uploader** | plugin (opt-in) or standalone script | POSTs trickplay sheets for owned items to registry (§6.2) |

### 5.2 Execution: plugin vs watcher

The plugin is the primary executor because it:
- runs server-side → works with **any** client (Moonfin, web, FireTV app)
- integrates with Jellyfin session events (no 300ms polling from a Node process)
- has proper per-user scoping via Jellyfin's user model
- survives Angelfin app restarts/absence (cached filters)

The in-app watcher remains as the self-hosted no-plugin fallback. It is explicitly **not part of hosted mode**.

### 5.3 Plugin execution model (v1)

- Subscribe to Jellyfin `PlaybackStart` / `PlaybackProgress` session events.
- On playback start: resolve item → TMDB/IMDB id → fetch/cached filter document → load preferences for that Jellyfin user.
- Maintain per-session state machine:
  - **Mute:** within `[startMs − lead, endMs + tail]` of any `mute` entry → issue session Mute (never unmute a mute Angelfin didn't issue). Reuse the current watcher's `mutedByUs` / `userWasMuted` logic — this is a port of ~200 lines of TS to C#.
  - **Skip:** when position enters `[startMs − skipLead, …]` of a `skip` entry (or a clustered scene block) → SeekTo `endMs + landing`. Track fired segments per session to avoid seek-lag loops (current watcher's `skippedSegments` pattern).
- Sanity limits (§7) enforced locally even if a filter document violates them (defense in depth).
- Cache: filters cached on disk in plugin data dir; registry unreachable → play with last-known filters (stale-tolerant).

---

## 6. Authoring Paths (v1)

| Path | Inputs | Vision stage | Quality tier | Infra needed by author |
|---|---|---|---|---|
| A. Full pipeline | library item + Jellyfin trickplay + subtitles | ✅ confirm + sweep | 1 (best) | Self-hosted Angelfin + Jellyfin |
| B. Subtitle-only | uploaded SRT (or subtitlecat lookup) | ❌ | 2 | Just a browser (hosted) or self-hosted |
| C. Manual | human timestamps | n/a | 3 (varies) | Just a browser |
| D. Import | existing JSON | as marked | varies | Just a browser |

- All paths funnel into the same **review → publish** flow. Tier is derived from `provenance.source` mix, shown as a badge in the catalog.
- B/C/D authors publish as `[REVIEW]`-bearing entries by default; consumers can set `onlyReviewed: true` to ignore them.

### 6.1 Generation service

- Move generation out of the HTTP request into a **job queue** (BullMQ/Redis or a simple Postgres-backed queue initially; YAGNI on heavier brokers).
- Worker container runs LLM chunk classification (parallel, same as today) and vision passes (DGX endpoint or hosted GPU).
- Per-user quotas: e.g., N generations/day free, credits thereafter (§9).
- Jobs are resumable/idempotent per movie; results land as a **draft filter** for human review before publish.

### 6.2 Frame contribution (hosted vision without hosting media)

- Opt-in plugin/companion setting: "share trickplay sheets for movies I have."
- Registry stores derived sheets only (~3MB/movie at 320px/10s), keyed by TMDB id, deduped by content hash.
- Privacy note: sheet upload reveals library ownership of a title; must be opt-in and documented.

---

## 7. Trust, Safety & Abuse Model

Filters are **executable behavior** (they seek and mute a user's playback). Treat them like code:

- **Sanity limits (enforced at publish AND at execution):**
  - Max single entry duration: 10 min (6 s of credits at 60 fps is not "content")
  - Max total skipped runtime per filter: configurable, default 30% of runtime
  - No negative/zero durations; entries within reported movie runtime only
  - No seeking backward (skip always forward-only)
- **Provenance & confidence surfaced everywhere:** catalog badges (tier, %reviewed), per-entry provenance in editor and plugin UI.
- **Curation:** `verified` flag granted by moderators; user ratings + false-report button ("this skip was wrong") feed back to authors.
- **Plugin-side user controls:** per-category toggles, severity floor, `mode: notify/report-only` (don't act, just log/prove what would have been filtered — critical for trust-building).
- **Rate limits** on registry writes; auth required for publish; anonymous read-only browsing.
- **Content policy:** filters reference timestamps, not hosted content — keep it that way. Registry stores no media.

---

## 8. Registry API (v1)

Base: `/api/registry/v1`. Self-hosted and hosted expose identical surface; the plugin just points at a base URL.

**Auth:** read = open (or optional API key for higher rate limits). Write = `Authorization: Bearer <account token>`. Plugin device tokens are separate long-lived tokens with read+upload scopes only.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/filters?tmdbId=&imdbId=&q=&category=&tier=` | Search/list published filters |
| `GET` | `/filters/{id}` | Full filter document |
| `GET` | `/filters/{id}/latest` | Latest version pointer |
| `POST` | `/filters` | Create draft (auth) |
| `PUT` | `/filters/{id}` | Publish new version (auth; runs validation + sanity) |
| `POST` | `/filters/{id}/report` | False-positive/negative report (auth or anon+rate-limit) |
| `POST` | `/frames/{tmdbId}` | Upload trickplay sheets (contributor token) |
| `GET` | `/frames/{tmdbId}/sheets?quality=320` | Fetch sheets (generation service + workers) |
| `GET` | `/movies/{tmdbId}` | Canonical work record + filter availability summary |

**Filter versioning:** a filter `id` is immutable identity; every publish creates an incrementing `version`. Consumers pin major version of *schema*, always run latest *content* version (or pin explicitly).

**Item resolution (plugin-side):** Jellyfin item → ProviderIds (Tmdb/Imdb) → `/movies/{tmdbId}`. Title+year fallback stays as a last resort (current watcher behavior) but is logged as low-confidence.

---

## 9. Hosted vs Self-Hosted

Same codebase, two deployments (config-driven):

| Concern | Self-hosted (today) | Hosted (future) |
|---|---|---|
| Registry | local DB | central Postgres |
| Generation | local workers, own LLM key | shared workers, credits/subscription |
| Vision frames | user's own Jellyfin trickplay | contributed frames (§6.2) + user's own |
| Execution | plugin **or** in-app watcher | plugin only |
| Auth | local NextAuth (GitHub/Google) | same, plus account/token management UI |
| Payments | none | credits for generation (Stripe or credit packs) — *defer until demand* |

Migration path is non-breaking: the plugin and registry API built for self-hosted work unchanged against hosted. Decide hosting based on actual demand, not upfront.

**Cost model sketch (hosted generation):** per full-pipeline filter ≈ LLM chunks (~$0.01–0.05 self-hosted DGX: ~free) + vision sweep (17 sheets). Hosted on paid inference this is cents-to-a-dollar per movie → credit packs, not subscriptions, fit the hobby audience (user preference: price-sensitive, prefers one-off over recurring).

---

## 10. Roadmap (proposed)

**Phase 0 — Stabilize (now)**
- [ ] Commit current work; tag a working release of the app+watcher
- [ ] Fix `resolveAction` policy decision (dialogue-mute vs scene-skip) — confirm intended behavior
- [ ] Mute lead default → 1500ms (pending user testing)

**Phase 1 — Schema & Registry (unblocks everything)**
- [ ] Define schema v1 (§3) as code: TS types + zod validation shared by app
- [ ] Registry API v1 (§8) in current app (self-hosted registry first)
- [ ] Editor: publish flow producing versioned, validated documents
- [ ] Backfill: export existing DB filters into registry documents

**Phase 2 — Plugin (execution)**
- [ ] C# plugin skeleton: manifest, settings page (registry URL + device token)
- [ ] Item resolution + filter fetch/cache
- [ ] Mute execution (port watcher logic) — test vs Moonfin
- [ ] Skip execution with clustering + sanity limits — test vs Moonfin
- [ ] Per-user preferences; report-only mode

**Phase 3 — Community (marketplace)**
- [ ] Catalog UI: search, badges (tier/verified), ratings, reports
- [ ] Subtitle-only authoring flow (hosted SRT upload)
- [ ] Contributor frame upload (opt-in)
- [ ] Moderation tools

**Phase 4 — Hosted (only if demand)**
- [ ] Multi-tenant auth + tokens; hosted generation queue + credits
- [ ] Stripe/credit packs; remove in-app watcher from hosted deployment

---

## 11. Open Questions (decide before Phase 1)

1. **Dialogue policy:** confirm current behavior (sexual/crude dialogue → mute) is intended long-term, or add a per-category policy setting. *(User leaned "current seems correct" on 2026-11-27 — encode as default, expose as preference?)*
2. **Series/episodes:** per-episode filters keyed by series+season+episode (TMDB TV ids) — schema has `mediaType`; defer to v1.1 but keep `work` extensible.
3. **Filter composition:** can a user run multiple filters (e.g., "strict language from A" + "scenes from B")? v1: no — one active filter per item, but schema should not preclude merging later.
4. **Registry federation:** self-hosted registries cross-syncing with hosted? Likely YAGNI; note only.
5. **Anonymous reporting:** allowed with rate limits, or auth-only? (spam vector vs friction)
6. **Plugin distribution:** Jellyfin official catalog (review process) vs manual/GitHub releases first?
7. **License default for published filters:** CC-BY-4.0 proposed; confirm.

---

## 12. Review Checklist (for Chris)

- [ ] Thesis & audience split (§1–2) match your intent
- [ ] Filter schema v1 (§3): anything missing? (fades? per-entry overrides?)
- [ ] Action semantics: mute/skip contract (§3.1) — especially "preferences live player-side"
- [ ] Sanity limits (§7): are 10-min/max-30% defaults sane to you?
- [ ] Roadmap phasing (§10): is Phase 1 (schema+registry before plugin) the right order?
- [ ] Open questions (§11): answer 1, 3, and 7 at minimum before Phase 1 starts
