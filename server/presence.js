/**
 * Presence server for the 3D Diplomatic Hall.
 * Visitors, 3D poses, pledges, stage screen, plus GMC-compatible analytics/engagement.
 * Persistence: Supabase when configured, otherwise local JSON files.
 */
import './load-env.mjs';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initSupabase,
  isSupabaseEnabled,
  loadEngagementFromSupabase,
  loadAnalyticsFromSupabase,
  saveAnalyticsToSupabase,
  setHeartInSupabase,
  insertCommentInSupabase,
  recordAnalyticsEvent,
  fetchTrend,
} from './supabase.js';
import { initAdmin, handleAdminRequest } from './admin.js';
import { createSailRoom } from './sail.js';
import { createCommitRoom } from './commit.js';

// The race and the wall live in this process's memory. One stray error must not restart it in the
// middle of the opening: log it and carry on.
process.on('unhandledRejection', (err) => console.error('[presence] unhandled rejection:', err));
process.on('uncaughtException', (err) => console.error('[presence] uncaught exception:', err));

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const HERE = dirname(fileURLToPath(import.meta.url));

const ENGAGEMENT_PATH = process.env.ENGAGEMENT_PATH || join(HERE, 'data', 'engagement.json');
const ANALYTICS_PATH = process.env.ANALYTICS_PATH || join(dirname(ENGAGEMENT_PATH), 'analytics.json');
const ANALYTICS_TOKEN =
  process.env.ANALYTICS_TOKEN !== undefined ? process.env.ANALYTICS_TOKEN : 'gmc-dev';

const MIN_BOOTH_ID = 1;
const MAX_BOOTH_ID = 27; // 24 youth booths + 3 organizer booths (TdH, KNH, VEWU)
const COMMENT_MAX = 200;
const COMMENTS_PER_BOOTH = 40;
const HEART_MIN_INTERVAL_MS = 500;
const COMMENT_MIN_INTERVAL_MS = 8000;
const ANALYTICS_MIN_INTERVAL_MS = 400;
const FLUSH_DEBOUNCE_MS = 1000;
const STALE_MS = 60000;

const visitors = new Map();

// The sailing opening (/sail/). Host actions use SAIL_TOKEN, or the staff analytics token.
const sailRoom = createSailRoom({ token: process.env.SAIL_TOKEN || ANALYTICS_TOKEN });

// The live commitment wall (/commit/), under the same host token.
// Approved items are also mirrored onto the 3D hall pledge wall (broadcast wired below).
let broadcastApprovedCommitment = () => {};
const commitRoom = createCommitRoom({
  token: process.env.SAIL_TOKEN || ANALYTICS_TOKEN,
  filePath: process.env.COMMITMENTS_PATH || join(dirname(ENGAGEMENT_PATH), 'commitments.json'),
  onApproved(item) {
    broadcastApprovedCommitment(item);
  },
});

// --- Commitment Wall pledges ---
const MAX_PLEDGES = 200;
const PLEDGES_FILE = process.env.PLEDGES_FILE
  || resolve(HERE, 'data', 'pledges.json');
let pledges = [];
try {
  if (existsSync(PLEDGES_FILE)) {
    const parsed = JSON.parse(readFileSync(PLEDGES_FILE, 'utf8'));
    if (Array.isArray(parsed)) pledges = parsed.slice(0, MAX_PLEDGES);
  }
} catch (err) {
  console.warn('Could not read pledges file, starting empty:', err.message);
}
let savePledgeTimer = null;
function savePledgesSoon() {
  if (savePledgeTimer) return;
  savePledgeTimer = setTimeout(() => {
    savePledgeTimer = null;
    try {
      mkdirSync(dirname(PLEDGES_FILE), { recursive: true });
      writeFileSync(PLEDGES_FILE, JSON.stringify(pledges, null, 2));
    } catch (err) {
      console.warn('Could not save pledges:', err.message);
    }
  }, 500);
}
function sanitizePledge(raw, fallbackName) {
  if (!raw || typeof raw.text !== 'string') return null;
  const text = raw.text.trim().slice(0, 160);
  if (!text) return null;
  const id = raw.id ? String(raw.id).slice(0, 64) : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    text,
    color: /^#[0-9a-fA-F]{6}$/.test(raw.color || '') ? raw.color : '#fef08a',
    by: String(raw.by || fallbackName || 'Delegate').slice(0, 24),
    ts: Number.isFinite(Number(raw.ts)) ? Number(raw.ts) : Date.now(),
  };
}

