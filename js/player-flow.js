/* ==========================================================================
   WorkoutHub — Tabata Auto-Flow State Machine & Timing Engine
   ========================================================================== */

import {
  formatExercisePrescription,
  formatExerciseTargetUnit,
} from './models.js';
import { clamp } from './utils.js';

export const TIMING_PRESETS = Object.freeze({
  exercise: Object.freeze({ id: 'exercise', label: 'Übungszeit' }),
  '30-15': Object.freeze({ id: '30-15', workSec: 30, restSec: 15 }),
  '40-20': Object.freeze({ id: '40-20', workSec: 40, restSec: 20 }),
  '45-15': Object.freeze({ id: '45-15', workSec: 45, restSec: 15 }),
  '60-30': Object.freeze({ id: '60-30', workSec: 60, restSec: 30 }),
  '60-45': Object.freeze({ id: '60-45', workSec: 60, restSec: 45 }),
  '90-45': Object.freeze({ id: '90-45', workSec: 90, restSec: 45 }),
});

export const DEFAULT_PLAYER_TIMING = Object.freeze({
  autoFlow: true,
  preset: 'exercise',
  workSec: 45,
  restSec: 15,
  prepSec: 5,
});

export function normalizePlayerTiming(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const autoFlow = typeof src.autoFlow === 'boolean' ? src.autoFlow : DEFAULT_PLAYER_TIMING.autoFlow;

  let preset = typeof src.preset === 'string' ? src.preset : DEFAULT_PLAYER_TIMING.preset;
  if (!(preset in TIMING_PRESETS) && preset !== 'custom') {
    preset = DEFAULT_PLAYER_TIMING.preset;
  }

  let workSec = Math.round(clamp(src.workSec ?? DEFAULT_PLAYER_TIMING.workSec, 5, 600));
  let restSec = Math.round(clamp(src.restSec ?? DEFAULT_PLAYER_TIMING.restSec, 0, 300));
  const prepSec = Math.round(clamp(src.prepSec ?? DEFAULT_PLAYER_TIMING.prepSec, 0, 30));

  if (preset in TIMING_PRESETS && preset !== 'exercise') {
    workSec = TIMING_PRESETS[preset].workSec;
    restSec = TIMING_PRESETS[preset].restSec;
  }

  return {
    autoFlow,
    preset,
    workSec,
    restSec,
    prepSec,
  };
}

/**
 * Resolve work and rest durations in seconds for a given exercise & timing config.
 * - preset === 'exercise':
 *   - mode === 'time': uses exact ex.target (work) & ex.restSec (rest)
 *   - mode === 'reps': uses timing.workSec (work) & (ex.restSec > 0 ? ex.restSec : timing.restSec)
 * - any Tabata preset ('30-15', '45-15', ..., 'custom'):
 *   - uniformly applies timing.workSec and timing.restSec across all exercises
 */
export function resolveExerciseDurations(exercise, rawTiming = DEFAULT_PLAYER_TIMING) {
  const timing = normalizePlayerTiming(rawTiming);

  if (timing.preset !== 'exercise') {
    return {
      workSec: timing.workSec,
      restSec: timing.restSec,
    };
  }

  if (exercise && exercise.mode === 'time') {
    const exWork = Math.max(1, Math.round(Number(exercise.target) || timing.workSec));
    const exRest = Math.max(0, Math.round(Number(exercise.restSec ?? 0)));
    return { workSec: exWork, restSec: exRest };
  }

  const exRestRaw = exercise && Number.isFinite(Number(exercise.restSec)) ? Math.round(Number(exercise.restSec)) : 0;
  return {
    workSec: timing.workSec,
    restSec: exRestRaw > 0 ? exRestRaw : timing.restSec,
  };
}

export function formatTimingSummary(rawTiming = DEFAULT_PLAYER_TIMING) {
  const timing = normalizePlayerTiming(rawTiming);
  if (timing.preset === 'exercise') {
    return 'Timing: Übungszeit';
  }
  return `Timing: ${timing.workSec}s / ${timing.restSec}s`;
}

