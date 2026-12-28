/* ==========================================================================
   WorkoutHub — Tabata Auto-Flow & Multi-Block (AMRAP + HIIT) State Machine
   ========================================================================== */

import {
  formatExercisePrescription,
  formatExerciseTargetUnit,
  getWorkoutBlocks,
  hasStructuredBlocks,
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
 * Resolve work and rest durations in seconds for a single flat exercise & timing config.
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

  const exRestRaw =
    exercise && Number.isFinite(Number(exercise.restSec)) ? Math.round(Number(exercise.restSec)) : 0;
  return {
    workSec: timing.workSec,
    restSec: exRestRaw > 0 ? exRestRaw : timing.restSec,
  };
}

/**
 * Resolve work and rest durations for a structured step (AMRAP or HIIT).
 * - AMRAP steps ALWAYS keep their AMRAP duration (durationMin * 60) even if a global HIIT preset is active.
 * - HIIT steps respect global preset override (preset !== 'exercise'); otherwise use block.workSec/restSec
 *   if block.workSec > 0, or individual exercise durations if block.workSec === 0.
 */
export function resolveStepDurations(step, rawTiming = DEFAULT_PLAYER_TIMING) {
  const timing = normalizePlayerTiming(rawTiming);
  if (!step) {
    return { workSec: timing.workSec, restSec: timing.restSec };
  }

  if (step.kind === 'amrap') {
    return {
      workSec: Math.max(60, Math.round((Number(step.durationMin) || 10) * 60)),
      restSec: Math.max(0, Math.round(Number(step.restAfterBlockSec) || 0)),
    };
  }

  if (step.kind === 'emom') {
    return {
      workSec: 60,
      restSec: 0,
    };
  }

  if (timing.preset !== 'exercise') {
    return {
      workSec: timing.workSec,
      restSec: timing.restSec,
    };
  }

  if (step.blockWorkSec > 0) {
    return {
      workSec: step.blockWorkSec,
      restSec: Math.max(0, Number(step.blockRestSec) || 0),
    };
  }

  return resolveExerciseDurations(step.exercise, timing);
}

export function formatTimingSummary(rawTiming = DEFAULT_PLAYER_TIMING) {
  const timing = normalizePlayerTiming(rawTiming);
  if (timing.preset === 'exercise') {
    return 'Timing: Übungszeit';
  }
  return `Timing: ${timing.workSec}s / ${timing.restSec}s`;
}

function buildBlockMetaLabel(block, timing) {
  if (block.type === 'amrap') {
    return `${block.durationMin} Min.`;
  }
  if (block.type === 'emom') {
    if (Array.isArray(block.emomSlots) && block.emomSlots.length >= 2) {
      return `${block.durationMin} Min. · A/B`;
    }
    return `${block.durationMin} Min.`;
  }
  const roundsPart = block.rounds > 1 ? ` · ${block.rounds} Runden` : '';
  if (timing.preset !== 'exercise') {
    return `${timing.workSec}s / ${timing.restSec}s${roundsPart}`;
  }
  if (block.workSec > 0) {
    return `${block.workSec}s / ${block.restSec}s${roundsPart}`;
  }
  return `${block.exercises.length} Übungen${roundsPart}`;
}

export class TabataFlowEngine {
  constructor(workout, initialTiming = DEFAULT_PLAYER_TIMING) {
    this.workout = workout;
    this.timing = normalizePlayerTiming(initialTiming);
    this.blocks = getWorkoutBlocks(workout);
    this.isMultiBlock = hasStructuredBlocks(workout);
    this.steps = this._buildSteps(this.blocks);
    // Backwards-compatible alias used by flat callers/tests
    this.exercises = this.steps.map((s) => s.exercise);

    this.phase = 'prep';
    this.pausedFromPhase = null;
    this.exIndex = 0; // synchronized with current stepIndex
    this.setIndex = 0;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.phaseDurationSec = 0;
    this.completedSets = this.steps.map((step) =>
      Array.from({ length: Math.max(1, step.setsCount) }, () => false)
    );
  }