let screenState = {
  src: 'https://www.youtube.com/watch?v=GzV1XPdFJCk',
  playing: true,
  mediaTime: 0,
  updatedAt: Date.now(),
};

// ---------------------------------------------------------------- engagement
/** `{ [boothId]: { hearts: Set<clientId>, comments: [{ id, name, text, ts }] } }` */
const engagement = new Map();

function boothRecord(boothId) {
  if (!engagement.has(boothId)) {
    engagement.set(boothId, { hearts: new Set(), comments: [] });
  }
  return engagement.get(boothId);
}

function loadEngagement() {
  try {
    const raw = JSON.parse(readFileSync(ENGAGEMENT_PATH, 'utf8'));
    for (const [boothId, value] of Object.entries(raw || {})) {
      const id = Number(boothId);
      if (!Number.isInteger(id)) continue;
      engagement.set(id, {
        hearts: new Set(Array.isArray(value.hearts) ? value.hearts.map(String) : []),
        comments: Array.isArray(value.comments) ? value.comments : [],
      });
    }
    console.log(`[presence] loaded engagement for ${engagement.size} booth(s)`);
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[presence] could not read engagement:', err.message);
  }
}

function writeEngagement() {
  // When Supabase is live, hearts/comments are written per-action — skip JSON.
  if (isSupabaseEnabled()) return;
  const out = {};
  for (const [boothId, record] of engagement) {
    out[boothId] = { hearts: [...record.hearts], comments: record.comments };
  }
  try {
    mkdirSync(dirname(ENGAGEMENT_PATH), { recursive: true });
    writeFileSync(ENGAGEMENT_PATH, JSON.stringify(out, null, 2));
  } catch (err) {
    console.warn('[presence] could not write engagement:', err.message);
  }
}

// ---------------------------------------------------------------- analytics
const analyticsState = {
  boothOpens: {},
  introPlays: {},
  quizPlays: {},
  quizPasses: {},
  linkClicks: {},
  uniqueVisitors: new Set(),
  pageViews: 0,
  peakConcurrent: 0,
  passportCompletions: 0,
  galleryOpens: 0,
  galleryPhotoViews: 0,
  commitmentWallViews: 0,
};

function loadAnalytics() {
  try {
    const raw = JSON.parse(readFileSync(ANALYTICS_PATH, 'utf8'));
    if (raw.boothOpens) analyticsState.boothOpens = { ...raw.boothOpens };
    if (raw.introPlays) analyticsState.introPlays = { ...raw.introPlays };
    if (raw.quizPlays) analyticsState.quizPlays = { ...raw.quizPlays };
    if (raw.quizPasses) analyticsState.quizPasses = { ...raw.quizPasses };
    if (raw.linkClicks) analyticsState.linkClicks = { ...raw.linkClicks };
    if (Array.isArray(raw.uniqueVisitors)) {
      analyticsState.uniqueVisitors = new Set(raw.uniqueVisitors.map(String));
    }
    analyticsState.pageViews = Number(raw.pageViews) || 0;
    analyticsState.peakConcurrent = Number(raw.peakConcurrent) || 0;
    analyticsState.passportCompletions = Number(raw.passportCompletions) || 0;
    analyticsState.galleryOpens = Number(raw.galleryOpens) || 0;
    analyticsState.galleryPhotoViews = Number(raw.galleryPhotoViews) || 0;
    analyticsState.commitmentWallViews = Number(raw.commitmentWallViews) || 0;
    console.log('[presence] loaded analytics counters');
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[presence] could not read analytics:', err.message);
  }
}