export class TabataFlowEngine {
  constructor(workout, initialTiming = DEFAULT_PLAYER_TIMING) {
    this.workout = workout;
    this.exercises = Array.isArray(workout?.exercises) ? workout.exercises : [];
    this.timing = normalizePlayerTiming(initialTiming);

    this.phase = 'prep';
    this.pausedFromPhase = null;
    this.exIndex = 0;
    this.setIndex = 0;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.phaseDurationSec = 0;
    this.completedSets = this.exercises.map((ex) =>
      Array.from({ length: Math.max(1, Number(ex.sets) || 1) }, () => false)
    );
  }

  getCurrentExercise() {
    return this.exercises[this.exIndex] || null;
  }

  getEffectivePhase() {
    return this.phase === 'paused' ? this.pausedFromPhase || 'work' : this.phase;
  }

  getCurrentDurations() {
    return resolveExerciseDurations(this.getCurrentExercise(), this.timing);
  }

  start() {
    this.exIndex = 0;
    this.setIndex = 0;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.pausedFromPhase = null;
    this.completedSets = this.exercises.map((ex) =>
      Array.from({ length: Math.max(1, Number(ex.sets) || 1) }, () => false)
    );

    if (this.exercises.length === 0) {
      this.phase = 'complete';
      this.phaseDurationSec = 0;
      return { phase: 'complete', durationSec: 0, event: 'workout-complete', completed: true };
    }

    if (!this.timing.autoFlow) {
      this.phase = 'work';
      const ex = this.getCurrentExercise();
      this.phaseDurationSec = ex.mode === 'time' ? Math.max(1, Number(ex.target) || this.timing.workSec) : 0;
      return { phase: 'work', durationSec: this.phaseDurationSec, event: 'manual-start', completed: false };
    }

    if (this.timing.prepSec > 0) {
      this.phase = 'prep';
      this.phaseDurationSec = this.timing.prepSec;
      return { phase: 'prep', durationSec: this.timing.prepSec, event: 'prep-start', completed: false };
    }

    return this._enterWork(0, 0);
  }

  _enterWork(exIndex, setIndex) {
    this.exIndex = exIndex;
    this.setIndex = setIndex;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.pausedFromPhase = null;
    this.phase = 'work';

    const ex = this.exercises[exIndex];
    if (this.timing.autoFlow) {
      const { workSec } = resolveExerciseDurations(ex, this.timing);
      this.phaseDurationSec = workSec;
      return { phase: 'work', durationSec: workSec, event: 'work-start', completed: false };
    }

    this.phaseDurationSec = ex && ex.mode === 'time' ? Math.max(1, Number(ex.target) || this.timing.workSec) : 0;
    return { phase: 'work', durationSec: this.phaseDurationSec, event: 'manual-work', completed: false };
  }

  /**
   * Find the next uncompleted (exIndex, setIndex) strictly after (fromEx, fromSet).
   */
  getNextStep(fromEx = this.exIndex, fromSet = this.setIndex) {
    for (let e = fromEx; e < this.exercises.length; e += 1) {
      const startSet = e === fromEx ? fromSet + 1 : 0;
      const flags = this.completedSets[e] || [];
      for (let s = startSet; s < flags.length; s += 1) {
        if (!flags[s]) {
          return { exIndex: e, setIndex: s };
        }
      }
    }
    return null;
  }

