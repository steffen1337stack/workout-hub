/* ==========================================================================
   WorkoutHub — Data Models, Normalization, Duration Estimation & Seed Data
   ========================================================================== */

import { clamp, generateId } from './utils.js';
import { DRIVE_WORKOUTS } from './drive-workouts.js';

export const CATEGORY_LABELS = Object.freeze({
  kraft: 'Kraft',
  hiit: 'HIIT',
  ausdauer: 'Ausdauer',
  mobility: 'Mobility',
  ganzkoerper: 'Ganzkörper',
  core: 'Core',
  sonstiges: 'Sonstiges',
});

export const DIFFICULTY_LABELS = Object.freeze({
  leicht: 'Leicht',
  mittel: 'Mittel',
  intensiv: 'Intensiv',
});

export const SOURCE_LABELS = Object.freeze({
  manual: 'Manuell',
  keep: 'Google Notizen',
  drive: 'Google Drive',
});

export const EFFORT_META = Object.freeze({
  easy: { label: 'Leicht', badgeClass: 'badge--success' },
  good: { label: 'Genau richtig', badgeClass: 'badge--primary' },
  hard: { label: 'Intensiv', badgeClass: 'badge--warning' },
});

export function normalizeCategory(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

  if (raw in CATEGORY_LABELS) return raw;
  if (raw.includes('kraft') || raw.includes('strength') || raw.includes('oberkoerper') || raw.includes('beine') || raw.includes('push') || raw.includes('pull')) {
    return 'kraft';
  }
  if (raw.includes('hiit') || raw.includes('tabata') || raw.includes('intervall')) {
    return 'hiit';
  }
  if (raw.includes('ausdauer') || raw.includes('cardio') || raw.includes('lauf') || raw.includes('run')) {
    return 'ausdauer';
  }
  if (raw.includes('mobil') || raw.includes('stretch') || raw.includes('dehn') || raw.includes('yoga') || raw.includes('flex')) {
    return 'mobility';
  }
  if (raw.includes('ganzkoerper') || raw.includes('full body') || raw.includes('fullbody') || raw.includes('zirkel')) {
    return 'ganzkoerper';
  }
  if (raw.includes('core') || raw.includes('bauch') || raw.includes('abs') || raw.includes('rumpf')) {
    return 'core';
  }
  return 'sonstiges';
}

export function normalizeDifficulty(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw in DIFFICULTY_LABELS) return raw;
  if (raw === 'easy' || raw === 'anfänger' || raw === 'anfaenger' || raw === 'beginner' || raw === 'sanft') {
    return 'leicht';
  }
  if (raw === 'hard' || raw === 'schwer' || raw === 'fortgeschritten' || raw === 'advanced' || raw === 'intense') {
    return 'intensiv';
  }
  return 'mittel';
}

export function normalizeSource(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'keep' || raw === 'google-keep' || raw === 'google notizen' || raw === 'notizen' || raw === 'notes') {
    return 'keep';
  }
  if (raw === 'drive' || raw === 'google-drive' || raw === 'google drive' || raw === 'file' || raw === 'import') {
    return 'drive';
  }
  return 'manual';
}

export function normalizeEffort(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw in EFFORT_META) return raw;
  if (raw === 'leicht') return 'easy';
  if (raw === 'intensiv' || raw === 'schwer') return 'hard';
  return 'good';
}

export function normalizeBlockType(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'amrap') return 'amrap';
  if (raw === 'emom') return 'emom';
  return 'hiit';
}

const DEFAULT_EMOM_SLOT_LABELS = Object.freeze([
  'Minute A · Ungerade',
  'Minute B · Gerade',
]);

export function createBlock(input = {}) {
  const type = normalizeBlockType(input.type);
  const defaultTitle = type === 'amrap' ? 'AMRAP-Block' : type === 'emom' ? 'EMOM' : 'HIIT-Block';
  const defaultDurationMin = type === 'emom' ? 2 : 10;

  let emomSlots = null;
  let exercises;

  if (type === 'emom' && Array.isArray(input.emomSlots) && input.emomSlots.length >= 2) {
    emomSlots = input.emomSlots.map((slot, idx) => ({
      id: slot && slot.id ? String(slot.id) : generateId('slot'),
      label:
        String(slot?.label || '').trim() ||
        DEFAULT_EMOM_SLOT_LABELS[idx] ||
        `Minute ${String.fromCharCode(65 + idx)}`,
      exercises: Array.isArray(slot?.exercises)
        ? slot.exercises.filter(Boolean).map((ex) => createExercise(ex))
        : [],
    }));
    exercises = emomSlots.flatMap((s) => s.exercises);
  } else {
    exercises = Array.isArray(input.exercises)
      ? input.exercises.filter(Boolean).map((ex) => createExercise(ex))
      : [];
  }

  return {
    id: input.id ? String(input.id) : generateId('blk'),
    type,
    title: String(input.title || '').trim() || defaultTitle,
    durationMin: Math.round(clamp(input.durationMin ?? defaultDurationMin, 1, 120)),
    workSec: Math.round(clamp(input.workSec ?? 0, 0, 600)),
    restSec: Math.round(clamp(input.restSec ?? 15, 0, 600)),
    rounds: Math.round(clamp(input.rounds ?? 1, 1, 20)),
    restAfterBlockSec: Math.round(clamp(input.restAfterBlockSec ?? 60, 0, 600)),
    emomSlots,
    exercises,
  };
}

