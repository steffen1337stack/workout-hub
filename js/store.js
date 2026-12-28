/* ==========================================================================
   WorkoutHub — LocalStorage Persistence, CRUD, Statistics & Backup Store
   ========================================================================== */

import {
  createWorkout,
  createHistoryEntry,
  getDefaultSeedWorkouts,
} from './models.js';
import {
  DEFAULT_PLAYER_TIMING,
  normalizePlayerTiming,
} from './player-flow.js';
import { generateId, toLocalDateKey } from './utils.js';

export const DATA_STORAGE_KEY = 'workouthub.data.v1';
export const PREFS_STORAGE_KEY = 'workouthub.prefs.v1';
export const SCHEMA_VERSION = 6;

const BLOCK_MIGRATION_IDS = new Set(['drive-002', 'drive-005', 'drive-012', 'drive-016']);
const V6_APPEND_IDS = ['custom-emom-oddeven'];

const WEEKDAY_SHORT_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

export class MemoryStorage {
  constructor() {
    this._map = new Map();
  }
  getItem(key) {
    return this._map.has(key) ? this._map.get(key) : null;
  }
  setItem(key, value) {
    this._map.set(key, String(value));
  }
  removeItem(key) {
    this._map.delete(key);
  }
  clear() {
    this._map.clear();
  }
}

function getDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback below if storage access is denied
  }
  return new MemoryStorage();
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class WorkoutStore {
  constructor({ storage = getDefaultStorage(), seedDefaults = true } = {}) {
    this._storage = storage;
    this._seedDefaults = seedDefaults;
    this._state = {
      schemaVersion: SCHEMA_VERSION,
      seeded: false,
      workouts: [],
      history: [],
    };
    this._prefs = {
      theme: null,
      audioEnabled: true,
      playerTiming: { ...DEFAULT_PLAYER_TIMING },
    };
  }

  /**
   * Load data and preferences from storage. Seeds starter workouts on first launch.
   */
  load() {
    this._loadPrefs();

    let raw;
    try {
      raw = this._storage.getItem(DATA_STORAGE_KEY);
    } catch (err) {
      throw new Error(`Lokaler Speicher nicht lesbar: ${err?.message || 'Zugriff verweigert'}`);
    }

    if (!raw) {
      this._state = {
        schemaVersion: SCHEMA_VERSION,
        seeded: true,
        workouts: this._seedDefaults ? getDefaultSeedWorkouts() : [],
        history: [],
      };
      this._persist();
      return this.getSnapshot();
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Gespeicherte Workout-Daten sind beschädigt (ungültiges JSON).');
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Ungültige Datenstruktur im lokalen Speicher.');
    }

    let workouts = Array.isArray(parsed.workouts)
      ? parsed.workouts.map((w) => createWorkout(w))
      : [];
    const history = Array.isArray(parsed.history)
      ? parsed.history.map((h) => createHistoryEntry(h))
      : [];

    const storedVersion = Number(parsed.schemaVersion) || 1;
    let migrated = false;

    // Upgrade v1 (demo seed workouts) -> v2 (imported Google Drive workouts) without losing user data
    if (storedVersion < 2 && this._seedDefaults) {
      const customWorkouts = workouts.filter((w) => !w.id.startsWith('seed-'));
      const existingIds = new Set(customWorkouts.map((w) => w.id));
      const existingTitles = new Set(customWorkouts.map((w) => w.title.trim().toLowerCase()));
      const driveSeeds = getDefaultSeedWorkouts().filter(
        (w) => !existingIds.has(w.id) && !existingTitles.has(w.title.trim().toLowerCase())
      );
      workouts = [...customWorkouts, ...driveSeeds];
      migrated = true;
    }

    // Upgrade v2/v3 -> v4: sync the 3 Core Burn variants (without Crocodile Walk warm-up)
    if (storedVersion >= 2 && storedVersion < 4 && this._seedDefaults) {
      const freshById = new Map(
        getDefaultSeedWorkouts()
          .filter((w) => w.id.startsWith('custom-croc-'))
          .map((w) => [w.id, w])
      );
      const seenIds = new Set();
      workouts = workouts.map((w) => {
        if (freshById.has(w.id)) {
          seenIds.add(w.id);
          if (w.userEdited) return w;
          return createWorkout({
            ...freshById.get(w.id),
            favorite: w.favorite,
            lastCompletedAt: w.lastCompletedAt,
          });
        }
        return w;
      });
      const missing = [...freshById.values()].filter((w) => !seenIds.has(w.id));
      if (missing.length > 0) {
        workouts = [...missing, ...workouts];
      }
      migrated = true;
    }

    // Upgrade v4 -> v5: non-destructively upgrade drive-002, drive-005, drive-012, drive-016 to structured blocks
    if (storedVersion < 5 && this._seedDefaults) {
      const freshBlockWorkouts = new Map(
        getDefaultSeedWorkouts()
          .filter((w) => BLOCK_MIGRATION_IDS.has(w.id) && Array.isArray(w.blocks) && w.blocks.length > 0)
          .map((w) => [w.id, w])
      );
      workouts = workouts.map((w) => {
        const hasOwnBlocks = Array.isArray(w.blocks) && w.blocks.length > 0;
        if (!w.userEdited && !hasOwnBlocks && freshBlockWorkouts.has(w.id)) {
          migrated = true;
          return createWorkout({
            ...freshBlockWorkouts.get(w.id),
            favorite: w.favorite,
            lastCompletedAt: w.lastCompletedAt,
          });
        }
        return w;
      });
      if (storedVersion < 5) {
        migrated = true;
      }
    }

    // Upgrade v5 -> v6: purely additive (append-only) — adds custom-emom-oddeven only if ID & title do not yet exist
    if (storedVersion < 6 && this._seedDefaults) {
      const existingIds = new Set(workouts.map((w) => w.id));
      const existingTitles = new Set(workouts.map((w) => w.title.trim().toLowerCase()));
      const seedsToAppend = getDefaultSeedWorkouts().filter(
        (w) =>
          V6_APPEND_IDS.includes(w.id) &&
          !existingIds.has(w.id) &&
          !existingTitles.has(w.title.trim().toLowerCase())
      );
      if (seedsToAppend.length > 0) {
        workouts = [...seedsToAppend, ...workouts];
      }
      migrated = true;
    }

    this._state = {
      schemaVersion: SCHEMA_VERSION,
      seeded: parsed.seeded !== false,
      workouts,
      history,
    };

    if (migrated) {
      this._persist();
    }

    return this.getSnapshot();
  }

  _loadPrefs() {
    try {
      const raw = this._storage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (parsed.theme === 'light' || parsed.theme === 'dark') {
          this._prefs.theme = parsed.theme;
        }
        if (typeof parsed.audioEnabled === 'boolean') {
          this._prefs.audioEnabled = parsed.audioEnabled;
        }
        if (parsed.playerTiming && typeof parsed.playerTiming === 'object') {
          this._prefs.playerTiming = normalizePlayerTiming(parsed.playerTiming);
        }
      }
    } catch {
      // Ignore corrupt preferences and keep defaults
    }
  }

  _persist() {
    try {
      this._storage.setItem(DATA_STORAGE_KEY, JSON.stringify(this._state));
    } catch (err) {
      throw new Error(`Speichern fehlgeschlagen (Speicher voll oder gesperrt): ${err?.message || ''}`.trim());
    }
  }

  _persistPrefs() {
    try {
      this._storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(this._prefs));
    } catch {
      // Non-fatal for preferences
    }
  }

  getSnapshot() {
    return {
      workouts: clone(this._state.workouts),
      history: clone(this._state.history),
    };
  }

  // --------------------------------------------------------------------------
  // Preferences
  // --------------------------------------------------------------------------

  getTheme() {
    return this._prefs.theme;
  }

  setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    this._prefs.theme = theme;
    this._persistPrefs();
  }

  getAudioEnabled() {
    return this._prefs.audioEnabled;
  }

  setAudioEnabled(enabled) {
    this._prefs.audioEnabled = Boolean(enabled);
    this._persistPrefs();
  }

  getPlayerTiming() {
    return { ...this._prefs.playerTiming };
  }

  setPlayerTiming(partialTiming) {
    this._prefs.playerTiming = normalizePlayerTiming({
      ...this._prefs.playerTiming,
      ...(partialTiming || {}),
    });
    this._persistPrefs();
    return this.getPlayerTiming();
  }

  // --------------------------------------------------------------------------
  // Workouts CRUD
  // --------------------------------------------------------------------------

  getWorkouts() {
    return clone(this._state.workouts);
  }

  getWorkoutById(id) {
    const found = this._state.workouts.find((w) => w.id === id);
    return found ? clone(found) : null;
  }

  saveWorkout(workoutInput) {
    const nowIso = new Date().toISOString();
    const existingIndex = workoutInput.id
      ? this._state.workouts.findIndex((w) => w.id === workoutInput.id)
      : -1;

    if (existingIndex >= 0) {
      const prev = this._state.workouts[existingIndex];
      const updated = createWorkout({
        ...prev,
        ...workoutInput,
        id: prev.id,
        userEdited: true,
        createdAt: prev.createdAt,
        lastCompletedAt: workoutInput.lastCompletedAt !== undefined ? workoutInput.lastCompletedAt : prev.lastCompletedAt,
        updatedAt: nowIso,
      });
      this._state.workouts[existingIndex] = updated;
      this._persist();
      return clone(updated);
    }

    const created = createWorkout({
      ...workoutInput,
      id: workoutInput.id || generateId('w'),
      userEdited: true,
      createdAt: workoutInput.createdAt || nowIso,
      updatedAt: nowIso,
    });
    this._state.workouts.unshift(created);
    this._persist();
    return clone(created);
  }

  duplicateWorkout(id) {
    const original = this._state.workouts.find((w) => w.id === id);
    if (!original) return null;

    const nowIso = new Date().toISOString();
    const cloned = clone(original);
    const duplicatedBlocks = Array.isArray(cloned.blocks) && cloned.blocks.length > 0
      ? cloned.blocks.map((b) => {
          const dupSlots =
            Array.isArray(b.emomSlots) && b.emomSlots.length >= 2
              ? b.emomSlots.map((slot) => ({
                  ...slot,
                  id: generateId('slot'),
                  exercises: (slot.exercises || []).map((ex) => ({ ...ex, id: generateId('ex') })),
                }))
              : null;
          return {
            ...b,
            id: generateId('blk'),
            emomSlots: dupSlots,
            exercises: dupSlots
              ? dupSlots.flatMap((s) => s.exercises)
              : (b.exercises || []).map((ex) => ({ ...ex, id: generateId('ex') })),
          };
        })
      : undefined;

    const copy = createWorkout({
      ...cloned,
      id: generateId('w'),
      title: `${original.title} (Kopie)`,
      favorite: false,
      userEdited: true,
      lastCompletedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      blocks: duplicatedBlocks,
      exercises: duplicatedBlocks
        ? duplicatedBlocks.flatMap((b) => b.exercises)
        : original.exercises.map((ex) => ({
            ...ex,
            id: generateId('ex'),
          })),
    });

    this._state.workouts.unshift(copy);
    this._persist();
    return clone(copy);
  }

  deleteWorkout(id) {
    const prevLen = this._state.workouts.length;
    this._state.workouts = this._state.workouts.filter((w) => w.id !== id);
    if (this._state.workouts.length === prevLen) return false;
    this._persist();
    return true;
  }

  toggleFavorite(id) {
    const workout = this._state.workouts.find((w) => w.id === id);
    if (!workout) return null;
    workout.favorite = !workout.favorite;
    workout.updatedAt = new Date().toISOString();
    this._persist();
    return clone(workout);
  }

  hasDuplicateTitle(title) {
    const norm = String(title || '').trim().toLowerCase();
    if (!norm) return false;
    return this._state.workouts.some((w) => w.title.trim().toLowerCase() === norm);
  }

  importWorkouts(workoutsList = []) {
    if (!Array.isArray(workoutsList) || workoutsList.length === 0) {
      return [];
    }

    const nowIso = new Date().toISOString();
    const added = [];
    for (const raw of workoutsList) {
      const normalized = createWorkout({
        ...raw,
        id: generateId('w'),
        createdAt: nowIso,
        updatedAt: nowIso,
        exercises: Array.isArray(raw.exercises)
          ? raw.exercises.map((ex) => ({ ...ex, id: generateId('ex') }))
          : [],
      });
      this._state.workouts.unshift(normalized);
      added.push(clone(normalized));
    }

    this._persist();
    return added;
  }

  // --------------------------------------------------------------------------
  // History CRUD
  // --------------------------------------------------------------------------

  getHistory() {
    return clone(this._state.history).sort(
      (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime()
    );
  }

  addHistoryEntry(entryInput) {
    const entry = createHistoryEntry(entryInput);
    this._state.history.unshift(entry);

    if (entry.workoutId) {
      const workout = this._state.workouts.find((w) => w.id === entry.workoutId);
      if (workout) {
        const prevMs = workout.lastCompletedAt ? new Date(workout.lastCompletedAt).getTime() : 0;
        const currMs = new Date(entry.completedAt).getTime();
        if (currMs >= prevMs) {
          workout.lastCompletedAt = entry.completedAt;
        }
      }
    }

    this._persist();
    return clone(entry);
  }

  deleteHistoryEntry(id) {
    const prevLen = this._state.history.length;
    this._state.history = this._state.history.filter((h) => h.id !== id);
    if (this._state.history.length === prevLen) return false;
    this._persist();
    return true;
  }

  // --------------------------------------------------------------------------
  // KPIs & 7-Day Activity Statistics
  // --------------------------------------------------------------------------

  getStats(nowInput = new Date()) {
    const now = nowInput instanceof Date ? new Date(nowInput.getTime()) : new Date(nowInput);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    // Start of current ISO calendar week (Monday 00:00 local)
    const dayOfWeek = todayStart.getDay(); // 0=Sun, 1=Mon, ...
    const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const mondayStart = new Date(todayStart);
    mondayStart.setDate(todayStart.getDate() - diffToMonday);
    const nextMondayStart = new Date(mondayStart);
    nextMondayStart.setDate(mondayStart.getDate() + 7);

    let totalMinutes = 0;
    let weekWorkouts = 0;
    const dayMap = new Map(); // dateKey -> { minutes, count }

    for (const entry of this._state.history) {
      const date = new Date(entry.completedAt);
      if (Number.isNaN(date.getTime())) continue;

      const mins = Math.max(1, Math.round(Number(entry.durationMin) || 0));
      totalMinutes += mins;

      if (date >= mondayStart && date < nextMondayStart) {
        weekWorkouts += 1;
      }

      const key = toLocalDateKey(date);
      const agg = dayMap.get(key) || { minutes: 0, count: 0 };
      agg.minutes += mins;
      agg.count += 1;
      dayMap.set(key, agg);
    }

    // Build rolling 7-day buckets (from 6 days ago to today)
    const daily7Days = [];
    let last7DaysWorkouts = 0;
    let last7DaysMinutes = 0;
    let maxDayMinutes = 0;

    for (let offset = 6; offset >= 0; offset -= 1) {
      const d = new Date(todayStart);
      d.setDate(todayStart.getDate() - offset);
      const key = toLocalDateKey(d);
      const agg = dayMap.get(key) || { minutes: 0, count: 0 };
      last7DaysWorkouts += agg.count;
      last7DaysMinutes += agg.minutes;
      if (agg.minutes > maxDayMinutes) {
        maxDayMinutes = agg.minutes;
      }
      daily7Days.push({
        dateKey: key,
        weekdayLabel: WEEKDAY_SHORT_DE[d.getDay()],
        minutes: agg.minutes,
        count: agg.count,
        isToday: offset === 0,
        pct: 0,
      });
    }

    for (const bucket of daily7Days) {
      if (bucket.minutes > 0 && maxDayMinutes > 0) {
        bucket.pct = Math.max(12, Math.round((bucket.minutes / maxDayMinutes) * 100));
      } else {
        bucket.pct = 0;
      }
    }

    // Consecutive active day streak (ending today, or yesterday if none logged today yet)
    const streakDays = this._computeDayStreak(dayMap, todayStart);

    return {
      libraryCount: this._state.workouts.length,
      totalWorkouts: this._state.history.length,
      weekWorkouts,
      last7DaysWorkouts,
      last7DaysMinutes,
      totalMinutes,
      streakDays,
      daily7Days,
    };
  }

  _computeDayStreak(dayMap, todayStart) {
    const todayKey = toLocalDateKey(todayStart);
    const cursor = new Date(todayStart);

    if (!dayMap.has(todayKey)) {
      cursor.setDate(cursor.getDate() - 1);
      if (!dayMap.has(toLocalDateKey(cursor))) {
        return 0;
      }
    }

    let streak = 0;
    while (dayMap.has(toLocalDateKey(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  // --------------------------------------------------------------------------
  // Backup Export & Restore
  // --------------------------------------------------------------------------

  exportBackup() {
    return {
      app: 'WorkoutHub',
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      workouts: clone(this._state.workouts),
      history: clone(this._state.history),
    };
  }

  restoreBackup(backupData, { merge = true } = {}) {
    if (!backupData || typeof backupData !== 'object') {
      throw new Error('Ungültige Backup-Datei: Kein JSON-Objekt.');
    }

    const incomingWorkoutsRaw = Array.isArray(backupData)
      ? backupData
      : Array.isArray(backupData.workouts)
        ? backupData.workouts
        : null;

    const incomingHistoryRaw = Array.isArray(backupData.history) ? backupData.history : [];

    if (!incomingWorkoutsRaw && incomingHistoryRaw.length === 0) {
      throw new Error('Die Backup-Datei enthält keine gültigen Workouts oder Verlaufsdaten.');
    }

    const incomingWorkouts = (incomingWorkoutsRaw || []).map((w) => createWorkout(w));
    const incomingHistory = incomingHistoryRaw.map((h) => createHistoryEntry(h));

    if (!merge) {
      this._state = {
        schemaVersion: SCHEMA_VERSION,
        seeded: true,
        workouts: incomingWorkouts,
        history: incomingHistory,
      };
      this._persist();
      return {
        workoutsAdded: incomingWorkouts.length,
        workoutsUpdated: 0,
        historyAdded: incomingHistory.length,
      };
    }

    let workoutsAdded = 0;
    let workoutsUpdated = 0;
    let historyAdded = 0;

    const existingWorkoutById = new Map(this._state.workouts.map((w, idx) => [w.id, idx]));
    for (const w of incomingWorkouts) {
      if (existingWorkoutById.has(w.id)) {
        this._state.workouts[existingWorkoutById.get(w.id)] = w;
        workoutsUpdated += 1;
      } else {
        this._state.workouts.push(w);
        existingWorkoutById.set(w.id, this._state.workouts.length - 1);
        workoutsAdded += 1;
      }
    }

    const existingHistoryIds = new Set(this._state.history.map((h) => h.id));
    for (const h of incomingHistory) {
      if (!existingHistoryIds.has(h.id)) {
        this._state.history.push(h);
        existingHistoryIds.add(h.id);
        historyAdded += 1;
      }
    }

    this._persist();
    return { workoutsAdded, workoutsUpdated, historyAdded };
  }
}