  _buildSteps(blocks) {
    const steps = [];
    let stepIndex = 0;

    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const block = blocks[blockIndex];
      const blockExercises = Array.isArray(block.exercises) ? block.exercises : [];

      if (block.type === 'amrap') {
        const placeholderEx = blockExercises[0] || {
          id: block.id,
          name: block.title,
          mode: 'time',
          sets: 1,
          target: block.durationMin * 60,
          restSec: block.restAfterBlockSec,
          note: '',
        };
        steps.push({
          stepIndex,
          kind: 'amrap',
          blockIndex,
          blockType: 'amrap',
          blockTitle: block.title,
          durationMin: block.durationMin,
          restAfterBlockSec: block.restAfterBlockSec,
          amrapExercises: blockExercises,
          amrapRounds: 0,
          emomMinute: 0,
          emomMinutesTotal: 0,
          emomExercises: [],
          emomDoneInMinute: false,
          exercise: placeholderEx,
          exerciseIndexInBlock: 0,
          exercisesInBlock: blockExercises.length,
          setsCount: 1,
          blockWorkSec: block.durationMin * 60,
          blockRestSec: block.restAfterBlockSec,
          roundNumber: 1,
          roundsTotal: 1,
        });
        stepIndex += 1;
        continue;
      }

      if (block.type === 'emom') {
        const totalMins = Math.max(1, Math.round(Number(block.durationMin) || 2));
        const hasSlots = Array.isArray(block.emomSlots) && block.emomSlots.length >= 2;
        for (let m = 1; m <= totalMins; m += 1) {
          const slotIdx = hasSlots ? (m - 1) % block.emomSlots.length : null;
          const slot = hasSlots ? block.emomSlots[slotIdx] : null;
          const slotExercises = hasSlots ? slot.exercises || [] : blockExercises;
          const placeholderEx = slotExercises[0] || blockExercises[0] || {
            id: block.id,
            name: block.title,
            mode: 'time',
            sets: 1,
            target: 60,
            restSec: 0,
            note: '',
          };
          steps.push({
            stepIndex,
            kind: 'emom',
            blockIndex,
            blockType: 'emom',
            blockTitle: block.title,
            durationMin: totalMins,
            restAfterBlockSec: block.restAfterBlockSec,
            amrapExercises: [],
            amrapRounds: 0,
            emomMinute: m,
            emomMinutesTotal: totalMins,
            emomSlotIndex: slotIdx,
            emomSlotLabel: slot ? slot.label : '',
            emomSlotsCount: hasSlots ? block.emomSlots.length : 1,
            emomExercises: slotExercises,
            emomDoneInMinute: false,
            exercise: placeholderEx,
            exerciseIndexInBlock: m - 1,
            exercisesInBlock: totalMins,
            setsCount: 1,
            blockWorkSec: 60,
            blockRestSec: 0,
            roundNumber: m,
            roundsTotal: totalMins,
          });
          stepIndex += 1;
        }
        continue;
      }

      // HIIT / standard block
      const rounds = Math.max(1, Number(block.rounds) || 1);
      if (rounds > 1) {
        for (let r = 1; r <= rounds; r += 1) {
          for (let exInBlock = 0; exInBlock < blockExercises.length; exInBlock += 1) {
            const ex = blockExercises[exInBlock];
            steps.push({
              stepIndex,
              kind: 'hiit',
              blockIndex,
              blockType: 'hiit',
              blockTitle: block.title,
              durationMin: 0,
              restAfterBlockSec: block.restAfterBlockSec,
              amrapExercises: [],
              amrapRounds: 0,
              exercise: ex,
              exerciseIndexInBlock: exInBlock,
              exercisesInBlock: blockExercises.length,
              setsCount: 1,
              blockWorkSec: Math.max(0, Number(block.workSec) || 0),
              blockRestSec: Math.max(0, Number(block.restSec) || 0),
              roundNumber: r,
              roundsTotal: rounds,
            });
            stepIndex += 1;
          }
        }
      } else {
        for (let exInBlock = 0; exInBlock < blockExercises.length; exInBlock += 1) {
          const ex = blockExercises[exInBlock];
          steps.push({
            stepIndex,
            kind: 'hiit',
            blockIndex,
            blockType: 'hiit',
            blockTitle: block.title,
            durationMin: 0,
            restAfterBlockSec: block.restAfterBlockSec,
            amrapExercises: [],
            amrapRounds: 0,
            exercise: ex,
            exerciseIndexInBlock: exInBlock,
            exercisesInBlock: blockExercises.length,
            setsCount: Math.max(1, Number(ex.sets) || 1),
            blockWorkSec: Math.max(0, Number(block.workSec) || 0),
            blockRestSec: Math.max(0, Number(block.restSec) || 0),
            roundNumber: 1,
            roundsTotal: 1,
          });
          stepIndex += 1;
        }
      }
    }

