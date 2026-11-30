/**
 * Merge YIM booth spreadsheet rows into src/data/booths.json.
 *
 * Hall floor booth numbers (1–24) stay fixed. Upload spreadsheet ids are different;
 * HALL_TO_UPLOAD maps hall id → submission id. src/data/booth-overrides.json is applied last:
 * content the response sheet lacks (booth 11, Plan International's own sheet) and quiz answer keys.
 * Logos and photos come from scripts/build_booth_media.py and are left untouched here.
 *
 * Usage: node scripts/apply-yim-booth-submissions.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BOOTHS_PATH = resolve(ROOT, 'src/data/booths.json');
const SUBMISSIONS_PATH = resolve(ROOT, 'src/data/yim-booth-submissions.json');
const OVERRIDES_PATH = resolve(ROOT, 'src/data/booth-overrides.json');

/** Hall booth id → upload spreadsheet id. Unmapped hall booths stay placeholder. */
export const HALL_TO_UPLOAD = {
  1: 5,   // D-KAWACH
  2: 9,   // Voice 4 Change
  3: 7,   // STEPS and RESPOND
  4: 18,  // ScreenSafe Stories
  5: 8,   // Her Life, Her Choice
  6: 23,  // Eco-Scouts
  7: 2,   // Secure Shield
  8: 19,  // GOOD for a Sustainable Future (backwall art and the live pitch at booth 8)
  9: 17,  // Gain Line
  10: 12, // Project SAFE / SAFE SCAN
  14: 11, // PAUSE
  15: 15, // Balmanch
  16: 22, // Safe Together
  17: 21, // Hearts On, Hands Off / Hands Off, Hearts On
  18: 1,  // Red Ant
  19: 10, // YOUNG Hands
  20: 20, // Positive Discipline Champions
  21: 3,  // Empower Chatbot (Tiger)
  22: 4,  // Time to Play (Simba)
  23: 13, // C4C
  24: 16, // Restless Development / Global Youth-Led Movement on EVAC (backwall art)
};

const EMPTY_QUIZ = {
  title: 'Booth Challenge',
  passScore: 2,
  questions: [],
};

function clean(s) {
  return String(s ?? '').replace(/\r\n/g, '\n').trim();
}