  /**
   * Advance state when the current phase's countdown reaches 0.
   */
  completeCurrentPhase() {
    if (this.phase === 'complete') {
      return { phase: 'complete', durationSec: 0, event: 'noop', completed: true };
    }

    if (this.phase === 'paused') {
      this.phase = this.pausedFromPhase || 'work';
      this.pausedFromPhase = null;
    }

    if (this.phase === 'prep') {
      return this._enterWork(this.exIndex, this.setIndex);
    }

    if (this.phase === 'rest') {
      const targetEx = this.nextExIndex !== null ? this.nextExIndex : this.exIndex;
      const targetSet = this.nextSetIndex !== null ? this.nextSetIndex : this.setIndex;

      if (!this.timing.autoFlow) {
        // In manual mode, ending rest returns to work on the same exercise without auto-jumping exercises
        this.nextExIndex = null;
        this.nextSetIndex = null;
        this.phase = 'work';
        const ex = this.getCurrentExercise();
        const firstUndone = (this.completedSets[this.exIndex] || []).findIndex((d) => !d);
        if (firstUndone >= 0) this.setIndex = firstUndone;
        this.phaseDurationSec = ex && ex.mode === 'time' ? Math.max(1, Number(ex.target) || this.timing.workSec) : 0;
        return { phase: 'work', durationSec: this.phaseDurationSec, event: 'rest-end-manual', completed: false };
      }

      return this._enterWork(targetEx, targetSet);
    }

    if (this.phase === 'work') {
      // Mark current set complete
      if (this.completedSets[this.exIndex] && this.setIndex < this.completedSets[this.exIndex].length) {
        this.completedSets[this.exIndex][this.setIndex] = true;
      }

      const next = this.getNextStep(this.exIndex, this.setIndex);
      if (!next) {
        this.phase = 'complete';
        this.phaseDurationSec = 0;
        this.nextExIndex = null;
        this.nextSetIndex = null;
        return { phase: 'complete', durationSec: 0, event: 'workout-complete', completed: true };
      }

      const { restSec } = resolveExerciseDurations(this.getCurrentExercise(), this.timing);
      if (restSec > 0) {
        this.phase = 'rest';
        this.nextExIndex = next.exIndex;
        this.nextSetIndex = next.setIndex;
        this.phaseDurationSec = restSec;
        return { phase: 'rest', durationSec: restSec, event: 'rest-start', completed: false };
      }

      // restSec === 0 -> jump directly to next work phase
      if (this.timing.autoFlow) {
        return this._enterWork(next.exIndex, next.setIndex);
      }

      // Manual mode with restSec === 0: advance setIndex within same exercise if applicable
      if (next.exIndex === this.exIndex) {
        this.setIndex = next.setIndex;
      }
      const ex = this.getCurrentExercise();
      this.phaseDurationSec = ex && ex.mode === 'time' ? Math.max(1, Number(ex.target) || this.timing.workSec) : 0;
      return { phase: 'work', durationSec: this.phaseDurationSec, event: 'manual-set-done', completed: false };
    }

    return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
  }

  pause() {
    if (this.phase === 'paused' || this.phase === 'complete') {
      return { phase: this.phase, pausedFromPhase: this.pausedFromPhase, event: 'noop' };
    }
    this.pausedFromPhase = this.phase;
    this.phase = 'paused';
    return { phase: 'paused', pausedFromPhase: this.pausedFromPhase, event: 'paused' };
  }

  resume() {
    if (this.phase !== 'paused') {
      return { phase: this.phase, event: 'noop' };
    }
    this.phase = this.pausedFromPhase || 'work';
    this.pausedFromPhase = null;
    return { phase: this.phase, event: 'resumed' };
  }

  skipRest() {
    if (this.getEffectivePhase() !== 'rest') {
      return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
    }
    this.pausedFromPhase = null;
    this.phase = 'rest';
    return this.completeCurrentPhase();
  }

  addRestSeconds(deltaSec = 15) {
    if (this.getEffectivePhase() !== 'rest') {
      return { added: 0, phaseDurationSec: this.phaseDurationSec };
    }
    const delta = Math.max(1, Math.round(Number(deltaSec) || 15));
    this.phaseDurationSec += delta;
    return { added: delta, phaseDurationSec: this.phaseDurationSec };
  }