function writeAnalytics() {
  const out = {
    boothOpens: analyticsState.boothOpens,
    introPlays: analyticsState.introPlays,
    quizPlays: analyticsState.quizPlays,
    quizPasses: analyticsState.quizPasses,
    linkClicks: analyticsState.linkClicks,
    uniqueVisitors: [...analyticsState.uniqueVisitors],
    pageViews: analyticsState.pageViews,
    peakConcurrent: analyticsState.peakConcurrent,
    passportCompletions: analyticsState.passportCompletions,
    galleryOpens: analyticsState.galleryOpens,
    galleryPhotoViews: analyticsState.galleryPhotoViews,
    commitmentWallViews: analyticsState.commitmentWallViews,
  };
  if (isSupabaseEnabled()) {
    saveAnalyticsToSupabase({
      boothOpens: analyticsState.boothOpens,
      introPlays: analyticsState.introPlays,
      quizPlays: analyticsState.quizPlays,
      quizPasses: analyticsState.quizPasses,
      uniqueVisitors: analyticsState.uniqueVisitors,
      pageViews: analyticsState.pageViews,
      peakConcurrent: analyticsState.peakConcurrent,
      passportCompletions: analyticsState.passportCompletions,
    }).catch(() => {});
    return;
  }
  try {
    mkdirSync(dirname(ANALYTICS_PATH), { recursive: true });
    writeFileSync(ANALYTICS_PATH, JSON.stringify(out, null, 2));
  } catch (err) {
    console.warn('[presence] could not write analytics:', err.message);
  }
}

let flushTimer = null;
function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writeEngagement();
    writeAnalytics();
  }, FLUSH_DEBOUNCE_MS);
}

function bumpCounter(map, boothId) {
  map[boothId] = (Number(map[boothId]) || 0) + 1;
}

function noteVisitor(id) {
  if (!id) return;
  const before = analyticsState.uniqueVisitors.size;
  analyticsState.uniqueVisitors.add(String(id));
  if (analyticsState.uniqueVisitors.size > before) scheduleFlush();
}

function notePeak() {
  if (visitors.size > analyticsState.peakConcurrent) {
    analyticsState.peakConcurrent = visitors.size;
    scheduleFlush();
  }
}

function validBoothId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id >= MIN_BOOTH_ID && id <= MAX_BOOTH_ID ? id : null;
}

function sanitizeComment(value) {
  return String(value ?? '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, COMMENT_MAX);
}

function boothPayload(boothId, clientId) {
  const record = boothRecord(boothId);
  return {
    boothId,
    hearts: record.hearts.size,
    liked: clientId ? record.hearts.has(clientId) : false,
    comments: record.comments,
  };
}

function engagementSnapshot(clientId) {
  const out = {};
  for (const boothId of engagement.keys()) {
    out[boothId] = boothPayload(boothId, clientId);
  }
  // Always include empty records for all booths so the client can sync counts.
  for (let id = MIN_BOOTH_ID; id <= MAX_BOOTH_ID; id++) {
    if (!out[id]) out[id] = boothPayload(id, clientId);
  }
  return out;
}

async function analyticsSnapshot() {
  let totalOpens = 0;
  let totalIntros = 0;
  let totalQuizPlays = 0;
  let totalQuizPasses = 0;
  let totalHearts = 0;
  let totalComments = 0;
  let totalLinkClicks = 0;
  const booths = {};
  const recentComments = [];
  const tempBoothList = [];

  for (let id = MIN_BOOTH_ID; id <= MAX_BOOTH_ID; id++) {
    const record = engagement.get(id) || boothRecord(id);
    const opens = Number(analyticsState.boothOpens[id]) || 0;
    const intros = Number(analyticsState.introPlays[id]) || 0;
    const quizPlays = Number(analyticsState.quizPlays[id]) || 0;
    const quizPasses = Number(analyticsState.quizPasses[id]) || 0;
    const linkClicks = Number(analyticsState.linkClicks[id]) || 0;
    const hearts = record.hearts.size;
    const comments = record.comments.length;
    totalOpens += opens;
    totalIntros += intros;
    totalQuizPlays += quizPlays;
    totalQuizPasses += quizPasses;
    totalHearts += hearts;
    totalComments += comments;
    totalLinkClicks += linkClicks;

    const engagementScore = (opens * 1) + (intros * 2) + (quizPlays * 2) + (quizPasses * 1) + (hearts * 3) + (comments * 3) + (linkClicks * 2);

    const bData = {
      id,
      opens,
      introPlays: intros,
      quizPlays,
      quizPasses,
      hearts,
      comments,
      linkClicks,
      engagementScore,
      boothComments: record.comments.slice(0, 40),
    };
    tempBoothList.push(bData);

    for (const c of record.comments) {
      recentComments.push({ boothId: id, name: c.name, text: c.text, ts: c.ts });
    }
  }

  // Calculate ranks by engagementScore descending
  const sortedByScore = [...tempBoothList].sort((a, b) => b.engagementScore - a.engagementScore);
  sortedByScore.forEach((b, index) => {
    b.rank = index + 1;
  });

  tempBoothList.forEach((b) => {
    booths[b.id] = b;
  });

  recentComments.sort((a, b) => (b.ts || 0) - (a.ts || 0));

  let trend = [];
  try {
    trend = await fetchTrend(30);
  } catch {
    trend = [];
  }

  let approvedCommitments = 0;
  try {
    approvedCommitments = Number(commitRoom.stats()?.live) || 0;
  } catch {
    approvedCommitments = 0;
  }

  return {
    generatedAt: Date.now(),
    onlineNow: visitors.size,
    peakConcurrent: analyticsState.peakConcurrent,
    uniqueVisitors: analyticsState.uniqueVisitors.size,
    pageViews: analyticsState.pageViews,
    totalOpens,
    totalIntroPlays: totalIntros,
    totalQuizPlays,
    totalQuizPasses,
    totalLinkClicks,
    passportCompletions: analyticsState.passportCompletions,
    totalHearts,
    totalComments,
    approvedCommitments,
    galleryOpens: analyticsState.galleryOpens,
    galleryPhotoViews: analyticsState.galleryPhotoViews,
    commitmentWallViews: analyticsState.commitmentWallViews,
    booths,
    recentComments: recentComments.slice(0, 50),
    trend: Array.isArray(trend) ? trend : [],
    countries: [],
    storage: isSupabaseEnabled() ? 'supabase' : 'json',
  };
}

function corsJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(status === 204 ? '' : JSON.stringify(body));
}

