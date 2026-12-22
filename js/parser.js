/* ==========================================================================
   WorkoutHub — Smart Free-Text Parser, Multi-Format Importer & Exporters
   ========================================================================== */

import {
  CATEGORY_LABELS,
  DIFFICULTY_LABELS,
  createExercise,
  createWorkout,
  estimateWorkoutDuration,
  formatExercisePrescription,
  normalizeCategory,
  normalizeDifficulty,
  normalizeSource,
} from './models.js';

const TIME_UNIT_PATTERN = '(?:sek(?:unden)?\\.?|sec(?:onds)?\\.?|s|min(?:uten)?\\.?|m)';

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '');
}

function parseTimeToSeconds(valueStr, unitStr) {
  const num = Number.parseFloat(String(valueStr).replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = String(unitStr || 's').toLowerCase();
  if (unit.startsWith('m')) {
    return Math.round(num * 60);
  }
  return Math.round(num);
}

function parseClockToSeconds(minStr, secStr) {
  const mins = Number.parseInt(minStr, 10);
  const secs = Number.parseInt(secStr, 10);
  if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  return mins * 60 + secs;
}

function cleanExerciseName(str) {
  return String(str || '')
    .replace(/^[:\-–—|·•\s]+/, '')
    .replace(/[:\-–—|·•\s]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripLeadingListMarkers(line) {
  let s = String(line || '').trim();
  // Strip repeated bullet/checkbox/numbering markers at start
  for (let i = 0; i < 3; i += 1) {
    const next = s
      .replace(/^[-*•–—]+\s+/, '')
      .replace(/^\[[ xX✓✔]?\]\s*/, '')
      .replace(/^[☐☑✓✔]\s*/, '')
      .replace(/^\d+[.)]\s+/, '')
      .trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

/**
 * Detect whether a raw line looks like an exercise prescription or bulleted exercise item.
 */
function looksLikeExerciseLine(rawLine) {
  const trimmed = String(rawLine || '').trim();
  if (!trimmed) return false;
  if (/^#{1,6}\s+/.test(trimmed)) return false;
  if (/^(?:[-*•–—]\s+|\d+[.)]\s+|\[[ xX]?\]\s*|[☐☑]\s*)/.test(trimmed)) return true;

  // Sets x Reps/Time pattern (e.g. 3x12, 3 x 45s, 3 Sätze x 12)
  if (/\b\d{1,2}\s*(?:s[aä]tze|sets|runden)?\s*[x×*à]\s*\d+/i.test(trimmed)) return true;
  // Time indicator (e.g. 60s, 45 Sek., 1:30)
  if (/\b\d+\s*:\s*\d{2}\b/.test(trimmed)) return true;
  if (new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s*${TIME_UNIT_PATTERN}(?=\\s|$|[),;\\-])`, 'i').test(trimmed)) {
    // Avoid mistaking "(20 Min)" in a workout title like "Ganzkörper Express (20 Min)" for an exercise
    if (/\(\s*\d+\s*min\.?\s*\)\s*$/i.test(trimmed)) return false;
    return true;
  }
  // Reps keyword (e.g. 20 Wdh., 15 Reps)
  if (/\b\d+\s*(?:wdh\.?|wiederholungen|reps?)\b/i.test(trimmed)) return true;

  return false;
}

/**
 * Extract rest duration in seconds from a line and return { restSec, remaining }.
 */
function extractRest(text) {
  let restSec = null;
  let remaining = text;

  const patterns = [
    // (Pause 60s), (Pause: 1:30), (60s Pause), (P: 45s), (Rest 90s)
    {
      regex: /\(\s*(?:pause|p|rest)\s*:?\s*(\d+)\s*:\s*(\d{2})\s*\)/i,
      extract: (m) => parseClockToSeconds(m[1], m[2]),
    },
    {
      regex: new RegExp(`\\(\\s*(?:pause|p|rest)\\s*:?\\s*(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})?\\s*\\)`, 'i'),
      extract: (m) => parseTimeToSeconds(m[1], m[2] || 's'),
    },
    {
      regex: new RegExp(`\\(\\s*(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})\\s*(?:pause|rest)\\s*\\)`, 'i'),
      extract: (m) => parseTimeToSeconds(m[1], m[2]),
    },
    // Inline: Pause 1:30, Pause: 60s, P: 45s, Rest 60s
    {
      regex: /(?:^|[\s,·|/\-])(?:pause|p\.?|rest)\s*:?\s*(\d+)\s*:\s*(\d{2})\b/i,
      extract: (m) => parseClockToSeconds(m[1], m[2]),
    },
    {
      regex: new RegExp(`(?:^|[\\s,·|/\\-])(?:pause|rest|p:)\\s*:?\\s*(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})?(?=\\s|$|[,;)|/\\-])`, 'i'),
      extract: (m) => parseTimeToSeconds(m[1], m[2] || 's'),
    },
    // Inline: 60s Pause, 45 Sek. Pause, 1:30 Pause
    {
      regex: /(?:^|[\s,·|/\-])(\d+)\s*:\s*(\d{2})\s*(?:pause|rest)\b/i,
      extract: (m) => parseClockToSeconds(m[1], m[2]),
    },
    {
      regex: new RegExp(`(?:^|[\\s,·|/\\-])(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})\\s*(?:pause|rest)\\b`, 'i'),
      extract: (m) => parseTimeToSeconds(m[1], m[2]),
    },
  ];

  for (const { regex, extract } of patterns) {
    const match = remaining.match(regex);
    if (match) {
      const parsed = extract(match);
      if (parsed !== null) {
        restSec = parsed;
        remaining = (remaining.slice(0, match.index) + ' ' + remaining.slice(match.index + match[0].length))
          .replace(/\s{2,}/g, ' ')
          .trim();
        break;
      }
    }
  }

  return { restSec, remaining };
}

/**
 * Extract trailing notes/weights (after |, @, " - ", " — ", or trailing parentheses).
 */
function extractInlineNotes(text) {
  let remaining = text;
  const noteParts = [];

  // Trailing separator notes: | ..., @ ..., " — ...", " – ...", " - ..."
  const sepMatch = remaining.match(/\s+(?:\||@|—|–|-\s+)\s*(.+)$/);
  if (sepMatch) {
    const candidate = sepMatch[1].trim();
    // Only split off as note if the candidate does NOT itself contain the main sets×reps prescription
    const before = remaining.slice(0, sepMatch.index).trim();
    const candidateHasPrescription = /\b\d+\s*[x×]\s*\d+/i.test(candidate);
    if (before.length > 0 && !candidateHasPrescription) {
      noteParts.push(candidate);
      remaining = before;
    }
  }

  // Parenthetical notes (e.g. "(12 kg Kurzhantel)" or "(8 pro Bein)")
  remaining = remaining.replace(/\(([^()]{1,120})\)/g, (full, inner) => {
    const trimmedInner = inner.trim();
    if (!trimmedInner) return '';
    // Keep short exercise clarifications if they are part of the name? No, notes are great for weights/hints
    noteParts.unshift(trimmedInner);
    return ' ';
  });

  remaining = remaining.replace(/\s{2,}/g, ' ').trim();
  return {
    remaining,
    note: noteParts.join(' · ').trim(),
  };
}

/**
 * Parse a single exercise line into a normalized Exercise object (or null if unparseable).
 */
export function parseExerciseLine(rawLine) {
  const stripped = stripLeadingListMarkers(rawLine);
  if (!stripped || stripped.length < 2) return null;

  const { restSec, remaining: afterRest } = extractRest(stripped);
  const { remaining, note: extractedNote } = extractInlineNotes(afterRest);

  const notes = extractedNote ? [extractedNote] : [];
  let sets = 3;
  let mode = 'reps';
  let target = 12;
  let name = remaining;
  let matched = false;

  // 1) Sets × Clock Time (e.g. "3x1:30 Plank" or "Plank 3 x 1:30" or "Plank: 3 Sätze x 1:30")
  if (!matched) {
    const m = remaining.match(
      /(?:^|[\s:])(\d{1,2})\s*(?:s[aä]tze|sets|runden)?\s*[x×*à]\s*(\d{1,2})\s*:\s*(\d{2})\b/i
    );
    if (m) {
      sets = Number.parseInt(m[1], 10);
      mode = 'time';
      target = parseClockToSeconds(m[2], m[3]) || 60;
      name = remaining.slice(0, m.index) + ' ' + remaining.slice(m.index + m[0].length);
      matched = true;
    }
  }

  // 2) Sets × Time with unit (e.g. "3x45s Plank", "Plank 3 x 45 Sek.", "Plank 3 Sätze x 1 Min.")
  if (!matched) {
    const regex = new RegExp(
      `(?:^|[\\s:])(\\d{1,2})\\s*(?:s[aä]tze|sets|runden)?\\s*[x×*à]\\s*(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})(?=\\s|$|[,;.:])`,
      'i'
    );
    const m = remaining.match(regex);
    if (m) {
      sets = Number.parseInt(m[1], 10);
      mode = 'time';
      target = parseTimeToSeconds(m[2], m[3]) || 45;
      name = remaining.slice(0, m.index) + ' ' + remaining.slice(m.index + m[0].length);
      matched = true;
    }
  }

  // 3) Sets × Reps (supports ranges like 3x12-15, "Liegestütze: 3 Sätze x 12 Wdh.", "3 x 12 Liegestütze")
  if (!matched) {
    const m = remaining.match(
      /(?:^|[\s:])(\d{1,2})\s*(?:s[aä]tze|sets|runden)?\s*[x×*à]\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*(?:wdh\.?|wiederholungen|reps?)?(?=\s|$|[,;.:])/i
    );
    if (m) {
      sets = Number.parseInt(m[1], 10);
      mode = 'reps';
      target = Number.parseInt(m[2], 10);
      if (m[3]) {
        notes.unshift(`${m[2]}–${m[3]} Wdh.`);
      }
      name = remaining.slice(0, m.index) + ' ' + remaining.slice(m.index + m[0].length);
      matched = true;
    }
  }

  // 4) Single Clock Time without sets (e.g. "Plank 1:30")
  if (!matched) {
    const m = remaining.match(/(?:^|[\s:])(\d{1,2})\s*:\s*(\d{2})\b/);
    if (m) {
      sets = 1;
      mode = 'time';
      target = parseClockToSeconds(m[1], m[2]) || 60;
      name = remaining.slice(0, m.index) + ' ' + remaining.slice(m.index + m[0].length);
      matched = true;
    }
  }

  // 5) Single Time with unit without sets (e.g. "Plank 60s", "Unterarmstütz 45 Sek.", "Laufen 10 Min.")
  if (!matched) {
    const regex = new RegExp(
      `(?:^|[\\s:])(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})(?=\\s|$|[,;.:])`,
      'i'
    );
    const m = remaining.match(regex);
    if (m) {
      sets = 1;
      mode = 'time';
      target = parseTimeToSeconds(m[1], m[2]) || 45;
      name = remaining.slice(0, m.index) + ' ' + remaining.slice(m.index + m[0].length);
      matched = true;
    }
  }

  // 6) Explicit reps without sets (e.g. "Burpees 20 Wdh.", "20 Burpees")
  if (!matched) {
    const mExplicit = remaining.match(/(?:^|[\s:])(\d{1,3})\s*(?:wdh\.?|wiederholungen|reps?)(?=\s|$|[,;.:])/i);
    if (mExplicit) {
      sets = 1;
      mode = 'reps';
      target = Number.parseInt(mExplicit[1], 10);
      name = remaining.slice(0, mExplicit.index) + ' ' + remaining.slice(mExplicit.index + mExplicit[0].length);
      matched = true;
    } else {
      const mLeading = remaining.match(/^(\d{1,3})\s+([A-Za-zÄÖÜäöüß].+)$/);
      if (mLeading) {
        sets = 1;
        mode = 'reps';
        target = Number.parseInt(mLeading[1], 10);
        name = mLeading[2];
        matched = true;
      }
    }
  }

  // Clean final exercise name
  const cleanedName = cleanExerciseName(name);
  if (!cleanedName || cleanedName.length < 2) {
    return null;
  }

  // If nothing numeric was matched and the original line wasn't bulleted, still allow plain exercise names
  // with sensible defaults (3x12) so simple lists like "- Kniebeugen\n- Liegestütze" work well.
  const finalRest = restSec !== null ? restSec : mode === 'time' ? 30 : 60;

  return createExercise({
    name: cleanedName,
    mode,
    sets,
    target,
    restSec: finalRest,
    note: notes.filter(Boolean).join(' · '),
  });
}

/**
 * Infer workout category from title and exercise names.
 */
export function detectCategoryFromText(text) {
  const haystack = String(text || '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

  const rules = [
    { category: 'hiit', keywords: ['hiit', 'tabata', 'amrap', 'emom', 'burpee', 'jumping jack', 'mountain climber', 'high knees', 'intervall'] },
    { category: 'mobility', keywords: ['mobility', 'mobilitaet', 'stretch', 'dehnen', 'dehnung', 'yoga', 'flow', 'cat-cow', 'faszien', 'cooldown'] },
    { category: 'core', keywords: ['core', 'bauch', 'abs', 'rumpf', 'crunch', 'hollow body', 'russian twist', 'sit-up', 'situp', 'sixpack'] },
    { category: 'ausdauer', keywords: ['ausdauer', 'cardio', 'laufen', 'joggen', 'laufband', 'ergometer', 'rudergeraet', 'seilspringen', 'radfahren', 'sprint'] },
    { category: 'ganzkoerper', keywords: ['ganzkoerper', 'full body', 'fullbody', 'zirkel', 'circuit', 'home workout', 'home-workout', 'express'] },
    { category: 'kraft', keywords: ['kraft', 'oberkoerper', 'unterkoerper', 'beine', 'push', 'pull', 'bankdruecken', 'kniebeugen', 'kreuzheben', 'klimmzuege', 'kurzhantel', 'langhantel', 'hantel', 'rudern', 'schulterdruecken', 'bizeps', 'trizeps'] },
  ];

  let bestCategory = 'sonstiges';
  let bestScore = 0;

  for (const rule of rules) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (haystack.includes(kw)) {
        score += kw.length > 5 ? 2 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestCategory = rule.category;
    }
  }

  return bestCategory;
}

function detectDifficultyFromText(text) {
  const lower = String(text || '').toLowerCase();
  if (/\b(leicht|sanft|beginner|anfänger|anfaenger|mobilisation|regeneration)\b/.test(lower)) {
    return 'leicht';
  }
  if (/\b(intensiv|tabata|hiit|turbo|hardcore|schwer|fortgeschritten|max)\b/.test(lower)) {
    return 'intensiv';
  }
  return 'mittel';
}

/**
 * Parse a free-text / Google Keep note into a structured Workout object.
 */
export function parseWorkoutText(rawText, options = {}) {
  const cleanedText = stripBom(rawText).replace(/\r\n?/g, '\n');
  const rawLines = cleanedText.split('\n').map((l) => l.trim()).filter(Boolean);

  if (rawLines.length === 0) {
    return null;
  }

  let title = '';
  let explicitCategory = null;
  let explicitDifficulty = null;
  let explicitDuration = null;
  const noteLines = [];
  const exercises = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];

    // Skip markdown horizontal dividers
    if (/^[-*_]{3,}$/.test(line)) continue;

    // Markdown heading
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const headingText = headingMatch[1].trim();
      if (!title) {
        title = headingText;
      } else if (!/^(?:übungen|exercises|ablauf|notizen|notes)$/i.test(headingText)) {
        noteLines.push(headingText);
      }
      continue;
    }

    // Explicit metadata lines (e.g. "Kategorie: Kraft", "Notiz: Warm-up 5 Min")
    const metaMatch = line.match(/^(titel|title|kategorie|category|schwierigkeit|difficulty|dauer|duration|notiz|notizen|hinweis|notes?|warm-?up|equipment|quelle|source)\s*:\s*(.+)$/i);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      const val = metaMatch[2].trim();
      if (key === 'titel' || key === 'title') {
        title = val;
      } else if (key === 'kategorie' || key === 'category') {
        explicitCategory = normalizeCategory(val);
      } else if (key === 'schwierigkeit' || key === 'difficulty') {
        explicitDifficulty = normalizeDifficulty(val);
      } else if (key === 'dauer' || key === 'duration') {
        const durNum = Number.parseInt(val, 10);
        if (Number.isFinite(durNum) && durNum > 0) explicitDuration = durNum;
      } else if (key !== 'quelle' && key !== 'source') {
        noteLines.push(key.startsWith('warm') || key === 'equipment' ? `${metaMatch[1]}: ${val}` : val);
      }
      continue;
    }

    // Markdown metadata line from our own export ("**Kategorie:** Kraft · **Schwierigkeit:** Mittel · **Dauer:** 20 Min.")
    if (/^\*\*Kategorie:\*\*/i.test(line)) {
      const catM = line.match(/\*\*Kategorie:\*\*\s*([^·\n]+)/i);
      const diffM = line.match(/\*\*Schwierigkeit:\*\*\s*([^·\n]+)/i);
      const durM = line.match(/\*\*Dauer:\*\*\s*(\d+)/i);
      if (catM) explicitCategory = normalizeCategory(catM[1]);
      if (diffM) explicitDifficulty = normalizeDifficulty(diffM[1]);
      if (durM) explicitDuration = Number.parseInt(durM[1], 10);
      continue;
    }

    // First non-exercise line becomes the title if we don't have one yet
    if (!title && exercises.length === 0 && !looksLikeExerciseLine(line)) {
      title = line.replace(/^[*_]+|[*_]+$/g, '').trim();
      continue;
    }

    // Parse exercise line
    const ex = parseExerciseLine(line);
    if (ex) {
      exercises.push(ex);
    }
  }

  if (exercises.length === 0) {
    return null;
  }

  const finalTitle = title || options.fallbackTitle || 'Importiertes Workout';
  const combinedForDetection = [
    finalTitle,
    ...(options.labels || []),
    ...exercises.map((e) => e.name),
    ...noteLines,
  ].join(' ');

  const category = explicitCategory || detectCategoryFromText(combinedForDetection);
  const difficulty = explicitDifficulty || detectDifficultyFromText(combinedForDetection);
  const durationMin = explicitDuration || estimateWorkoutDuration(exercises);

  return createWorkout({
    title: finalTitle,
    category,
    difficulty,
    durationMin,
    source: normalizeSource(options.source || 'keep'),
    notes: noteLines.join('\n'),
    exercises,
  });
}

// ============================================================================
// Multi-Format File Importer (.txt, .md, .json, .csv)
// ============================================================================

function filenameToTitle(filename) {
  return String(filename || 'Importiertes Workout')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim() || 'Importiertes Workout';
}

function splitMarkdownBlocks(rawText) {
  const normalized = stripBom(rawText).replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  // First split on explicit horizontal rules (---) on their own line
  const byRule = normalized
    .split(/\n\s*---+\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Within each block, also split if there are multiple top-level "# " headings
  const result = [];
  for (const chunk of byRule) {
    const h1Matches = [...chunk.matchAll(/^#\s+.+$/gm)];
    if (h1Matches.length > 1) {
      for (let i = 0; i < h1Matches.length; i += 1) {
        const start = h1Matches[i].index;
        const end = i + 1 < h1Matches.length ? h1Matches[i + 1].index : chunk.length;
        const sub = chunk.slice(start, end).trim();
        if (sub) result.push(sub);
      }
    } else {
      result.push(chunk);
    }
  }
  return result;
}

function parseGoogleKeepObject(obj, fallbackTitle) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.isTrashed === true) return null;

  const title = String(obj.title || '').trim() || fallbackTitle;
  const labels = Array.isArray(obj.labels)
    ? obj.labels.map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
    : [];

  let bodyLines = [];
  if (Array.isArray(obj.listContent) && obj.listContent.length > 0) {
    bodyLines = obj.listContent
      .map((item) => String(item?.text || '').trim())
      .filter(Boolean);
  } else if (typeof obj.textContent === 'string' && obj.textContent.trim()) {
    bodyLines = obj.textContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }

  if (bodyLines.length === 0) return null;

  const composed = `# ${title}\n${bodyLines.join('\n')}`;
  return parseWorkoutText(composed, {
    source: 'keep',
    fallbackTitle: title,
    labels,
  });
}