function extractUrls(text) {
  const raw = clean(text);
  if (!raw || /^n\/?a$/i.test(raw)) return [];
  const found = raw.match(/https?:\/\/[^\s)\]>"']+/gi) || [];
  // Also catch www. without scheme
  const www = raw.match(/(?:^|[\s,])(www\.[^\s)\]>"']+)/gi) || [];
  for (const w of www) {
    const host = w.trim().replace(/^www\./i, 'www.');
    found.push(`https://${host.replace(/^www\./i, 'www.')}`);
  }
  const out = [];
  const seen = new Set();
  for (let u of found) {
    u = u.replace(/[.,;:]+$/g, '').replace(/#+$/g, '');
    try {
      const url = new URL(u.startsWith('http') ? u : `https://${u}`);
      if (!/^https?:$/.test(url.protocol)) continue;
      const href = url.href;
      if (seen.has(href)) continue;
      seen.add(href);
      out.push(href);
    } catch { /* skip */ }
  }
  return out;
}

function classifyUrl(href) {
  const h = href.toLowerCase();
  if (h.includes('facebook.com') || h.includes('fb.com')) return 'facebook';
  if (h.includes('instagram.com')) return 'instagram';
  if (h.includes('linkedin.com')) return 'linkedin';
  if (h.includes('youtube.com') || h.includes('youtu.be')) return 'youtube';
  if (h.includes('tiktok.com')) return 'tiktok';
  if (h.includes('twitter.com') || h.includes('x.com/')) return 'x';
  return null;
}

function parseLinksAndSocials(linksText) {
  const urls = extractUrls(linksText);
  const links = [];
  const socials = {};
  for (const href of urls) {
    const network = classifyUrl(href);
    if (network) {
      if (!socials[network]) socials[network] = href;
    } else {
      let label = 'Website';
      try {
        label = new URL(href).hostname.replace(/^www\./, '');
      } catch { /* keep */ }
      links.push({ label, url: href });
    }
  }
  return { links, socials };
}

/** Pull a few obvious "N label" chips from reach prose. Conservative; empty is fine. */
function extractStats(reach) {
  const text = clean(reach);
  if (!text) return [];
  const stats = [];
  const patterns = [
    { re: /(\d[\d,]*)\s+(?:children and young people|children|young people)\b/i, label: 'Children & youth' },
    { re: /(\d[\d,]*)\s+parents\b/i, label: 'Parents' },
    { re: /(\d[\d,]*)\s+schools?\b/i, label: 'Schools' },
    { re: /(\d[\d,]*)\s+(?:teachers|facilitators)\b/i, label: 'Educators' },
    { re: /reached\s+(\d[\d,]*)/i, label: 'People reached' },
    { re: /(\d[\d,]*)\s+members\b/i, label: 'Members' },
  ];
  const seen = new Set();
  for (const { re, label } of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const value = m[1].replace(/,/g, '');
    const key = `${value}|${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stats.push({ value, label });
    if (stats.length >= 4) break;
  }
  return stats;
}

function letterToIndex(letter) {
  const c = String(letter || '').trim().toUpperCase();
  if (c.length !== 1 || c < 'A' || c > 'Z') return -1;
  return c.charCodeAt(0) - 65;
}

function extractAnswerLetters(text) {
  const letters = [];
  // "Answer: 1/b, 2/a, 3/c"
  const slashBlock = text.match(/Answer\s*:\s*((?:\d+\s*\/\s*[a-d]\s*,?\s*)+)/i);
  if (slashBlock) {
    for (const m of slashBlock[1].matchAll(/\d+\s*\/\s*([a-d])/gi)) letters.push(m[1].toUpperCase());
    if (letters.length) return letters;
  }
  // Answer Key section: "A (…)" / "B (…)" (often inline)
  const key = text.match(/Answer\s*Key[\s\S]*$/i);
  if (key) {
    for (const m of key[0].matchAll(/\b([A-D])\s*\(/g)) letters.push(m[1].toUpperCase());
    if (letters.length) return letters;
  }
  // Ordered "Correct answer: X" / "Answer: X" per question
  for (const m of text.matchAll(/(?:Correct\s*)?Answer\s*:\s*([A-D])\b/gi)) {
    letters.push(m[1].toUpperCase());
  }
  return letters;
}

function splitQuestionChunks(body) {
  let chunks = body.split(/(?=Question\s*\d+|QUESTION\s*\d+)/i).filter((c) => /question\s*\d+/i.test(c));
  if (chunks.length >= 2) return chunks;
  // Numbered "1. … 2. …" — may be on one line
  chunks = body.split(/(?=(?:^|[\s])\d+[.)]\s+)/).map((c) => c.trim()).filter((c) => /^\d+[.)]/.test(c));
  if (chunks.length >= 2) return chunks;
  return body.split(/(?=Question\s*\d+)/i).filter((c) => /Question\s*\d+/i.test(c));
}

function parseChoicesAndPrompt(body) {
  let text = body
    .replace(/(?:Correct\s*)?Answer\s*:\s*[A-D]\b[^\n]*/gi, '')
    .replace(/^Question\s*\d+[:.\s]*/i, '')
    .replace(/^QUESTION\s*\d+[:.\s]*/i, '')
    .replace(/^\d+[.)]\s*/, '')
    .trim();

  // Labeled choices: "A. …" / "a. …" / "A) …" — allow inline (same line) too
  const labeled = [...text.matchAll(/(?:^|[\s])([A-Da-d])[.)]\s+/g)];
  if (labeled.length >= 2) {
    const byLetter = {};
    for (let i = 0; i < labeled.length; i++) {
      const start = labeled[i].index + labeled[i][0].length;
      const end = i + 1 < labeled.length ? labeled[i + 1].index : text.length;
      const letter = labeled[i][1].toUpperCase();
      let choice = text.slice(start, end).replace(/\s+/g, ' ').trim();
      choice = choice.replace(/\s+(?:Correct\s*)?Answer\s*:.*$/i, '').trim();
      if (!byLetter[letter] && choice) byLetter[letter] = choice;
    }
    const firstIdx = labeled[0].index;
    let prompt = text.slice(0, firstIdx).replace(/\s+/g, ' ').trim();
    prompt = prompt.replace(/[:]+$/, '').trim();
    if (!/[?]$/.test(prompt) && /[?]\s*$/.test(text.slice(0, firstIdx))) prompt = `${prompt}?`;
    const choices = ['A', 'B', 'C', 'D', 'E'].map((L) => byLetter[L]).filter(Boolean);
    if (prompt && choices.length >= 2) return { prompt, choices };
  }

  // Unlabeled alternatives after the question mark (D-KAWACH)
  const qMark = text.indexOf('?');
  if (qMark > 0) {
    const prompt = text.slice(0, qMark + 1).replace(/\s+/g, ' ').trim();
    let rest = text.slice(qMark + 1).replace(/\s+/g, ' ').trim();
    rest = rest.replace(/\s+(?:Correct\s*)?Answer\s*:.*$/i, '').trim();
    let choices = rest.split(/(?<=\.)\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);
    // Last choice may lack a period — if we only got one piece, try splitting on " them " patterns poorly;
    // fall back to capital-letter starts without requiring a prior period.
    if (choices.length < 2) {
      choices = rest.split(/(?<=[a-z])\s+(?=[A-Z][a-z])/).map((s) => s.trim()).filter(Boolean);
    }
    if (choices.length >= 2 && choices.length <= 5) return { prompt, choices };
  }
  return null;
}

/**
 * Only build a quiz when correct answers are explicitly marked.
 * Returns null if we cannot reliably parse answers (booth quiz stays empty).
 */
function parseQuiz(quizText, boothName) {
  const text = clean(quizText);
  if (!text || /^n\/?a$/i.test(text)) return null;
  if (!/correct\s*answer|answer\s*key|answer\s*:/i.test(text)) return null;

  const answerLetters = extractAnswerLetters(text);
  if (answerLetters.length < 2) return null;

  const body = text.replace(/Answer\s*Key[\s\S]*$/i, '').replace(/Answer\s*:\s*(?:\d+\s*\/\s*[a-d]\s*,?\s*)+\s*$/i, '').trim();
  const chunks = splitQuestionChunks(body);
  if (chunks.length < 2) return null;

  const questions = [];
  for (let i = 0; i < chunks.length; i++) {
    const letter = answerLetters[i];
    if (!letter) continue;
    const correctIndex = letterToIndex(letter);
    const parsed = parseChoicesAndPrompt(chunks[i]);
    if (!parsed) continue;
    if (correctIndex < 0 || correctIndex >= parsed.choices.length) continue;
    questions.push({
      prompt: parsed.prompt,
      choices: parsed.choices,
      correctIndex,
    });
  }

  if (questions.length < 2) return null;
  return {
    title: `${boothName} quiz`,
    passScore: Math.min(2, questions.length),
    custom: true,
    questions: questions.slice(0, 6),
  };
}

/** Some rows pasted the form's own instructions above the summary; drop those paragraphs. */
function cleanAbout(text) {
  return clean(text)
    .split(/\n\s*\n/)
    .filter((p) => !/^(Submit the project identity|Prepare 80-150 words|Write here 80-150 words)/i.test(p.trim()))
    .join('\n\n')
    .trim();
}

function applySubmission(booth, sub) {
  const name = clean(sub.display) || clean(sub.project) || booth.name;
  const { links, socials } = parseLinksAndSocials(sub.links);
  const publicEmail = clean(sub.public_contact);
  const contact = {};
  if (publicEmail && publicEmail.includes('@')) contact.email = publicEmail;

  const quiz = parseQuiz(sub.quiz, name) || EMPTY_QUIZ;
  const reachText = clean(sub.reach);
  const stats = extractStats(reachText);

  return {
    ...booth,
    name,
    category: clean(sub.track) || booth.category,
    theme: clean(sub.track) || booth.theme,
    organization: clean(sub.team) || booth.organization,
    overview: cleanAbout(sub.about) || booth.overview,
    country: clean(sub.country) || booth.country || undefined,
    placeholder: false,
    stats,
    reachText: reachText || undefined,
    links,
    socials,
    contact,
    quiz,
    // Keep logo/images/introVideo from existing booth asset wiring
    logo: booth.logo || '',
    images: Array.isArray(booth.images) ? booth.images : [],
    introVideo: booth.introVideo || '',
  };
}

/** Booth fields and answer-keyed quizzes from booth-overrides.json. */
function applyOverride(booth, ov) {
  if (!ov) return booth;
  const next = { ...booth, ...(ov.booth || {}) };
  if (ov.quiz && Array.isArray(ov.quiz.questions) && ov.quiz.questions.length) {
    const questions = ov.quiz.questions.slice(0, 6);
    next.quiz = {
      title: `${next.name} quiz`,
      passScore: Math.min(2, questions.length),
      custom: true,
      answerSource: ov.quiz.answerSource || 'team',
      questions,
    };
  }
  return next;
}

export { parseQuiz, parseLinksAndSocials, extractStats, applySubmission, applyOverride };

function main() {
  const booths = JSON.parse(readFileSync(BOOTHS_PATH, 'utf8'));
  const submissions = JSON.parse(readFileSync(SUBMISSIONS_PATH, 'utf8'));
  const byUploadId = new Map(submissions.map((s) => [Number(s.id), s]));
  const overrides = JSON.parse(readFileSync(OVERRIDES_PATH, 'utf8'));

  let applied = 0;
  let quizzes = 0;
  const out = booths.map((booth) => {
    let next = booth;
    const uploadId = HALL_TO_UPLOAD[booth.id];
    const sub = uploadId ? byUploadId.get(uploadId) : null;
    if (uploadId && !sub) console.warn(`No submission ${uploadId} for hall booth ${booth.id}`);
    if (sub) {
      next = applySubmission(booth, sub);
      applied += 1;
    }
    next = applyOverride(next, overrides[String(booth.id)]);
    if (next.quiz?.custom) quizzes += 1;
    return next;
  });

  writeFileSync(BOOTHS_PATH, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`Applied ${applied} submissions; ${quizzes} custom quizzes; wrote ${BOOTHS_PATH}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