loadEngagement();
loadAnalytics();

async function bootPersistence() {
  const ok = await initSupabase();
  if (!ok) return;
  try {
    const remoteEng = await loadEngagementFromSupabase();
    if (remoteEng) {
      engagement.clear();
      for (const [id, rec] of remoteEng) engagement.set(id, rec);
      console.log(`[presence] loaded engagement from Supabase (${engagement.size} booths)`);
    }
    const remoteAnalytics = await loadAnalyticsFromSupabase();
    if (remoteAnalytics) {
      analyticsState.boothOpens = { ...remoteAnalytics.boothOpens };
      analyticsState.introPlays = { ...remoteAnalytics.introPlays };
      analyticsState.quizPlays = { ...remoteAnalytics.quizPlays };
      analyticsState.quizPasses = { ...remoteAnalytics.quizPasses };
      analyticsState.uniqueVisitors = new Set(remoteAnalytics.uniqueVisitors || []);
      analyticsState.pageViews = remoteAnalytics.pageViews;
      analyticsState.peakConcurrent = remoteAnalytics.peakConcurrent;
      analyticsState.passportCompletions = remoteAnalytics.passportCompletions;
      console.log('[presence] loaded analytics totals from Supabase');
    }
  } catch (err) {
    console.warn('[presence] Supabase hydrate failed:', err.message);
  }
}

bootPersistence()
  .catch((err) => console.warn('[presence] boot:', err.message))
  .finally(() => commitRoom.boot().catch((err) => console.warn('[commit] boot:', err.message)));
initAdmin().catch((err) => console.warn('[admin] boot:', err.message));

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    corsJson(res, 204, {});
    return;
  }

  // Admin API routes (/admin-api/*)
  const adminHandled = await handleAdminRequest(req, res, url, ANALYTICS_TOKEN);
  if (adminHandled) return;

  if (url.pathname === '/health') {
    corsJson(res, 200, {
      status: 'ok',
      ok: true,
      visitors: visitors.size,
      players: visitors.size,
      pledges: pledges.length,
      screenState,
      sail: sailRoom.stats(),
      commit: commitRoom.stats(),
    });
    return;
  }

  if (url.pathname === '/pledges') {
    corsJson(res, 200, pledges);
    return;
  }

  if (url.pathname === '/analytics') {
    const token = url.searchParams.get('token') || '';
    if (ANALYTICS_TOKEN && token !== ANALYTICS_TOKEN) {
      corsJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    analyticsSnapshot()
      .then((snap) => corsJson(res, 200, { ok: true, ...snap }))
      .catch((err) => {
        console.warn('[presence] analytics snapshot failed:', err.message);
        corsJson(res, 500, { ok: false, error: 'snapshot_failed' });
      });
    return;
  }

  corsJson(res, 404, { ok: false, error: 'not_found' });
});