function isGoogleKeepShape(obj) {
  return (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    ('textContent' in obj || 'listContent' in obj) &&
    !Array.isArray(obj.exercises)
  );
}

function parseJsonContent(content, filename) {
  const fallbackTitle = filenameToTitle(filename);
  const parsed = JSON.parse(stripBom(content));
  const workouts = [];
  let history = [];

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isGoogleKeepShape(item)) {
        const w = parseGoogleKeepObject(item, fallbackTitle);
        if (w) workouts.push(w);
      } else if (item && typeof item === 'object' && Array.isArray(item.exercises)) {
        workouts.push(createWorkout({ ...item, source: item.source || 'drive' }));
      }
    }
    return { workouts, history, format: 'json' };
  }

  if (parsed && typeof parsed === 'object') {
    // WorkoutHub Backup format { workouts: [...], history?: [...] }
    if (Array.isArray(parsed.workouts)) {
      for (const w of parsed.workouts) {
        if (w && typeof w === 'object') {
          workouts.push(createWorkout(w));
        }
      }
      if (Array.isArray(parsed.history)) {
        history = parsed.history;
      }
      return { workouts, history, format: 'json' };
    }

    // Google Keep Takeout single note
    if (isGoogleKeepShape(parsed)) {
      const w = parseGoogleKeepObject(parsed, fallbackTitle);
      if (w) workouts.push(w);
      return { workouts, history, format: 'keep-json' };
    }

    // Single Workout object
    if (Array.isArray(parsed.exercises)) {
      workouts.push(createWorkout({ ...parsed, source: parsed.source || 'drive' }));
      return { workouts, history, format: 'json' };
    }
  }

  throw new Error('JSON-Struktur wurde nicht als Workout, Backup oder Google-Notiz erkannt.');
}

