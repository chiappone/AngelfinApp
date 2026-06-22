# AngelfinApp

AI-powered content filter generator for [Angelfin](https://github.com/chiappone/Angelfin) — a VidAngel-style content filter plugin for Jellyfin.

## What It Does

Automatically generates content filters (mute/skip) from movie subtitles using wordlist matching and LLM analysis. Community members can review and refine AI-generated filters.

## Features

- **TMDB Search** — find movies and add them to the database
- **Jellyfin Integration** — fetch subtitles directly from your Jellyfin server
- **Subtitlecat Fallback** — automatically finds subtitles on subtitlecat.com when Jellyfin has none
- **Dual Classifier Pipeline**
  - **Wordlist** — fast dictionary matching for profanity and language
  - **LLM** — contextual scene understanding (GPT-4o-mini by default)
- **Filter Viewer** — timeline visualization of mute/skip segments
- **Community Review** — flag, correct timing, and refine AI-generated filters
- **OAuth Auth** — GitHub and Google sign-in
- **Deploy to Angelfin** — push verified filters directly to your Jellyfin plugin

## Architecture

```
┌─────────────────────────────────────────────────┐
│                  Next.js Frontend                 │
│  Movie search · Filter timeline · Settings       │
│  Review queue · OAuth login                     │
└──────────────────────┬──────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────┐
│                 API Routes                        │
│  /api/movies     — search, add, get filters     │
│  /api/filters    — CRUD, deploy, download       │
│  /api/settings   — Jellyfin + AI config         │
│  /api/auth       — NextAuth (GitHub/Google)     │
└──────────────────────┬──────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────┐
│               Processing Pipeline                 │
│  SRT ingest → Wordlist → LLM → Filter JSON     │
│  Sources: Jellyfin · subtitlecat.com · Upload   │
└─────────────────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────┐
│            SQLite (Prisma ORM)                    │
│  Movies · Filters · Users · Settings             │
└─────────────────────────────────────────────────┘
```

## Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | Next.js 15, React, Tailwind CSS, shadcn/ui |
| Backend | Next.js API routes |
| Database | SQLite + Prisma ORM |
| Auth | NextAuth (GitHub + Google OAuth) |
| AI | OpenAI GPT-4o-mini (configurable) |
| Subtitles | Jellyfin API, subtitlecat.com scraper |
| Deployment | Docker |

## Quick Start (Docker)

```bash
git clone https://github.com/chiappone/AngelfinApp.git
cd AngelfinApp
cp .env.example .env.local   # fill in your keys
docker compose up -d --build
```

App runs at `http://localhost:3000`.

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `JELLYFIN_BASE_URL` | No | Your Jellyfin server URL |
| `JELLYFIN_API_KEY` | No | Jellyfin API key for subtitle fetching |
| `OPENAI_API_KEY` | Yes | OpenAI API key for LLM classifier |
| `OPENAI_BASE_URL` | No | Custom OpenAI-compatible endpoint |
| `OPENAI_MODEL` | No | Model name (default: `gpt-4o-mini`) |
| `NEXTAUTH_SECRET` | Yes | NextAuth secret (generate with `openssl rand -base64 32`) |
| `NEXTAUTH_URL` | Yes | App URL for OAuth callbacks |
| `GITHUB_ID` | No | GitHub OAuth client ID |
| `GITHUB_SECRET` | No | GitHub OAuth client secret |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth client secret |

## Dev Setup

```bash
npm install
npx prisma db push
npm run dev
```

## Pipeline

1. **Ingest** — fetch SRT from Jellyfin or subtitlecat.com
2. **Wordlist pass** — fast regex matching for profanity and explicit language
3. **LLM analysis** — contextual understanding of dialogue and SDH cues
4. **Generate** — filter JSON with mute/skip entries and timestamps
5. **Review** — verify AI output, correct timing, add missed segments
6. **Deploy** — push to Angelfin Jellyfin plugin

## Project Status

✅ Core functionality working — search, filter generation, review, deploy
🚧 Community features in progress — voting, revision history, bulk processing

## Related

- [Angelfin Plugin](https://github.com/chiappone/Angelfin) — Jellyfin plugin that consumes these filters
- [VideoSkip Exchange](https://videoskip.herokuapp.com/exchange/) — inspiration and existing community source

## License

MIT