/**
 * Return true if the workout explicitly defines multi-block or AMRAP/EMOM/circuit structure.
 */
export function hasStructuredBlocks(workout) {
  if (!workout || !Array.isArray(workout.blocks) || workout.blocks.length === 0) {
    return false;
  }
  if (workout.blocks.length > 1) return true;
  const only = workout.blocks[0];
  return Boolean(
    only &&
      (only.type === 'amrap' ||
        only.type === 'emom' ||
        (Number(only.rounds) || 1) > 1 ||
        (Number(only.workSec) || 0) > 0)
  );
}

/**
 * Always return a normalized non-empty blocks array (backwards-compatible with flat workouts).
 */
export function getWorkoutBlocks(workout) {
  if (workout && Array.isArray(workout.blocks) && workout.blocks.length > 0) {
    return workout.blocks.map((b) => createBlock(b));
  }
  const exercises = Array.isArray(workout?.exercises)
    ? workout.exercises.filter(Boolean).map((ex) => createExercise(ex))
    : [];
  return [
    createBlock({
      id: 'blk-default',
      type: 'hiit',
      title: String(workout?.title || '').trim() || 'Übungen',
      workSec: 0,
      restSec: 0,
      rounds: 1,
      restAfterBlockSec: 0,
      exercises,
    }),
  ];
}

export function createExercise(input = {}) {
  const rawMode = String(input.mode || '').toLowerCase();
  const inferredTime = rawMode === 'time' || (rawMode !== 'reps' && input.durationSec != null && input.reps == null && input.target == null);
  const mode = inferredTime ? 'time' : 'reps';

  const sets = Math.round(clamp(input.sets ?? 3, 1, 20));
  const rawTarget = input.target ?? (mode === 'time' ? input.durationSec ?? 45 : input.reps ?? 12);
  const target = Math.round(clamp(rawTarget, 1, 3600));
  const rawRest = input.restSec ?? input.restSeconds ?? input.rest ?? 60;
  const restSec = Math.round(clamp(rawRest, 0, 600));

  return {
    id: input.id ? String(input.id) : generateId('ex'),
    name: String(input.name || '').trim() || 'Übung',
    mode,
    sets,
    target,
    restSec,
    note: String(input.note || '').trim(),
  };
}

/**
 * Format an exercise's set/target summary (e.g. "3 × 12 Wdh." or "3 × 45 Sek.").
 */
export function formatExercisePrescription(exercise) {
  const unit = exercise.mode === 'time' ? 'Sek.' : 'Wdh.';
  return `${exercise.sets} × ${exercise.target} ${unit}`;
}

export function formatExerciseTargetUnit(exercise) {
  return exercise.mode === 'time' ? `${exercise.target} Sek.` : `${exercise.target} Wdh.`;
}

/**
 * Realistic duration estimate in minutes from exercises or structured blocks (AMRAP + HIIT).
 */
