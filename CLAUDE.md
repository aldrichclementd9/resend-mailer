# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Small Express + EJS web UI (French-language UI/README) that wraps the Resend SDK: import a contact list (.csv/.xlsx) into a Resend **segment**, then compose and send a **broadcast** to that segment (now, scheduled, or draft). No database — Resend stores contacts, segments and broadcasts. Single admin login via env vars.

## Commands

- `npm install` — install deps
- `npm start` — runs `node server.js` (requires `.env`, see `.env.example`)
- `docker compose up --build` — run in container on port 3000

There is no build step, linter, or test suite configured.

The server exits at startup if `RESEND_API_KEY` or `ADMIN_PASSWORD` is missing. `SESSION_SECRET` falls back to a random value (sessions reset on restart; in-memory session store).

## Architecture

- `server.js` — the whole app: session auth (`requireAuth`, flash messages stored in session), and routes `GET /` (dashboard listing segments + last 15 broadcasts), `POST /import`, `POST /send`, `/login`, `/logout`. Both POST routes use multer disk storage into `public/uploads`.
- `lib/emails.js` — pure helpers for import: `extractRawValues` (reads only the **first column**, drops the first row if it doesn't look like an email, i.e. treats it as a header), `cleanEmailList` (regex validation + case-insensitive dedupe, returns counts), `buildCsvBuffer`.
- `views/` — EJS templates (`dashboard.ejs`, `login.ejs`); `public/style.css` is served statically.

### Flow details worth knowing

- **Import**: file → clean emails → find/create segment (`resend.segments.create`) → rebuilt as a CSV with an `EMAIL` header and sent via `resend.contacts.imports.create` with `onConflict: 'upsert'` and the segment attached. The uploaded temp file is deleted in `finally`.
- **Send**: plain-text body is HTML-escaped and converted to `<p>`/`<br>`; an optional uploaded image is embedded via a **public URL built from `req.protocol` + host** pointing at `/uploads/...` (hence `trust proxy` is set and uploads must be persisted/publicly reachable). The footer includes `{{{RESEND_UNSUBSCRIBE_URL}}}`, a Resend template placeholder — keep it intact. `sendMode`: `now` → `send: true`; `schedule` → `send: true` + `scheduledAt`; `draft` → no `send` flag.
- Resend SDK responses are handled defensively (`resp?.data?.data || resp?.data`, `result.error` checks) since list/create shapes vary; follow that pattern when adding calls.
- `/app/public/uploads` must be a persistent volume in deployment (docker-compose already mounts one; README documents Dokploy setup).