  /**
   * Handle tapping a set pill:
   * - In Auto-Flow: tapping the active set immediately completes it and transitions to rest/next.
   *   Tapping another set toggles its completion state cleanly.
   * - In Manual mode: toggles the set; if checked and restSec > 0 (and not last set overall), starts rest.
   */
  handleSetTap(clickedSetIdx) {
    const flags = this.completedSets[this.exIndex];
    if (!flags || clickedSetIdx < 0 || clickedSetIdx >= flags.length) {
      return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
    }

    if (this.timing.autoFlow) {
      const eff = this.getEffectivePhase();
      if ((eff === 'work' || eff === 'prep') && clickedSetIdx === this.setIndex && !flags[clickedSetIdx]) {
        this.pausedFromPhase = null;
        this.phase = 'work';
        return this.completeCurrentPhase();
      }

      // Toggle arbitrary set without interrupting running countdown
      flags[clickedSetIdx] = !flags[clickedSetIdx];
      return { phase: this.phase, durationSec: 0, event: 'set-toggled', completed: false };
    }

    // Manual mode
    const newState = !flags[clickedSetIdx];
    flags[clickedSetIdx] = newState;

    const firstUndone = flags.findIndex((d) => !d);
    if (firstUndone >= 0) {
      this.setIndex = firstUndone;
    }

    if (newState) {
      const { setsDone, setsTotal } = this.getProgress();
      const { restSec } = resolveExerciseDurations(this.getCurrentExercise(), this.timing);
      if (restSec > 0 && setsDone < setsTotal) {
        const next = this.getNextStep(this.exIndex, clickedSetIdx);
        this.phase = 'rest';
        this.pausedFromPhase = null;
        this.nextExIndex = next ? next.exIndex : this.exIndex;
        this.nextSetIndex = next ? next.setIndex : this.setIndex;
        this.phaseDurationSec = restSec;
        return { phase: 'rest', durationSec: restSec, event: 'rest-start', completed: false };
      }
      return { phase: this.phase, durationSec: 0, event: 'manual-set-done', completed: false };
    }

    return { phase: this.phase, durationSec: 0, event: 'set-toggled', completed: false };
  }

  goToPrevExercise() {
    if (this.exIndex <= 0) {
      return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
    }
    const prevIdx = this.exIndex - 1;
    const flags = this.completedSets[prevIdx] || [];
    const firstUndone = flags.findIndex((d) => !d);
    const targetSet = firstUndone >= 0 ? firstUndone : 0;
    return this._enterWork(prevIdx, targetSet);
  }

  goToNextExercise() {
    if (this.exIndex < this.exercises.length - 1) {
      const nextIdx = this.exIndex + 1;
      const flags = this.completedSets[nextIdx] || [];
      const firstUndone = flags.findIndex((d) => !d);
      const targetSet = firstUndone >= 0 ? firstUndone : 0;
      return this._enterWork(nextIdx, targetSet);
    }

    this.phase = 'complete';
    this.pausedFromPhase = null;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.phaseDurationSec = 0;
    return { phase: 'complete', durationSec: 0, event: 'workout-complete', completed: true };
  }

  /**
   * Jump directly to any exercise index (0 <= targetIndex < exercises.length).
   * Selects the first uncompleted set (or set 0), cancels any active rest,
   * and enters 'work' (or preserves 'paused' with pausedFromPhase = 'work').
   */
  jumpToExercise(targetIndex) {
    const idx = Number(targetIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.exercises.length) {
      return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
    }

    const wasPaused = this.phase === 'paused';
    const flags = this.completedSets[idx] || [];
    const firstUndone = flags.findIndex((d) => !d);
    const targetSet = firstUndone >= 0 ? firstUndone : 0;

    const res = this._enterWork(idx, targetSet);
    if (wasPaused) {
      this.pausedFromPhase = 'work';
      this.phase = 'paused';
      return {
        phase: 'paused',
        pausedFromPhase: 'work',
        durationSec: res.durationSec,
        event: 'jump-paused',
        completed: false,
      };
    }

    return res;
  }

