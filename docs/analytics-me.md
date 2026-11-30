# Marketplace analytics for M&E

Staff can read live hall engagement without waiting for a post-event export.

## Where to look

| Surface | URL | Auth |
| --- | --- | --- |
| Presence JSON snapshot | `GET {presence}/analytics?token=ANALYTICS_TOKEN` | `ANALYTICS_TOKEN` (local default `gmc-dev`) |
| Staff dashboard | `/analytics.html` (same token in the page or `?token=`) | Same token |
| Admin Marketplace Analytics | Admin panel → Marketplace Analytics | Same host token as admin |

`{presence}` is the presence host (`VITE_WS_URL` without `/presence`, or the Render service base URL).

## What is counted

- Booth opens, pitch/intro plays, quiz completes/passes, hearts, comments, link clicks, passport completions, page views
- Gallery opens and photo views (Youth Media Hub)
- Commitment wall views in the hall
- **Approved commitment count** from the live `/commit/` room (when that room is attached to presence)

## Durable history (ops)

For counters and event history that survive Render restarts:

1. Set `ANALYTICS_TOKEN` on the presence service (do not leave production open).
2. Run `server/schema.sql` in Supabase so `hall_analytics_totals` and `analytics_events` exist.
3. Point the static site at presence with `VITE_WS_URL` (WebSocket) / `VITE_ANALYTICS_URL` if the dashboard needs a separate HTTP base.

Without Supabase, counters still work from the presence process JSON file for the life of that instance.