/**
 * Parse CSV with automatic delimiter detection (comma or semicolon) and RFC4180 quotes.
 */
function parseCsvRows(text) {
  const cleaned = stripBom(text).replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return [];

  const firstLine = cleaned.split('\n')[0] || '';
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const delimiter = semicolons > commas ? ';' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"' && cleaned[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseCsvContent(content, filename) {
  const rows = parseCsvRows(content);
  if (rows.length < 2) {
    throw new Error('CSV-Datei benötigt eine Kopfzeile und mindestens eine Übungszeile.');
  }

  const headers = rows[0].map((h) =>
    h
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/[^a-z0-9]/g, '')
  );

  const findCol = (aliases) => headers.findIndex((h) => aliases.includes(h));

  const idxWorkout = findCol(['workout', 'titel', 'title', 'plan', 'workoutname', 'trainingsplan']);
  let idxExercise = findCol(['uebung', 'ubung', 'exercise', 'exercisename', 'bewegung', 'activity']);
  if (idxExercise < 0) {
    idxExercise = findCol(['name']);
  }
  const idxSets = findCol(['saetze', 'satze', 'sets', 'runden', 'rounds']);
  const idxReps = findCol(['wiederholungen', 'wdh', 'reps', 'ziel', 'target', 'anzahl']);
  const idxTime = findCol(['zeit', 'dauer', 'duration', 'sekunden', 'seconds', 'sec', 'time', 'zeitsek', 'zeits']);
  const idxRest = findCol(['pause', 'rest', 'pauses', 'pausesek', 'restsec', 'restseconds', 'pausenzeit']);
  const idxNote = findCol(['notiz', 'notizen', 'note', 'notes', 'gewicht', 'weight', 'hinweis', 'kommentar']);
  const idxCategory = findCol(['kategorie', 'category', 'typ', 'type']);
  const idxDifficulty = findCol(['schwierigkeit', 'difficulty', 'level']);

  if (idxExercise < 0) {
    throw new Error('Keine Übungsspalte in der CSV-Datei gefunden (z. B. "Übung" oder "Exercise").');
  }

  const fallbackTitle = filenameToTitle(filename);
  const grouped = new Map();

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const exName = (row[idxExercise] || '').trim();
    if (!exName) continue;

    const workoutTitle = (idxWorkout >= 0 && row[idxWorkout] ? row[idxWorkout].trim() : '') || fallbackTitle;
    if (!grouped.has(workoutTitle)) {
      grouped.set(workoutTitle, {
        title: workoutTitle,
        category: idxCategory >= 0 && row[idxCategory] ? normalizeCategory(row[idxCategory]) : null,
        difficulty: idxDifficulty >= 0 && row[idxDifficulty] ? normalizeDifficulty(row[idxDifficulty]) : null,
        exercises: [],
      });
    }

    const group = grouped.get(workoutTitle);
    const rawSets = idxSets >= 0 ? Number.parseInt(row[idxSets], 10) : 3;
    const rawRepsStr = idxReps >= 0 ? String(row[idxReps] || '').trim() : '';
    const rawTimeStr = idxTime >= 0 ? String(row[idxTime] || '').trim() : '';
    const rawRestStr = idxRest >= 0 ? String(row[idxRest] || '').trim() : '';
    const rawNote = idxNote >= 0 ? String(row[idxNote] || '').trim() : '';

    let mode = 'reps';
    let target = 12;

    if (rawTimeStr) {
      const clockM = rawTimeStr.match(/^(\d+)\s*:\s*(\d{2})$/);
      const unitM = rawTimeStr.match(/^(\d+(?:[.,]\d+)?)\s*([a-zA-Zäöü.]+)?$/);
      if (clockM) {
        mode = 'time';
        target = parseClockToSeconds(clockM[1], clockM[2]) || 45;
      } else if (unitM) {
        mode = 'time';
        target = parseTimeToSeconds(unitM[1], unitM[2] || 's') || 45;
      }
    } else if (rawRepsStr) {
      const timeInReps = rawRepsStr.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(${TIME_UNIT_PATTERN})$`, 'i'));
      const clockInReps = rawRepsStr.match(/^(\d+)\s*:\s*(\d{2})$/);
      if (clockInReps) {
        mode = 'time';
        target = parseClockToSeconds(clockInReps[1], clockInReps[2]) || 45;
      } else if (timeInReps) {
        mode = 'time';
        target = parseTimeToSeconds(timeInReps[1], timeInReps[2]) || 45;
      } else {
        const repNum = Number.parseInt(rawRepsStr, 10);
        if (Number.isFinite(repNum) && repNum > 0) {
          mode = 'reps';
          target = repNum;
        }
      }
    }

    let restSec = mode === 'time' ? 30 : 60;
    if (rawRestStr) {
      const restClock = rawRestStr.match(/^(\d+)\s*:\s*(\d{2})$/);
      const restUnit = rawRestStr.match(/^(\d+(?:[.,]\d+)?)\s*([a-zA-Zäöü.]+)?$/);
      if (restClock) {
        restSec = parseClockToSeconds(restClock[1], restClock[2]) ?? restSec;
      } else if (restUnit) {
        restSec = parseTimeToSeconds(restUnit[1], restUnit[2] || 's') ?? restSec;
      }
    }

    group.exercises.push(
      createExercise({
        name: exName,
        mode,
        sets: Number.isFinite(rawSets) && rawSets > 0 ? rawSets : 3,
        target,
        restSec,
        note: rawNote,
      })
    );
  }

  const workouts = [];
  for (const group of grouped.values()) {
    if (group.exercises.length === 0) continue;
    const textHint = `${group.title} ${group.exercises.map((e) => e.name).join(' ')}`;
    workouts.push(
      createWorkout({
        title: group.title,
        category: group.category || detectCategoryFromText(textHint),
        difficulty: group.difficulty || detectDifficultyFromText(textHint),
        source: 'drive',
        exercises: group.exercises,
      })
    );
  }

  return { workouts, history: [], format: 'csv' };
}

/**
 * Import a file (.txt, .md, .json, .csv) into one or more structured Workout objects.
 */
export function parseImportedFile(filename, content) {
  const ext = String(filename || '')
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/)?.[1] || 'txt';

  if (ext === 'json') {
    return parseJsonContent(content, filename);
  }

  if (ext === 'csv') {
    return parseCsvContent(content, filename);
  }

  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    const blocks = splitMarkdownBlocks(content);
    const fallbackTitle = filenameToTitle(filename);
    const workouts = [];

    for (let i = 0; i < blocks.length; i += 1) {
      const blockFallback = blocks.length > 1 ? `${fallbackTitle} (${i + 1})` : fallbackTitle;
      const w = parseWorkoutText(blocks[i], {
        source: 'drive',
        fallbackTitle: blockFallback,
      });
      if (w) workouts.push(w);
    }

    if (workouts.length === 0) {
      throw new Error('In der Textdatei wurden keine Übungen erkannt.');
    }

    return { workouts, history: [], format: ext };
  }

  throw new Error(`Nicht unterstütztes Dateiformat (.${ext}). Erlaubt: .txt, .md, .json, .csv.`);
}

// ============================================================================
// Exporters (Markdown & JSON)
// ============================================================================

export function exportWorkoutToMarkdown(workout) {
  const lines = [];
  lines.push(`# ${workout.title}`);
  lines.push(
    `**Kategorie:** ${CATEGORY_LABELS[workout.category] || 'Sonstiges'} · ` +
    `**Schwierigkeit:** ${DIFFICULTY_LABELS[workout.difficulty] || 'Mittel'} · ` +
    `**Dauer:** ${workout.durationMin} Min.`
  );

  if (workout.notes) {
    lines.push('');
    lines.push(`Notiz: ${workout.notes.replace(/\n+/g, ' ')}`);
  }

  lines.push('');
  for (const ex of workout.exercises || []) {
    const presc = formatExercisePrescription(ex);
    const restPart = ex.restSec > 0 ? ` (Pause ${ex.restSec}s)` : '';
    const notePart = ex.note ? ` | ${ex.note}` : '';
    lines.push(`- ${ex.name} ${presc}${restPart}${notePart}`);
  }

  return lines.join('\n') + '\n';
}

export function exportAllToMarkdown(workouts = []) {
  if (!Array.isArray(workouts) || workouts.length === 0) {
    return '# WorkoutHub Sammlung\n\nNoch keine Workouts vorhanden.\n';
  }
  return workouts.map((w) => exportWorkoutToMarkdown(w).trim()).join('\n\n---\n\n') + '\n';
}

export function exportBackupJson(backupObj) {
  return JSON.stringify(backupObj, null, 2) + '\n';
}