  updateTiming(partialTiming = {}) {
    const prevAutoFlow = this.timing.autoFlow;
    const merged = { ...this.timing, ...partialTiming };
    this.timing = normalizePlayerTiming(merged);

    const eff = this.getEffectivePhase();
    let restartPhase = false;
    let durationSec = 0;

    if (this.phase === 'complete') {
      return { timing: { ...this.timing }, restartPhase: false, durationSec: 0 };
    }

    // If user switched autoFlow ON from OFF
    if (!prevAutoFlow && this.timing.autoFlow) {
      const flags = this.completedSets[this.exIndex] || [];
      const firstUndone = flags.findIndex((d) => !d);
      if (firstUndone >= 0) this.setIndex = firstUndone;
      if (eff === 'rest') {
        durationSec = resolveExerciseDurations(this.getCurrentExercise(), this.timing).restSec;
      } else {
        this.phase = 'work';
        this.pausedFromPhase = null;
        durationSec = resolveExerciseDurations(this.getCurrentExercise(), this.timing).workSec;
      }
      this.phaseDurationSec = durationSec;
      restartPhase = true;
      return { timing: { ...this.timing }, restartPhase, durationSec };
    }

    // If user switched autoFlow OFF from ON
    if (prevAutoFlow && !this.timing.autoFlow) {
      this.pausedFromPhase = null;
      this.nextExIndex = null;
      this.nextSetIndex = null;
      this.phase = 'work';
      const ex = this.getCurrentExercise();
      this.phaseDurationSec = ex && ex.mode === 'time' ? Math.max(1, Number(ex.target) || this.timing.workSec) : 0;
      return { timing: { ...this.timing }, restartPhase: true, durationSec: this.phaseDurationSec };
    }

    // Timing preset / custom values changed while running
    if (this.timing.autoFlow) {
      if (eff === 'prep') {
        durationSec = this.timing.prepSec;
        if (durationSec === 0) {
          const res = this._enterWork(this.exIndex, this.setIndex);
          return { timing: { ...this.timing }, restartPhase: true, durationSec: res.durationSec };
        }
        this.phaseDurationSec = durationSec;
        restartPhase = true;
      } else if (eff === 'work') {
        durationSec = resolveExerciseDurations(this.getCurrentExercise(), this.timing).workSec;
        this.phaseDurationSec = durationSec;
        restartPhase = true;
      } else if (eff === 'rest') {
        durationSec = resolveExerciseDurations(this.getCurrentExercise(), this.timing).restSec;
        if (durationSec === 0) {
          const res = this.skipRest();
          return { timing: { ...this.timing }, restartPhase: true, durationSec: res.durationSec };
        }
        this.phaseDurationSec = durationSec;
        restartPhase = true;
      }
    }

    return { timing: { ...this.timing }, restartPhase, durationSec };
  }

  getUpNextInfo() {
    const eff = this.getEffectivePhase();
    const currentEx = this.getCurrentExercise();

    if (eff === 'prep' && currentEx) {
      const dur = resolveExerciseDurations(currentEx, this.timing);
      return {
        label: 'Gleich startet',
        name: currentEx.name,
        target: currentEx.mode === 'time'
          ? `Satz 1/${currentEx.sets} · ${dur.workSec} Sek.`
          : `Satz 1/${currentEx.sets} · ${formatExerciseTargetUnit(currentEx)}`,
        isFinish: false,
      };
    }

    let nextRef = null;
    if (eff === 'rest' && this.nextExIndex !== null && this.nextSetIndex !== null) {
      nextRef = { exIndex: this.nextExIndex, setIndex: this.nextSetIndex };
    } else {
      nextRef = this.getNextStep(this.exIndex, this.setIndex);
    }

    if (!nextRef) {
      return {
        label: 'Als Nächstes',
        name: 'Workout abschließen',
        target: 'Letzter Satz',
        isFinish: true,
      };
    }

    const nextEx = this.exercises[nextRef.exIndex];
    const nextDur = resolveExerciseDurations(nextEx, this.timing);
    if (nextRef.exIndex === this.exIndex) {
      return {
        label: 'Als Nächstes',
        name: `${nextEx.name} — Satz ${nextRef.setIndex + 1} / ${nextEx.sets}`,
        target: nextEx.mode === 'time' ? `${nextDur.workSec} Sek.` : formatExerciseTargetUnit(nextEx),
        isFinish: false,
      };
    }

    return {
      label: 'Als Nächstes',
      name: nextEx.name,
      target: this.timing.preset !== 'exercise'
        ? `${nextEx.sets} × ${nextDur.workSec} Sek.`
        : formatExercisePrescription(nextEx),
      isFinish: false,
    };
  }

  getProgress() {
    let setsDone = 0;
    let setsTotal = 0;
    let exercisesDone = 0;

    for (const arr of this.completedSets) {
      setsTotal += arr.length;
      const doneCount = arr.filter(Boolean).length;
      setsDone += doneCount;
      if (doneCount > 0) exercisesDone += 1;
    }

    const pct = setsTotal > 0 ? Math.round((setsDone / setsTotal) * 100) : 0;
    return {
      setsDone,
      setsTotal,
      exercisesDone,
      exercisesTotal: this.exercises.length,
      pct,
    };
  }
}