export function estimateWorkoutDuration(exercises = [], blocks = null) {
  if (Array.isArray(blocks) && blocks.length > 0) {
    let totalSeconds = 0;
    for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
      const block = blocks[bIdx];
      if (!block) continue;
      const type = normalizeBlockType(block.type);

      if (type === 'amrap' || type === 'emom') {
        const mins = Math.max(1, Number(block.durationMin) || (type === 'emom' ? 2 : 10));
        totalSeconds += mins * 60;
      } else {
        const blockEx = Array.isArray(block.exercises) ? block.exercises : [];
        const rounds = Math.max(1, Number(block.rounds) || 1);
        const blockWork = Math.max(0, Number(block.workSec) || 0);
        const blockRest = Math.max(0, Number(block.restSec) || 0);

        if (blockWork > 0) {
          const totalIntervals = blockEx.length * rounds;
          if (totalIntervals > 0) {
            totalSeconds += totalIntervals * blockWork + Math.max(0, totalIntervals - 1) * blockRest;
          }
        } else {
          let roundSec = 0;
          for (let i = 0; i < blockEx.length; i += 1) {
            const ex = blockEx[i];
            const sets = rounds > 1 ? 1 : Math.max(1, Number(ex.sets) || 1);
            const target = Math.max(1, Number(ex.target) || 10);
            const restSec = Math.max(0, Number(ex.restSec ?? ex.restSeconds ?? 60) || 0);
            const workPerSetSec = ex.mode === 'time' ? target : Math.min(180, target * 3.2 + 6);
            const restBetweenSetsSec = Math.max(0, sets - 1) * restSec;
            const transitionSec = i < blockEx.length - 1 ? Math.max(15, Math.min(60, restSec || 30)) : 0;
            roundSec += sets * workPerSetSec + restBetweenSetsSec + transitionSec;
          }
          totalSeconds += roundSec * rounds;
        }
      }

      if (bIdx < blocks.length - 1) {
        totalSeconds += Math.max(0, Number(block.restAfterBlockSec) || 0);
      }
    }
    return Math.max(1, Math.round(totalSeconds / 60));
  }

  if (!Array.isArray(exercises) || exercises.length === 0) {
    return 10;
  }

  let totalSeconds = 0;
  for (let i = 0; i < exercises.length; i += 1) {
    const ex = exercises[i];
    const sets = Math.max(1, Number(ex.sets) || 1);
    const target = Math.max(1, Number(ex.target) || 10);
    const restSec = Math.max(0, Number(ex.restSec ?? ex.restSeconds ?? 60) || 0);

    // Work time per set: exact seconds for time-based, ~3.2s per rep + 6s setup for reps-based
    const workPerSetSec = ex.mode === 'time' ? target : Math.min(180, target * 3.2 + 6);
    const restBetweenSetsSec = Math.max(0, sets - 1) * restSec;
    const transitionSec = i < exercises.length - 1 ? Math.max(25, Math.min(60, restSec || 30)) : 0;

    totalSeconds += sets * workPerSetSec + restBetweenSetsSec + transitionSec;
  }

  return Math.max(1, Math.round(totalSeconds / 60));
}

export function createWorkout(input = {}) {
  const nowIso = new Date().toISOString();
  const hasInputBlocks = Array.isArray(input.blocks) && input.blocks.length > 0;
  const blocks = hasInputBlocks
    ? input.blocks.filter(Boolean).map((b) => createBlock(b))
    : undefined;

  const exercises = hasInputBlocks
    ? blocks.flatMap((b) => b.exercises)
    : Array.isArray(input.exercises)
      ? input.exercises.filter(Boolean).map((ex) => createExercise(ex))
      : [];

  const estimated = estimateWorkoutDuration(exercises, blocks);
  const durationMin = Number.isFinite(Number(input.durationMin)) && Number(input.durationMin) > 0
    ? Math.round(clamp(input.durationMin, 1, 300))
    : estimated;

  const workout = {
    id: input.id ? String(input.id) : generateId('w'),
    title: String(input.title || '').trim() || 'Unbenanntes Workout',
    category: normalizeCategory(input.category),
    difficulty: normalizeDifficulty(input.difficulty),
    durationMin,
    source: normalizeSource(input.source),
    notes: String(input.notes || '').trim(),
    favorite: Boolean(input.favorite),
    userEdited: Boolean(input.userEdited),
    exercises,
    createdAt: input.createdAt || nowIso,
    updatedAt: input.updatedAt || nowIso,
    lastCompletedAt: input.lastCompletedAt || null,
  };

  if (hasInputBlocks) {
    workout.blocks = blocks;
  }

  return workout;
}

export function createHistoryEntry(input = {}) {
  const durationSec = Math.max(1, Math.round(Number(input.durationSec) || (Number(input.durationMin) || 1) * 60));
  const durationMin = Math.max(1, Math.round(durationSec / 60));

  return {
    id: input.id ? String(input.id) : generateId('h'),
    workoutId: input.workoutId ? String(input.workoutId) : null,
    workoutTitle: String(input.workoutTitle || 'Workout').trim() || 'Workout',
    category: normalizeCategory(input.category),
    completedAt: input.completedAt || new Date().toISOString(),
    durationSec,
    durationMin,
    setsCompleted: Math.max(0, Math.round(Number(input.setsCompleted) || 0)),
    setsTotal: Math.max(0, Math.round(Number(input.setsTotal) || 0)),
    exercisesCompleted: Math.max(0, Math.round(Number(input.exercisesCompleted) || 0)),
    exercisesTotal: Math.max(0, Math.round(Number(input.exercisesTotal) || 0)),
    effort: normalizeEffort(input.effort),
    note: String(input.note || '').trim(),
  };
}

/**
 * Pre-loaded Google Drive workouts imported from the user's "Workouts" Drive folder.
 */
export function getDefaultSeedWorkouts() {
  if (Array.isArray(DRIVE_WORKOUTS) && DRIVE_WORKOUTS.length > 0) {
    return DRIVE_WORKOUTS.map((w) => createWorkout(w));
  }
  return [];
}