    return steps;
  }

  get stepIndex() {
    return this.exIndex;
  }

  getCurrentStep() {
    return this.steps[this.exIndex] || null;
  }

  getCurrentBlock() {
    const step = this.getCurrentStep();
    return step ? this.blocks[step.blockIndex] || null : null;
  }

  getCurrentBlockType() {
    const step = this.getCurrentStep();
    return step ? step.blockType : 'hiit';
  }

  getCurrentExercise() {
    const step = this.getCurrentStep();
    return step ? step.exercise : null;
  }

  getEffectivePhase() {
    return this.phase === 'paused' ? this.pausedFromPhase || 'work' : this.phase;
  }

  getCurrentDurations() {
    return resolveStepDurations(this.getCurrentStep(), this.timing);
  }

  _getTransitionRestSec(fromStep, nextStep) {
    if (!fromStep) return 0;
    if (nextStep && nextStep.blockIndex !== fromStep.blockIndex) {
      return Math.max(0, Math.round(Number(fromStep.restAfterBlockSec) || 0));
    }
    return resolveStepDurations(fromStep, this.timing).restSec;
  }

  start() {
    this.exIndex = 0;
    this.setIndex = 0;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.pausedFromPhase = null;
    this._hasStartedFirstWork = false;
    for (const step of this.steps) {
      step.amrapRounds = 0;
      step.emomDoneInMinute = false;
    }
    this.completedSets = this.steps.map((step) =>
      Array.from({ length: Math.max(1, step.setsCount) }, () => false)
    );

    if (this.steps.length === 0) {
      this.phase = 'complete';
      this.phaseDurationSec = 0;
      return { phase: 'complete', durationSec: 0, event: 'workout-complete', completed: true };
    }

    const firstStep = this.steps[0];
    if (!this.timing.autoFlow && firstStep.kind !== 'amrap' && firstStep.kind !== 'emom') {
      this.phase = 'work';
      this._hasStartedFirstWork = true;
      const ex = firstStep.exercise;
      this.phaseDurationSec =
        firstStep.blockWorkSec > 0
          ? firstStep.blockWorkSec
          : ex.mode === 'time'
            ? Math.max(1, Number(ex.target) || this.timing.workSec)
            : 0;
      return {
        phase: 'work',
        durationSec: this.phaseDurationSec,
        event: 'manual-start',
        isWorkoutStart: true,
        completed: false,
      };
    }

    if (this.timing.prepSec > 0) {
      this.phase = 'prep';
      this.phaseDurationSec = this.timing.prepSec;
      return { phase: 'prep', durationSec: this.timing.prepSec, event: 'prep-start', completed: false };
    }

    return this._enterWork(0, 0);
  }

  _enterWork(stepIdx, setIdx) {
    this.exIndex = stepIdx;
    this.setIndex = setIdx;
    this.nextExIndex = null;
    this.nextSetIndex = null;
    this.pausedFromPhase = null;
    this.phase = 'work';

    const step = this.steps[stepIdx];
    if (!step) {
      this.phase = 'complete';
      this.phaseDurationSec = 0;
      return { phase: 'complete', durationSec: 0, event: 'workout-complete', completed: true };
    }

    const isWorkoutStart = !this._hasStartedFirstWork && stepIdx === 0 && setIdx === 0;
    if (isWorkoutStart) {
      this._hasStartedFirstWork = true;
    }

    if (step.kind === 'emom') {
      step.emomDoneInMinute = false;
    }

    if (step.kind === 'amrap' || step.kind === 'emom' || this.timing.autoFlow) {
      const { workSec } = resolveStepDurations(step, this.timing);
      this.phaseDurationSec = workSec;
      return {
        phase: 'work',
        durationSec: workSec,
        event: 'work-start',
        isWorkoutStart,
        completed: false,
      };
    }

    const ex = step.exercise;
    this.phaseDurationSec =
      step.blockWorkSec > 0
        ? step.blockWorkSec
        : ex && ex.mode === 'time'
          ? Math.max(1, Number(ex.target) || this.timing.workSec)
          : 0;
    return {
      phase: 'work',
      durationSec: this.phaseDurationSec,
      event: 'manual-work',
      isWorkoutStart,
      completed: false,
    };
  }

  /**
   * Find the next uncompleted (exIndex/stepIndex, setIndex) strictly after (fromStep, fromSet).
   */
  getNextStep(fromStep = this.exIndex, fromSet = this.setIndex) {
    for (let sIdx = fromStep; sIdx < this.steps.length; sIdx += 1) {
      const startSet = sIdx === fromStep ? fromSet + 1 : 0;
      const flags = this.completedSets[sIdx] || [];
      for (let s = startSet; s < flags.length; s += 1) {
        if (!flags[s]) {
          return { exIndex: sIdx, stepIndex: sIdx, setIndex: s };
        }
      }
    }
    return null;
  }

  /**
   * Increment or decrement completed rounds for the active AMRAP block.
   */
  addAmrapRound(delta = 1) {
    const step = this.getCurrentStep();
    if (!step || step.kind !== 'amrap') return 0;
    step.amrapRounds = Math.max(0, step.amrapRounds + Math.round(Number(delta) || 0));
    return step.amrapRounds;
  }

  getAmrapSummary() {
    return this.steps
      .filter((s) => s.kind === 'amrap')
      .map((s) => ({
        blockIndex: s.blockIndex,
        blockTitle: s.blockTitle,
        durationMin: s.durationMin,
        rounds: s.amrapRounds,
      }));
  }

  /**
   * Toggle "done in current EMOM minute" -> switches visual state into Rest-Time
   * without stopping or resetting the running 60-second countdown.
   */
  toggleEmomMinuteDone() {
    const step = this.getCurrentStep();
    if (!step || step.kind !== 'emom') return false;
    step.emomDoneInMinute = !step.emomDoneInMinute;
    return step.emomDoneInMinute;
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
      const targetStep = this.nextExIndex !== null ? this.nextExIndex : this.exIndex;
      const targetSet = this.nextSetIndex !== null ? this.nextSetIndex : this.setIndex;

      if (!this.timing.autoFlow) {
        const nextStepObj = this.steps[targetStep];
        if (nextStepObj && nextStepObj.blockIndex !== this.getCurrentStep()?.blockIndex) {
          return this._enterWork(targetStep, targetSet);
        }
        this.nextExIndex = null;
        this.nextSetIndex = null;
        this.phase = 'work';
        const step = this.getCurrentStep();
        const firstUndone = (this.completedSets[this.exIndex] || []).findIndex((d) => !d);
        if (firstUndone >= 0) this.setIndex = firstUndone;
        const ex = step?.exercise;
        this.phaseDurationSec =
          step && step.blockWorkSec > 0
            ? step.blockWorkSec
            : ex && ex.mode === 'time'
              ? Math.max(1, Number(ex.target) || this.timing.workSec)
              : 0;
        return { phase: 'work', durationSec: this.phaseDurationSec, event: 'rest-end-manual', completed: false };
      }

      return this._enterWork(targetStep, targetSet);
    }

    if (this.phase === 'work') {
      const currentStep = this.getCurrentStep();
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

      const nextStepObj = this.steps[next.exIndex];
      const restSec = this._getTransitionRestSec(currentStep, nextStepObj);
      if (restSec > 0) {
        this.phase = 'rest';
        this.nextExIndex = next.exIndex;
        this.nextSetIndex = next.setIndex;
        this.phaseDurationSec = restSec;
        return { phase: 'rest', durationSec: restSec, event: 'rest-start', completed: false };
      }

      // restSec === 0 -> jump directly to next work phase
      if (this.timing.autoFlow || currentStep?.kind === 'amrap' || currentStep?.kind === 'emom') {
        return this._enterWork(next.exIndex, next.setIndex);
      }

      if (next.exIndex === this.exIndex) {
        this.setIndex = next.setIndex;
      }
      const ex = currentStep?.exercise;
      this.phaseDurationSec =
        currentStep && currentStep.blockWorkSec > 0
          ? currentStep.blockWorkSec
          : ex && ex.mode === 'time'
            ? Math.max(1, Number(ex.target) || this.timing.workSec)
            : 0;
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
   * Handle tapping a set pill (only relevant for HIIT/standard steps).
   */
  handleSetTap(clickedSetIdx) {
    const currentStep = this.getCurrentStep();
    if (!currentStep || currentStep.kind === 'amrap' || currentStep.kind === 'emom') {
      return { phase: this.phase, durationSec: 0, event: 'noop', completed: false };
    }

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
      const next = this.getNextStep(this.exIndex, clickedSetIdx);
      const nextStepObj = next ? this.steps[next.exIndex] : null;
      const restSec = this._getTransitionRestSec(currentStep, nextStepObj);
      if (restSec > 0 && setsDone < setsTotal) {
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
    if (this.exIndex < this.steps.length - 1) {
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
   * Jump directly to any step index (AMRAP block or HIIT exercise step).
   */
  jumpToStep(targetIndex) {
    const idx = Number(targetIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.steps.length) {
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

  jumpToExercise(targetIndex) {
    return this.jumpToStep(targetIndex);
  }

  updateTiming(partialTiming = {}) {
    const prevAutoFlow = this.timing.autoFlow;
    const merged = { ...this.timing, ...partialTiming };
    this.timing = normalizePlayerTiming(merged);

    const eff = this.getEffectivePhase();
    const currentStep = this.getCurrentStep();
    let restartPhase = false;
    let durationSec = 0;

    if (this.phase === 'complete' || !currentStep) {
      return { timing: { ...this.timing }, restartPhase: false, durationSec: 0 };
    }

    // AMRAP and EMOM work durations do not get overridden by HIIT presets
    if ((currentStep.kind === 'amrap' || currentStep.kind === 'emom') && eff === 'work') {
      return { timing: { ...this.timing }, restartPhase: false, durationSec: this.phaseDurationSec };
    }

    if (!prevAutoFlow && this.timing.autoFlow) {
      const flags = this.completedSets[this.exIndex] || [];
      const firstUndone = flags.findIndex((d) => !d);
      if (firstUndone >= 0) this.setIndex = firstUndone;
      if (eff === 'rest') {
        const nextStepObj = this.nextExIndex !== null ? this.steps[this.nextExIndex] : null;
        durationSec = this._getTransitionRestSec(currentStep, nextStepObj);
      } else {
        this.phase = 'work';
        this.pausedFromPhase = null;
        durationSec = resolveStepDurations(currentStep, this.timing).workSec;
      }
      this.phaseDurationSec = durationSec;
      restartPhase = true;
      return { timing: { ...this.timing }, restartPhase, durationSec };
    }

    if (prevAutoFlow && !this.timing.autoFlow) {
      this.pausedFromPhase = null;
      this.nextExIndex = null;
      this.nextSetIndex = null;
      this.phase = 'work';
      if (currentStep.kind === 'amrap' || currentStep.kind === 'emom') {
        this.phaseDurationSec = resolveStepDurations(currentStep, this.timing).workSec;
      } else {
        const ex = currentStep.exercise;
        this.phaseDurationSec =
          currentStep.blockWorkSec > 0
            ? currentStep.blockWorkSec
            : ex && ex.mode === 'time'
              ? Math.max(1, Number(ex.target) || this.timing.workSec)
              : 0;
      }
      return { timing: { ...this.timing }, restartPhase: true, durationSec: this.phaseDurationSec };
    }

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
        durationSec = resolveStepDurations(currentStep, this.timing).workSec;
        this.phaseDurationSec = durationSec;
        restartPhase = true;
      } else if (eff === 'rest') {
        const nextStepObj = this.nextExIndex !== null ? this.steps[this.nextExIndex] : null;
        durationSec = this._getTransitionRestSec(currentStep, nextStepObj);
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
    const currentStep = this.getCurrentStep();
    if (!currentStep) {
      return { label: 'Als Nächstes', name: 'Workout abschließen', target: '', isFinish: true };
    }

    if (eff === 'prep') {
      if (currentStep.kind === 'amrap') {
        return {
          label: 'Gleich startet',
          name: currentStep.blockTitle,
          target: `${currentStep.durationMin} Min. AMRAP`,
          isFinish: false,
        };
      }
      if (currentStep.kind === 'emom') {
        const hasSlots = currentStep.emomSlotsCount >= 2;
        const shortSlot = hasSlots ? `Minute ${String.fromCharCode(65 + currentStep.emomSlotIndex)}` : '';
        return {
          label: 'Gleich startet',
          name: hasSlots ? `${currentStep.blockTitle} · ${shortSlot}` : currentStep.blockTitle,
          target: hasSlots ? `${currentStep.emomMinutesTotal} Min. · A/B` : `${currentStep.emomMinutesTotal} Min.`,
          isFinish: false,
        };
      }
      const dur = resolveStepDurations(currentStep, this.timing);
      const ex = currentStep.exercise;
      return {
        label: 'Gleich startet',
        name: ex.name,
        target:
          ex.mode === 'time' || currentStep.blockWorkSec > 0 || this.timing.preset !== 'exercise'
            ? `Satz 1/${currentStep.setsCount} · ${dur.workSec} Sek.`
            : `Satz 1/${currentStep.setsCount} · ${formatExerciseTargetUnit(ex)}`,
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
        target:
          currentStep.kind === 'amrap'
            ? 'Letzter Block'
            : currentStep.kind === 'emom'
              ? 'Letzte Minute'
              : 'Letzter Satz',
        isFinish: true,
      };
    }

    const nextStep = this.steps[nextRef.exIndex];
    const nextDur = resolveStepDurations(nextStep, this.timing);
    const isBlockChange = nextStep.blockIndex !== currentStep.blockIndex;

    if (nextStep.kind === 'amrap') {
      return {
        label: isBlockChange ? `Nächster Block (${nextStep.blockIndex + 1}/${this.blocks.length})` : 'Als Nächstes',
        name: nextStep.blockTitle,
        target: `${nextStep.durationMin} Min. AMRAP`,
        isFinish: false,
      };
    }

    if (nextStep.kind === 'emom') {
      const hasSlots = nextStep.emomSlotsCount >= 2;
      const shortSlot = hasSlots ? `Minute ${String.fromCharCode(65 + nextStep.emomSlotIndex)}` : '';
      if (!isBlockChange) {
        if (hasSlots) {
          const exPreview = (nextStep.emomExercises || []).map((e) => e.name).slice(0, 2).join(', ');
          const exEllipsis = (nextStep.emomExercises || []).length > 2 ? '…' : '';
          return {
            label: 'Als Nächstes',
            name: `${shortSlot}${exPreview ? ` · ${exPreview}${exEllipsis}` : ''}`,
            target: `Min. ${nextStep.emomMinute}/${nextStep.emomMinutesTotal}`,
            isFinish: false,
          };
        }
        return {
          label: 'Als Nächstes',
          name: `Minute ${nextStep.emomMinute} / ${nextStep.emomMinutesTotal}`,
          target: 'EMOM',
          isFinish: false,
        };
      }
      const titleDisplay = nextStep.blockTitle.toLowerCase().startsWith('block ')
        ? nextStep.blockTitle
        : `Block ${nextStep.blockIndex + 1}: ${nextStep.blockTitle}`;
      return {
        label: `Nächster Block (${nextStep.blockIndex + 1}/${this.blocks.length})`,
        name: hasSlots ? `${titleDisplay} · ${shortSlot}` : titleDisplay,
        target: hasSlots ? `${nextStep.emomMinutesTotal} Min. · A/B` : `${nextStep.emomMinutesTotal} Min.`,
        isFinish: false,
      };
    }

    const nextEx = nextStep.exercise;
    if (nextRef.exIndex === this.exIndex) {
      return {
        label: 'Als Nächstes',
        name: `${nextEx.name} — Satz ${nextRef.setIndex + 1} / ${nextStep.setsCount}`,
        target:
          nextEx.mode === 'time' || nextStep.blockWorkSec > 0 || this.timing.preset !== 'exercise'
            ? `${nextDur.workSec} Sek.`
            : formatExerciseTargetUnit(nextEx),
        isFinish: false,
      };
    }

    const roundSuffix =
      nextStep.roundsTotal > 1 ? ` (Runde ${nextStep.roundNumber}/${nextStep.roundsTotal})` : '';
    const targetText =
      this.timing.preset !== 'exercise' || nextStep.blockWorkSec > 0
        ? nextStep.setsCount > 1
          ? `${nextStep.setsCount} × ${nextDur.workSec} Sek.`
          : `${nextDur.workSec} Sek.`
        : nextStep.setsCount > 1
          ? formatExercisePrescription(nextEx)
          : formatExerciseTargetUnit(nextEx);

    return {
      label: isBlockChange ? `Block ${nextStep.blockIndex + 1} · ${nextStep.blockTitle}` : 'Als Nächstes',
      name: `${nextEx.name}${roundSuffix}`,
      target: targetText,
      isFinish: false,
    };
  }

  /**
   * Build structured upcoming items list (with block headers metadata) for #player-queue-list.
   */
  getUpcomingItems() {
    const startIdx = this.exIndex + 1;
    if (startIdx >= this.steps.length) return [];

    const currentStep = this.getCurrentStep();
    const currentBlockIdx = currentStep ? currentStep.blockIndex : -1;
    const items = [];
    const seenEmomBlocks = new Set();
    let prevBlockIdx = currentBlockIdx;

    for (let idx = startIdx; idx < this.steps.length; idx += 1) {
      const step = this.steps[idx];
      const block = this.blocks[step.blockIndex];

      // Skip remaining minutes of the currently running EMOM block and collapse upcoming EMOM blocks to 1 item
      if (step.kind === 'emom') {
        if (step.blockIndex === currentBlockIdx) continue;
        if (seenEmomBlocks.has(step.blockIndex)) continue;
        seenEmomBlocks.add(step.blockIndex);
      }

      const isBlockStart = this.isMultiBlock && step.blockIndex !== prevBlockIdx;
      prevBlockIdx = step.blockIndex;
      const isNext = items.length === 0;

      if (step.kind === 'amrap') {
        const previewNames = step.amrapExercises.map((e) => e.name).slice(0, 3).join(' · ');
        const note =
          step.amrapExercises.length > 0
            ? `${step.amrapExercises.length} Übungen: ${previewNames}${step.amrapExercises.length > 3 ? ' …' : ''}`
            : '';
        items.push({
          stepIndex: idx,
          blockIndex: step.blockIndex,
          blockType: 'amrap',
          blockTitle: step.blockTitle,
          blockMeta: buildBlockMetaLabel(block, this.timing),
          isBlockStart,
          isNext,
          kind: 'amrap',
          displayNum: step.blockIndex + 1,
          name: step.blockTitle,
          note,
          meta: `${step.durationMin} Min. AMRAP`,
        });
      } else if (step.kind === 'emom') {
        const hasSlots = step.emomSlotsCount >= 2;
        const previewList = hasSlots ? block.exercises || [] : step.emomExercises || [];
        const previewNames = previewList.map((e) => e.name).slice(0, 3).join(' · ');
        const note =
          previewList.length > 0
            ? `${hasSlots ? 'A/B Wechsel · ' : ''}${previewList.length} Übungen: ${previewNames}${previewList.length > 3 ? ' …' : ''}`
            : hasSlots
              ? 'Wechselnd A / B'
              : '';
        items.push({
          stepIndex: idx,
          blockIndex: step.blockIndex,
          blockType: 'emom',
          blockTitle: step.blockTitle,
          blockMeta: buildBlockMetaLabel(block, this.timing),
          isBlockStart,
          isNext,
          kind: 'emom',
          displayNum: step.blockIndex + 1,
          name: step.blockTitle,
          note,
          meta: hasSlots ? `${step.emomMinutesTotal} Min. · A/B` : `${step.emomMinutesTotal} Min.`,
        });
      } else {
        const ex = step.exercise;
        const dur = resolveStepDurations(step, this.timing);
        const sets = Math.max(1, step.setsCount);
        let meta;
        if (this.timing.preset !== 'exercise' || step.blockWorkSec > 0) {
          meta = sets > 1 ? `${sets} × ${dur.workSec} Sek.` : `${dur.workSec} Sek.`;
        } else if (ex.mode === 'time') {
          meta = sets > 1 ? `${sets} × ${ex.target} Sek.` : `${ex.target} Sek.`;
        } else {
          meta = sets > 1 ? `${sets} × ${ex.target} Wdh.` : `${ex.target} Wdh.`;
        }
        const roundNote =
          step.roundsTotal > 1 ? `Runde ${step.roundNumber}/${step.roundsTotal}` : '';
        const note = [roundNote, ex.note].filter(Boolean).join(' · ');

        items.push({
          stepIndex: idx,
          blockIndex: step.blockIndex,
          blockType: 'hiit',
          blockTitle: step.blockTitle,
          blockMeta: buildBlockMetaLabel(block, this.timing),
          isBlockStart,
          isNext,
          kind: 'hiit',
          displayNum: this.isMultiBlock ? step.exerciseIndexInBlock + 1 : idx + 1,
          name: ex.name,
          note,
          meta,
        });
      }
    }

    return items;
  }

  getProgress(currentPhaseFraction = 0) {
    let setsDone = 0;
    let setsTotal = 0;
    let exercisesDone = 0;

    for (const arr of this.completedSets) {
      setsTotal += arr.length;
      const doneCount = arr.filter(Boolean).length;
      setsDone += doneCount;
      if (doneCount > 0) exercisesDone += 1;
    }

    if (this.phase === 'complete') {
      return {
        setsDone,
        setsTotal,
        exercisesDone,
        exercisesTotal: this.steps.length,
        pct: 100,
      };
    }

    // Compute smooth timeline position across steps/sets (works during AMRAP, EMOM Min 1, and after Skip/Jump)
    let passedUnits = 0;
    const curStepIdx = Math.max(0, Math.min(this.exIndex, this.completedSets.length - 1));
    for (let i = 0; i < curStepIdx; i += 1) {
      passedUnits += this.completedSets[i].length;
    }
    const curFlags = this.completedSets[curStepIdx] || [];
    passedUnits += Math.max(0, Math.min(this.setIndex, curFlags.length));

    const effPhase = this.getEffectivePhase();
    const clampedFraction = Math.max(0, Math.min(1, Number(currentPhaseFraction) || 0));
    if (effPhase === 'work') {
      passedUnits += clampedFraction;
    } else if (effPhase === 'rest') {
      passedUnits += 1;
    }

    const effectiveProgress = Math.min(setsTotal, Math.max(setsDone, passedUnits));
    const pct = setsTotal > 0 ? Math.min(100, Math.round((effectiveProgress / setsTotal) * 100)) : 0;

    return {
      setsDone,
      setsTotal,
      exercisesDone,
      exercisesTotal: this.steps.length,
      pct,
    };
  }
}