// Nothing a page sends is anywhere near this size; the default would let one client hand us 100 MB.
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

/**
 * To everyone in the hall. Phones on the sailing opening and the commitment wall share this server
 * but not this room (`_roomOnly`): a full room of them must not be sent every step taken in the hall.
 */
function broadcast(msg, excludeWs = null) {
  const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client !== excludeWs && !client._roomOnly && client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

broadcastApprovedCommitment = (item) => {
  if (!item || !item.text) return;
  broadcast({ type: 'commitment', commitment: item });
};

// A phone that locks, or walks out of the Wi-Fi, often never closes its connection. Left alone it
// would count as a boat online for the rest of the day. Every connection is pinged; one that has
// been silent for a whole interval (no pong, no message) is closed, and comes back by reconnecting.
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS) || 15000;
setInterval(() => {
  for (const client of wss.clients) {
    if (client._alive === false) {
      client.terminate();
      continue;
    }
    client._alive = false;
    if (client.readyState === WebSocket.OPEN) {
      try { client.ping(); } catch (e) {}
    }
  }
}, HEARTBEAT_MS);

function broadcastHeadcount() {
  notePeak();
  broadcast({ type: 'count', count: visitors.size, n: visitors.size });
}

function broadcastEngagement(boothId) {
  for (const [id, v] of visitors.entries()) {
    if (v.ws.readyState === WebSocket.OPEN) {
      v.ws.send(JSON.stringify({ type: 'booth_engagement', ...boothPayload(boothId, id) }));
    }
  }
}

wss.on('connection', (ws) => {
  let visitorId = null;
  const limits = {
    heart: 0,
    comment: 0,
    boothOpen: 0,
    introPlay: 0,
    quizComplete: 0,
    passportComplete: 0,
    pageView: 0,
    surfaceView: 0,
  };

  ws._alive = true;
  ws.on('pong', () => { ws._alive = true; });

  ws.on('message', (raw) => {
    ws._alive = true;
    try {
      const msg = JSON.parse(raw.toString());
      if (sailRoom.handle(ws, msg) || commitRoom.handle(ws, msg)) {
        // The race and the wall have their own rooms; until it joins the hall, it hears none of it.
        if (!visitorId) ws._roomOnly = true;
        return;
      }
      const now = Date.now();

      if (msg.type === 'join') {
        ws._roomOnly = false;
        visitorId = msg.id || msg.clientId || `v-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        noteVisitor(visitorId);
        const visitorData = {
          id: visitorId,
          name: (msg.name || 'Delegate').slice(0, 24),
          color: msg.color || '#4FA69C',
          x: Number(msg.x) || 9.68,
          y: Number(msg.y) || 1.45,
          z: Number(msg.z) || -2.5,
          yaw: Number(msg.yaw) || 0,
          updatedAt: now,
        };

        const prev = visitors.get(visitorId);
        if (prev && prev.ws && prev.ws !== ws) {
          try {
            prev.ws._replacedByRejoin = true;
            prev.ws.close();
          } catch (e) {}
        }

        visitors.set(visitorId, { ws, ...visitorData });
        notePeak();

        const activeVisitors = [];
        for (const [id, v] of visitors.entries()) {
          if (id !== visitorId) {
            activeVisitors.push({
              id: v.id,
              name: v.name,
              color: v.color,
              x: v.x,
              y: v.y,
              z: v.z,
              yaw: v.yaw,
            });
          }
        }

        ws.send(JSON.stringify({
          type: 'welcome',
          id: visitorId,
          soft: !!msg.soft,
          visitors: activeVisitors,
          screen: screenState,
          count: visitors.size,
          pledges,
          commitments: commitRoom.approvedForHall(),
          engagement: engagementSnapshot(visitorId),
        }));

        if (!msg.soft || !prev) {
          broadcast({
            type: 'joined',
            visitor: {
              id: visitorId,
              name: visitorData.name,
              color: visitorData.color,
              x: visitorData.x,
              y: visitorData.y,
              z: visitorData.z,
              yaw: visitorData.yaw,
            },
          }, ws);
        } else {
          broadcast({
            type: 'moved',
            id: visitorId,
            x: visitorData.x,
            y: visitorData.y,
            z: visitorData.z,
            yaw: visitorData.yaw,
          }, ws);
        }

        broadcastHeadcount();
      } else if (msg.type === 'move' && visitorId) {
        const v = visitors.get(visitorId);
        if (v) {
          v.x = Number(msg.x);
          v.y = Number(msg.y);
          v.z = Number(msg.z);
          v.yaw = Number(msg.yaw);
          v.updatedAt = now;

          broadcast({
            type: 'moved',
            id: visitorId,
            x: v.x,
            y: v.y,
            z: v.z,
            yaw: v.yaw,
          }, ws);
        }
      } else if (msg.type === 'screen_state') {
        if (msg.screen) {
          screenState = {
            ...screenState,
            ...msg.screen,
            updatedAt: now,
          };
          broadcast({ type: 'screen_state', screen: screenState }, ws);
        }
      } else if (msg.type === 'pledge') {
        const v = visitorId ? visitors.get(visitorId) : null;
        const pledge = sanitizePledge(msg.pledge, v && v.name);
        if (pledge && !pledges.some((p) => p.id === pledge.id)) {
          pledges.unshift(pledge);
          if (pledges.length > MAX_PLEDGES) pledges.length = MAX_PLEDGES;
          savePledgesSoon();
          broadcast({ type: 'pledge', pledge }, ws);
        }
      } else if (msg.type === 'heart' && visitorId) {
        const v = visitors.get(visitorId);
        if (!v) return;
        v.updatedAt = now;
        if (now - limits.heart < HEART_MIN_INTERVAL_MS) return;
        limits.heart = now;

        const boothId = validBoothId(msg.boothId ?? msg.heart?.boothId);
        if (!boothId) return;

        const record = boothRecord(boothId);
        let liked;
        if (record.hearts.has(visitorId)) {
          record.hearts.delete(visitorId);
          liked = false;
        } else {
          record.hearts.add(visitorId);
          liked = true;
        }

        setHeartInSupabase(boothId, visitorId, liked).catch(() => {});
        scheduleFlush();
        broadcastEngagement(boothId);
      } else if (msg.type === 'comment' && visitorId) {
        const v = visitors.get(visitorId);
        if (!v) return;
        v.updatedAt = now;
        if (now - limits.comment < COMMENT_MIN_INTERVAL_MS) {
          ws.send(JSON.stringify({ type: 'comment_rejected', reason: 'too_fast' }));
          return;
        }

        const boothId = validBoothId(msg.boothId);
        const text = sanitizeComment(msg.text);
        if (!boothId || !text) {
          ws.send(JSON.stringify({ type: 'comment_rejected', reason: 'invalid' }));
          return;
        }
        limits.comment = now;

        const comment = {
          id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
          boothId,
          visitorId,
          name: v.name,
          text,
          ts: now,
        };
        const record = boothRecord(boothId);
        record.comments.unshift({
          id: comment.id,
          name: comment.name,
          text: comment.text,
          ts: comment.ts,
        });
        record.comments.length = Math.min(record.comments.length, COMMENTS_PER_BOOTH);

        insertCommentInSupabase(comment).catch(() => {});
        scheduleFlush();
        broadcastEngagement(boothId);
      } else if (msg.type === 'page_view') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor || limits.pageView) return;
        limits.pageView = now;
        analyticsState.pageViews += 1;
        noteVisitor(actor);
        recordAnalyticsEvent({ type: 'page_view', visitorId: actor });
        scheduleFlush();
      } else if (msg.type === 'booth_open' || msg.type === 'intro_play') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor) return;
        const limitKey = msg.type === 'booth_open' ? 'boothOpen' : 'introPlay';
        if (now - limits[limitKey] < ANALYTICS_MIN_INTERVAL_MS) return;
        limits[limitKey] = now;
        const boothId = validBoothId(msg.boothId);
        if (!boothId) return;
        noteVisitor(actor);
        if (msg.type === 'booth_open') bumpCounter(analyticsState.boothOpens, boothId);
        else bumpCounter(analyticsState.introPlays, boothId);
        recordAnalyticsEvent({ type: msg.type, boothId, visitorId: actor });
        scheduleFlush();
      } else if (msg.type === 'quiz_complete') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor) return;
        if (now - limits.quizComplete < ANALYTICS_MIN_INTERVAL_MS) return;
        limits.quizComplete = now;
        const boothId = validBoothId(msg.boothId);
        if (!boothId) return;
        noteVisitor(actor);
        bumpCounter(analyticsState.quizPlays, boothId);
        if (msg.passed) bumpCounter(analyticsState.quizPasses, boothId);
        recordAnalyticsEvent({ type: 'quiz_play', boothId, visitorId: actor });
        if (msg.passed) recordAnalyticsEvent({ type: 'quiz_pass', boothId, visitorId: actor });
        scheduleFlush();
      } else if (msg.type === 'passport_complete') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor) return;
        if (now - limits.passportComplete < ANALYTICS_MIN_INTERVAL_MS) return;
        limits.passportComplete = now;
        noteVisitor(actor);
        analyticsState.passportCompletions += 1;
        recordAnalyticsEvent({ type: 'passport_complete', visitorId: actor });
        scheduleFlush();
      } else if (msg.type === 'link_click') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor) return;
        const boothId = validBoothId(msg.boothId);
        if (!boothId) return;
        noteVisitor(actor);
        bumpCounter(analyticsState.linkClicks, boothId);
        recordAnalyticsEvent({ type: 'link_click', boothId, visitorId: actor, linkType: msg.linkType, url: msg.url });
        scheduleFlush();
      } else if (msg.type === 'gallery_open' || msg.type === 'gallery_photo_view' || msg.type === 'commitment_wall_view') {
        const actor = visitorId || String(msg.clientId || '').slice(0, 64);
        if (!actor) return;
        if (now - limits.surfaceView < ANALYTICS_MIN_INTERVAL_MS) return;
        limits.surfaceView = now;
        noteVisitor(actor);
        if (msg.type === 'gallery_open') analyticsState.galleryOpens += 1;
        else if (msg.type === 'gallery_photo_view') analyticsState.galleryPhotoViews += 1;
        else analyticsState.commitmentWallViews += 1;
        recordAnalyticsEvent({
          type: msg.type,
          visitorId: actor,
          index: Number.isFinite(Number(msg.index)) ? Number(msg.index) : undefined,
        });
        scheduleFlush();
      } else if (msg.type === 'ping') {
        const v = visitorId ? visitors.get(visitorId) : null;
        if (v) v.updatedAt = now;
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch (err) {
      console.error('WS message error:', err);
    }
  });

  ws.on('close', () => {
    sailRoom.drop(ws);
    commitRoom.drop(ws);
    if (ws._replacedByRejoin) return;
    if (visitorId && visitors.has(visitorId) && visitors.get(visitorId).ws === ws) {
      visitors.delete(visitorId);
      broadcast({ type: 'left', id: visitorId });
      broadcastHeadcount();
    }
  });

  ws.on('error', () => {
    sailRoom.drop(ws);
    commitRoom.drop(ws);
    if (ws._replacedByRejoin) return;
    if (visitorId && visitors.has(visitorId) && visitors.get(visitorId).ws === ws) {
      visitors.delete(visitorId);
      broadcast({ type: 'left', id: visitorId });
      broadcastHeadcount();
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [id, v] of visitors.entries()) {
    if (now - v.updatedAt > STALE_MS || v.ws.readyState !== WebSocket.OPEN) {
      try { v.ws.terminate(); } catch (e) {}
      visitors.delete(id);
      broadcast({ type: 'left', id });
    }
  }
}, 5000);

// Failing to start is the one error that should stop the process: there is nothing to keep alive.
server.on('error', (err) => {
  console.error('[presence] could not start:', err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Presence server running on http://${HOST}:${PORT} (ws://${HOST}:${PORT})`);
  console.log(`Analytics: GET /analytics?token=${ANALYTICS_TOKEN || '(open)'}`);
});
