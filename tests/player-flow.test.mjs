import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PLAYER_TIMING,
  TabataFlowEngine,
  formatTimingSummary,
  normalizePlayerTiming,
  resolveExerciseDurations,
} from '../js/player-flow.js';
import { MemoryStorage, WorkoutStore } from '../js/store.js';
import { DRIVE_WORKOUTS } from '../js/drive-workouts.js';

function makeSampleWorkout() {
  return {
    id: 'w-test',
    title: 'Tabata Mix Test',
    exercises: [
      { id: 'ex-1', name: 'Kniebeugen', mode: 'reps', sets: 2, target: 15, restSec: 40 },
      { id: 'ex-2', name: 'Plank', mode: 'time', sets: 2, target: 30, restSec: 15 },
    ],
  };
}

test('resolveExerciseDurations handles exercise preset vs Tabata presets & custom', () => {
  const repsEx = { name: 'Liegestütze', mode: 'reps', sets: 3, target: 12, restSec: 45 };
  const repsNoRest = { name: 'Crunches', mode: 'reps', sets: 3, target: 20, restSec: 0 };
  const timeEx = { name: 'Plank', mode: 'time', sets: 3, target: 60, restSec: 20 };

  // Preset: 'exercise'
  assert.deepEqual(
    resolveExerciseDurations(timeEx, { preset: 'exercise', workSec: 45, restSec: 15 }),
    { workSec: 60, restSec: 20 }
  );
  assert.deepEqual(
    resolveExerciseDurations(repsEx, { preset: 'exercise', workSec: 45, restSec: 15 }),
    { workSec: 45, restSec: 45 }
  );
  assert.deepEqual(
    resolveExerciseDurations(repsNoRest, { preset: 'exercise', workSec: 45, restSec: 15 }),
    { workSec: 45, restSec: 15 }
  );

  // Preset: '30-15' overrides all exercises uniformly
  assert.deepEqual(
    resolveExerciseDurations(timeEx, { preset: '30-15' }),
    { workSec: 30, restSec: 15 }
  );
  assert.deepEqual(
    resolveExerciseDurations(repsEx, { preset: '30-15' }),
    { workSec: 30, restSec: 15 }
  );

  // Preset: 'custom' overrides uniformly with user workSec/restSec
  assert.deepEqual(
    resolveExerciseDurations(timeEx, { preset: 'custom', workSec: 50, restSec: 25 }),
    { workSec: 50, restSec: 25 }
  );

  assert.equal(formatTimingSummary({ preset: 'exercise' }), 'Timing: Übungszeit');
  assert.equal(formatTimingSummary({ preset: '45-15' }), 'Timing: 45s / 15s');
  assert.equal(formatTimingSummary({ preset: 'custom', workSec: 50, restSec: 20 }), 'Timing: 50s / 20s');
});

test('TabataFlowEngine runs full workout automatically top-to-bottom across sets & exercises without manual clicks', () => {
  const workout = makeSampleWorkout();
  const engine = new TabataFlowEngine(workout, {
    ...DEFAULT_PLAYER_TIMING,
    preset: 'exercise',
    workSec: 45,
    restSec: 15,
    prepSec: 5,
  });

  // 1) Start -> Prep (5s) previewing Exercise 1
  const s0 = engine.start();
  assert.equal(s0.phase, 'prep');
  assert.equal(s0.durationSec, 5);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 0);
  assert.equal(engine.getUpNextInfo().label, 'Gleich startet');
  assert.equal(engine.getUpNextInfo().name, 'Kniebeugen');

  // 2) Prep done -> Ex 1, Set 1 Work (45s for reps exercise)
  const s1 = engine.completeCurrentPhase();
  assert.equal(s1.phase, 'work');
  assert.equal(s1.durationSec, 45);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 0);

  // 3) Ex 1, Set 1 done -> Rest (40s from exercise) previewing Ex 1 Set 2
  const s2 = engine.completeCurrentPhase();
  assert.equal(s2.phase, 'rest');
  assert.equal(s2.durationSec, 40);
  assert.equal(engine.completedSets[0][0], true);
  assert.equal(engine.nextExIndex, 0);
  assert.equal(engine.nextSetIndex, 1);
  assert.match(engine.getUpNextInfo().name, /Kniebeugen.*Satz 2/);

  // 4) Rest done -> Ex 1, Set 2 Work (45s)
  const s3 = engine.completeCurrentPhase();
  assert.equal(s3.phase, 'work');
  assert.equal(s3.durationSec, 45);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 1);

  // 5) Ex 1, Set 2 done -> Rest (40s) previewing Exercise 2 (Plank)
  const s4 = engine.completeCurrentPhase();
  assert.equal(s4.phase, 'rest');
  assert.equal(s4.durationSec, 40);
  assert.equal(engine.completedSets[0][1], true);
  assert.equal(engine.nextExIndex, 1);
  assert.equal(engine.nextSetIndex, 0);
  assert.equal(engine.getUpNextInfo().name, 'Plank');

  // 6) Rest done -> automatically switches to Exercise 2, Set 1 Work (30s from Plank)
  const s5 = engine.completeCurrentPhase();
  assert.equal(s5.phase, 'work');
  assert.equal(s5.durationSec, 30);
  assert.equal(engine.exIndex, 1);
  assert.equal(engine.setIndex, 0);

  // 7) Ex 2, Set 1 done -> Rest (15s from Plank)
  const s6 = engine.completeCurrentPhase();
  assert.equal(s6.phase, 'rest');
  assert.equal(s6.durationSec, 15);
  assert.equal(engine.completedSets[1][0], true);
  assert.equal(engine.nextExIndex, 1);
  assert.equal(engine.nextSetIndex, 1);

  // 8) Rest done -> Ex 2, Set 2 Work (30s)
  const s7 = engine.completeCurrentPhase();
  assert.equal(s7.phase, 'work');
  assert.equal(s7.durationSec, 30);
  assert.equal(engine.exIndex, 1);
  assert.equal(engine.setIndex, 1);
  assert.equal(engine.getUpNextInfo().isFinish, true);

  // 9) Last set done -> automatically completes workout (no trailing rest!)
  const s8 = engine.completeCurrentPhase();
  assert.equal(s8.phase, 'complete');
  assert.equal(s8.completed, true);
  assert.equal(engine.completedSets[1][1], true);
  assert.deepEqual(engine.getProgress(), {
    setsDone: 4,
    setsTotal: 4,
    exercisesDone: 2,
    exercisesTotal: 2,
    pct: 100,
  });
});

test('TabataFlowEngine skips prep when prepSec === 0 and skips rest when restSec === 0', () => {
  const workout = makeSampleWorkout();
  const engine = new TabataFlowEngine(workout, {
    autoFlow: true,
    preset: 'custom',
    workSec: 20,
    restSec: 0,
    prepSec: 0,
  });

  const startRes = engine.start();
  assert.equal(startRes.phase, 'work');
  assert.equal(startRes.durationSec, 20);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 0);

  // Set 1 finishes -> directly jumps to Set 2 work without rest
  const next1 = engine.completeCurrentPhase();
  assert.equal(next1.phase, 'work');
  assert.equal(next1.durationSec, 20);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 1);

  // Set 2 finishes -> directly jumps to Exercise 2 Set 1 work without rest
  const next2 = engine.completeCurrentPhase();
  assert.equal(next2.phase, 'work');
  assert.equal(next2.durationSec, 20);
  assert.equal(engine.exIndex, 1);
  assert.equal(engine.setIndex, 0);
});

test('TabataFlowEngine supports pause/resume, addRestSeconds, skipRest and early set tap', () => {
  const workout = makeSampleWorkout();
  const engine = new TabataFlowEngine(workout, {
    autoFlow: true,
    preset: '30-15',
    prepSec: 5,
  });

  engine.start(); // prep
  engine.pause();
  assert.equal(engine.phase, 'paused');
  assert.equal(engine.pausedFromPhase, 'prep');
  engine.resume();
  assert.equal(engine.phase, 'prep');
  assert.equal(engine.pausedFromPhase, null);

  engine.completeCurrentPhase(); // work (Ex 1 Set 1, 30s)
  assert.equal(engine.phase, 'work');
  assert.equal(engine.phaseDurationSec, 30);

  // Tapping the current set finishes it early and enters rest (15s)
  const tapRes = engine.handleSetTap(0);
  assert.equal(tapRes.phase, 'rest');
  assert.equal(tapRes.durationSec, 15);
  assert.equal(engine.completedSets[0][0], true);

  // Add +15s to rest
  const addRes = engine.addRestSeconds(15);
  assert.equal(addRes.added, 15);
  assert.equal(engine.phaseDurationSec, 30);

  // Pause during rest and skipRest -> jumps directly to Ex 1 Set 2 work
  engine.pause();
  assert.equal(engine.phase, 'paused');
  assert.equal(engine.pausedFromPhase, 'rest');

  const skipRes = engine.skipRest();
  assert.equal(skipRes.phase, 'work');
  assert.equal(skipRes.durationSec, 30);
  assert.equal(engine.exIndex, 0);
  assert.equal(engine.setIndex, 1);
});

test('TabataFlowEngine handles manual navigation, manual mode toggle and WorkoutStore timing persistence', () => {
  const workout = makeSampleWorkout();
  const engine = new TabataFlowEngine(workout, {
    autoFlow: false,
    preset: 'exercise',
    prepSec: 5,
  });

  const startRes = engine.start();
  assert.equal(startRes.phase, 'work');
  assert.equal(startRes.durationSec, 0); // reps exercise in manual mode -> no forced countdown

  // Manual next exercise switches to Plank (time exercise, 30s)
  const nextRes = engine.goToNextExercise();
  assert.equal(engine.exIndex, 1);
  assert.equal(nextRes.durationSec, 30);

  // Prev exercise returns to Kniebeugen
  engine.goToPrevExercise();
  assert.equal(engine.exIndex, 0);

  // Next twice finishes workout
  engine.goToNextExercise();
  const finishRes = engine.goToNextExercise();
  assert.equal(finishRes.phase, 'complete');
  assert.equal(finishRes.completed, true);

  // Persist playerTiming in WorkoutStore
  const storage = new MemoryStorage();
  const store1 = new WorkoutStore({ storage, seedDefaults: false });
  store1.load();
  assert.deepEqual(store1.getPlayerTiming(), normalizePlayerTiming(DEFAULT_PLAYER_TIMING));

  store1.setPlayerTiming({ autoFlow: true, preset: '40-20', prepSec: 10 });

  const store2 = new WorkoutStore({ storage, seedDefaults: false });
  store2.load();
  assert.deepEqual(store2.getPlayerTiming(), {
    autoFlow: true,
    preset: '40-20',
    workSec: 40,
    restSec: 20,
    prepSec: 10,
  });
});

test('TabataFlowEngine.jumpToExercise works cleanly during work, rest, paused and invalid indices', () => {
  const workout = {
    id: 'w-jump',
    title: 'Jump Test',
    exercises: [
      { id: 'ex-1', name: 'Kniebeugen', mode: 'reps', sets: 2, target: 15, restSec: 30 },
      { id: 'ex-2', name: 'Liegestütze', mode: 'reps', sets: 2, target: 12, restSec: 30 },
      { id: 'ex-3', name: 'Plank', mode: 'time', sets: 2, target: 45, restSec: 20 },
    ],
  };

  const engine = new TabataFlowEngine(workout, {
    autoFlow: true,
    preset: 'exercise',
    workSec: 40,
    restSec: 15,
    prepSec: 0,
  });

  engine.start(); // Ex 0 Set 0 work (40s)
  assert.equal(engine.phase, 'work');
  assert.equal(engine.exIndex, 0);

  // Invalid index -> noop
  assert.equal(engine.jumpToExercise(-1).event, 'noop');
  assert.equal(engine.jumpToExercise(3).event, 'noop');
  assert.equal(engine.jumpToExercise(1.5).event, 'noop');

  // 1) Jump during 'work' directly to Exercise 2 (Plank, 45s)
  const j1 = engine.jumpToExercise(2);
  assert.equal(j1.phase, 'work');
  assert.equal(j1.event, 'work-start');
  assert.equal(j1.durationSec, 45);
  assert.equal(engine.exIndex, 2);
  assert.equal(engine.setIndex, 0);

  // Complete Ex 2 Set 0 -> enters 'rest' (20s)
  const restRes = engine.completeCurrentPhase();
  assert.equal(restRes.phase, 'rest');
  assert.equal(engine.completedSets[2][0], true);

  // 2) Jump during 'rest' to Exercise 1 -> cancels rest and enters work (40s)
  const j2 = engine.jumpToExercise(1);
  assert.equal(j2.phase, 'work');
  assert.equal(j2.durationSec, 40);
  assert.equal(engine.exIndex, 1);
  assert.equal(engine.setIndex, 0);
  assert.equal(engine.nextExIndex, null);
  assert.equal(engine.nextSetIndex, null);

  // 3) Pause and jump back to Exercise 2 (where Set 0 is already done) -> stays paused, selects Set 1!
  engine.pause();
  assert.equal(engine.phase, 'paused');

  const j3 = engine.jumpToExercise(2);
  assert.equal(j3.phase, 'paused');
  assert.equal(j3.pausedFromPhase, 'work');
  assert.equal(j3.event, 'jump-paused');
  assert.equal(j3.durationSec, 45);
  assert.equal(engine.exIndex, 2);
  assert.equal(engine.setIndex, 1);
  assert.equal(engine.phase, 'paused');
  assert.equal(engine.pausedFromPhase, 'work');

  // Resuming enters 'work' on Ex 2 Set 1
  const resumed = engine.resume();
  assert.equal(resumed.phase, 'work');
  assert.equal(engine.phase, 'work');
});

test('TabataFlowEngine runs combined multi-block workout: AMRAP -> Block Rest -> HIIT 90s -> Block Rest -> HIIT 45s -> Complete', () => {
  const comboWorkout = {
    id: 'w-combo',
    title: 'Kombi AMRAP + HIIT',
    blocks: [
      {
        id: 'blk-1',
        type: 'amrap',
        title: 'Warmup AMRAP',
        durationMin: 10,
        restAfterBlockSec: 60,
        exercises: [
          { id: 'e1', name: 'Push-Ups', mode: 'reps', sets: 1, target: 5 },
          { id: 'e2', name: 'Burpees', mode: 'reps', sets: 1, target: 3 },
        ],
      },
      {
        id: 'blk-2',
        type: 'hiit',
        title: '90s Intervall',
        workSec: 90,
        restSec: 30,
        rounds: 1,
        restAfterBlockSec: 60,
        exercises: [
          { id: 'e3', name: 'Pull-Ups', mode: 'time', sets: 1, target: 90, restSec: 30 },
          { id: 'e4', name: 'Slow-Dips', mode: 'time', sets: 1, target: 90, restSec: 30 },
        ],
      },
      {
        id: 'blk-3',
        type: 'hiit',
        title: '45s Finisher',
        workSec: 45,
        restSec: 15,
        rounds: 1,
        restAfterBlockSec: 0,
        exercises: [
          { id: 'e5', name: 'Mountain Climbers', mode: 'time', sets: 1, target: 45, restSec: 15 },
        ],
      },
    ],
  };

  const engine = new TabataFlowEngine(comboWorkout, {
    autoFlow: true,
    preset: 'exercise',
    prepSec: 5,
  });

  assert.equal(engine.isMultiBlock, true);
  assert.equal(engine.blocks.length, 3);
  assert.equal(engine.steps.length, 4); // 1 AMRAP + 2 HIIT(90s) + 1 HIIT(45s)

  // Start -> Prep (5s) for AMRAP
  const s0 = engine.start();
  assert.equal(s0.phase, 'prep');
  assert.equal(engine.getCurrentBlockType(), 'amrap');
  assert.equal(engine.getUpNextInfo().name, 'Warmup AMRAP');

  // Prep -> AMRAP Work (600s = 10:00)
  const s1 = engine.completeCurrentPhase();
  assert.equal(s1.phase, 'work');
  assert.equal(s1.durationSec, 600);
  assert.equal(engine.getCurrentStep().amrapExercises.length, 2);

  // AMRAP Round Counter (+1, +1, -1, floor at 0)
  assert.equal(engine.addAmrapRound(1), 1);
  assert.equal(engine.addAmrapRound(1), 2);
  assert.equal(engine.addAmrapRound(-1), 1);
  assert.equal(engine.addAmrapRound(-5), 0);
  assert.equal(engine.addAmrapRound(3), 3);

  // Check queue items include block headers for upcoming HIIT blocks
  const upcoming = engine.getUpcomingItems();
  assert.equal(upcoming.length, 3);
  assert.equal(upcoming[0].isBlockStart, true);
  assert.equal(upcoming[0].blockTitle, '90s Intervall');
  assert.equal(upcoming[0].name, 'Pull-Ups');
  assert.equal(upcoming[1].isBlockStart, false);
  assert.equal(upcoming[2].isBlockStart, true);
  assert.equal(upcoming[2].blockTitle, '45s Finisher');

  // AMRAP ends -> Block Rest (60s) previewing Block 2 Pull-Ups
  const s2 = engine.completeCurrentPhase();
  assert.equal(s2.phase, 'rest');
  assert.equal(s2.durationSec, 60);
  assert.equal(engine.getUpNextInfo().name, 'Pull-Ups');

  // Block Rest ends -> Block 2 Ex 1 (Pull-Ups, 90s)
  const s3 = engine.completeCurrentPhase();
  assert.equal(s3.phase, 'work');
  assert.equal(s3.durationSec, 90);
  assert.equal(engine.getCurrentBlockType(), 'hiit');
  assert.equal(engine.getCurrentExercise().name, 'Pull-Ups');

  // Ex 1 done -> Intra-block Rest (30s)
  const s4 = engine.completeCurrentPhase();
  assert.equal(s4.phase, 'rest');
  assert.equal(s4.durationSec, 30);

  // Rest done -> Block 2 Ex 2 (Slow-Dips, 90s)
  const s5 = engine.completeCurrentPhase();
  assert.equal(s5.phase, 'work');
  assert.equal(s5.durationSec, 90);
  assert.equal(engine.getCurrentExercise().name, 'Slow-Dips');

  // Block 2 Ex 2 done -> Block Rest (60s from block.restAfterBlockSec, NOT 30s!)
  const s6 = engine.completeCurrentPhase();
  assert.equal(s6.phase, 'rest');
  assert.equal(s6.durationSec, 60);
  assert.equal(engine.getUpNextInfo().name, 'Mountain Climbers');

  // Block Rest done -> Block 3 Ex 1 (Mountain Climbers, 45s)
  const s7 = engine.completeCurrentPhase();
  assert.equal(s7.phase, 'work');
  assert.equal(s7.durationSec, 45);
  assert.equal(engine.getCurrentExercise().name, 'Mountain Climbers');

  // Final exercise done -> Complete!
  const s8 = engine.completeCurrentPhase();
  assert.equal(s8.phase, 'complete');
  assert.equal(s8.completed, true);

  // Verify AMRAP summary recorded rounds
  assert.deepEqual(engine.getAmrapSummary(), [
    { blockIndex: 0, blockTitle: 'Warmup AMRAP', durationMin: 10, rounds: 3 },
  ]);
});

test('TabataFlowEngine handles multi-round HIIT circuit & jumpToStep across blocks while preserving AMRAP duration under global preset', () => {
  const workout = {
    id: 'w-circuit',
    title: 'Multi-Round Circuit',
    blocks: [
      {
        id: 'b-amrap',
        type: 'amrap',
        title: 'Warmup',
        durationMin: 5,
        restAfterBlockSec: 30,
        exercises: [{ id: 'e1', name: 'Burpees', mode: 'reps', sets: 1, target: 5 }],
      },
      {
        id: 'b-hiit',
        type: 'hiit',
        title: 'Zirkel 2 Runden',
        workSec: 40,
        restSec: 20,
        rounds: 2,
        restAfterBlockSec: 0,
        exercises: [
          { id: 'e2', name: 'Squats', mode: 'time', sets: 1, target: 40, restSec: 20 },
          { id: 'e3', name: 'Plank', mode: 'time', sets: 1, target: 40, restSec: 20 },
        ],
      },
    ],
  };

  // Global preset 30-15 overrides HIIT block, but AMRAP still keeps 5 Min (300s)!
  const engine = new TabataFlowEngine(workout, {
    autoFlow: true,
    preset: '30-15',
    prepSec: 0,
  });

  assert.equal(engine.steps.length, 5); // 1 AMRAP + (2 exercises × 2 rounds)

  const start = engine.start();
  assert.equal(start.phase, 'work');
  assert.equal(start.durationSec, 300); // AMRAP keeps 5 min

  // Jump directly to Round 2 Exercise 1 (stepIndex = 3)
  const jump = engine.jumpToStep(3);
  assert.equal(jump.phase, 'work');
  assert.equal(jump.durationSec, 30); // Global 30-15 applies to HIIT
  assert.equal(engine.getCurrentStep().roundNumber, 2);
  assert.equal(engine.getCurrentExercise().name, 'Squats');
});

test('TabataFlowEngine marks isWorkoutStart exactly once when the first exercise begins', () => {
  const workout = {
    id: 'w-whistle',
    title: 'Whistle Kickoff Test',
    exercises: [
      { id: 'e1', name: 'Burpees', mode: 'time', sets: 1, target: 30, restSec: 15 },
      { id: 'e2', name: 'Plank', mode: 'time', sets: 1, target: 30, restSec: 0 },
    ],
  };

  // Case 1: with prepSec > 0 -> prep-start has no kickoff flag, first work-start DOES
  const withPrep = new TabataFlowEngine(workout, { autoFlow: true, preset: 'exercise', prepSec: 5 });
  const prep = withPrep.start();
  assert.equal(prep.event, 'prep-start');
  assert.notEqual(prep.isWorkoutStart, true);

  const firstWork = withPrep.completeCurrentPhase();
  assert.equal(firstWork.event, 'work-start');
  assert.equal(firstWork.isWorkoutStart, true);

  const rest = withPrep.completeCurrentPhase();
  assert.equal(rest.event, 'rest-start');

  const secondWork = withPrep.completeCurrentPhase();
  assert.equal(secondWork.event, 'work-start');
  assert.equal(secondWork.isWorkoutStart, false);

  // Jumping back to Exercise 0 later must NOT re-trigger kickoff whistle
  const jumpBack = withPrep.jumpToExercise(0);
  assert.equal(jumpBack.isWorkoutStart, false);

  // Case 2: prepSec === 0 -> immediate start triggers isWorkoutStart
  const noPrep = new TabataFlowEngine(workout, { autoFlow: true, preset: 'exercise', prepSec: 0 });
  const directWork = noPrep.start();
  assert.equal(directWork.event, 'work-start');
  assert.equal(directWork.isWorkoutStart, true);

  // Case 3: manual mode -> manual-start triggers isWorkoutStart
  const manual = new TabataFlowEngine(workout, { autoFlow: false, preset: 'exercise', prepSec: 5 });
  const manualStart = manual.start();
  assert.equal(manualStart.event, 'manual-start');
  assert.equal(manualStart.isWorkoutStart, true);
});

test('TabataFlowEngine runs consecutive EMOM blocks (default 2 Min.), no extra rest between minutes, restAfterBlockSec between blocks, toggleEmomMinuteDone, and ignores global HIIT preset', () => {
  const emomWorkout = {
    id: 'w-emom',
    title: 'Double EMOM Test',
    blocks: [
      {
        id: 'blk-emom-1',
        type: 'emom',
        title: 'EMOM 1 · Pull & Push',
        durationMin: 2,
        restAfterBlockSec: 60,
        exercises: [
          { id: 'e1', name: 'Pull-Ups', mode: 'reps', sets: 1, target: 6 },
          { id: 'e2', name: 'Push-Ups', mode: 'reps', sets: 1, target: 10 },
        ],
      },
      {
        id: 'blk-emom-2',
        type: 'emom',
        title: 'EMOM 2 · Core Finisher',
        durationMin: 3,
        restAfterBlockSec: 0,
        exercises: [
          { id: 'e3', name: 'Burpees', mode: 'reps', sets: 1, target: 8 },
        ],
      },
    ],
  };

  // Global preset 30-15 must NOT override EMOM's 60-second minutes!
  const engine = new TabataFlowEngine(emomWorkout, {
    autoFlow: true,
    preset: '30-15',
    prepSec: 5,
  });

  assert.equal(engine.isMultiBlock, true);
  assert.equal(engine.blocks.length, 2);
  assert.equal(engine.steps.length, 5); // 2 minutes + 3 minutes

  // Prep (5s) -> EMOM 1 Minute 1 (60s)
  const s0 = engine.start();
  assert.equal(s0.phase, 'prep');
  assert.equal(engine.getCurrentBlockType(), 'emom');

  const s1 = engine.completeCurrentPhase();
  assert.equal(s1.phase, 'work');
  assert.equal(s1.event, 'work-start');
  assert.equal(s1.isWorkoutStart, true);
  assert.equal(s1.durationSec, 60); // NOT 30s from preset!
  assert.equal(engine.getCurrentStep().emomMinute, 1);
  assert.equal(engine.getCurrentStep().emomMinutesTotal, 2);
  assert.equal(engine.getCurrentStep().emomDoneInMinute, false);

  // Up next during Minute 1 -> Minute 2 / 2
  assert.equal(engine.getUpNextInfo().name, 'Minute 2 / 2');

  // Queue collapses upcoming EMOM 2 (3 mins) into ONE compact block item jumping to stepIndex 2!
  const upcoming = engine.getUpcomingItems();
  assert.equal(upcoming.length, 1);
  assert.equal(upcoming[0].kind, 'emom');
  assert.equal(upcoming[0].stepIndex, 2);
  assert.equal(upcoming[0].name, 'EMOM 2 · Core Finisher');
  assert.equal(upcoming[0].meta, '3 Min.');

  // Toggle "Fertig -> Rest-Time" without stopping phase
  assert.equal(engine.toggleEmomMinuteDone(), true);
  assert.equal(engine.phase, 'work');
  assert.equal(engine.getCurrentStep().emomDoneInMinute, true);
  assert.equal(engine.toggleEmomMinuteDone(), false);
  assert.equal(engine.toggleEmomMinuteDone(), true);

  // Minute 1 finishes -> NO extra rest! Directly jumps into Minute 2 (work-start, 60s, emomDoneInMinute reset to false)
  const s2 = engine.completeCurrentPhase();
  assert.equal(s2.phase, 'work');
  assert.equal(s2.event, 'work-start');
  assert.equal(s2.isWorkoutStart, false);
  assert.equal(s2.durationSec, 60);
  assert.equal(engine.getCurrentStep().emomMinute, 2);
  assert.equal(engine.getCurrentStep().emomDoneInMinute, false);

  // Up next during last minute of EMOM 1 -> Block 2: EMOM 2
  assert.match(engine.getUpNextInfo().name, /Block 2: EMOM 2/);

  // Minute 2 finishes -> Block Rest (60s from restAfterBlockSec)
  const s3 = engine.completeCurrentPhase();
  assert.equal(s3.phase, 'rest');
  assert.equal(s3.event, 'rest-start');
  assert.equal(s3.durationSec, 60);

  // Block Rest finishes -> EMOM 2 Minute 1 (60s)
  const s4 = engine.completeCurrentPhase();
  assert.equal(s4.phase, 'work');
  assert.equal(s4.durationSec, 60);
  assert.equal(engine.getCurrentStep().blockIndex, 1);
  assert.equal(engine.getCurrentStep().emomMinute, 1);
  assert.equal(engine.getCurrentStep().emomMinutesTotal, 3);

  // Remaining minutes of EMOM 2 run straight through to complete
  const s5 = engine.completeCurrentPhase(); // Min 2
  assert.equal(s5.phase, 'work');
  assert.equal(engine.getCurrentStep().emomMinute, 2);
  const s6 = engine.completeCurrentPhase(); // Min 3
  assert.equal(s6.phase, 'work');
  assert.equal(engine.getCurrentStep().emomMinute, 3);
  const s7 = engine.completeCurrentPhase(); // Complete!
  assert.equal(s7.phase, 'complete');
  assert.equal(s7.completed, true);
});

test('TabataFlowEngine runs the full 32-minute alternating Odd/Even EMOM workout across all 3 blocks (A/B slots + 60s block pauses)', () => {
  const oddEvenWorkout = DRIVE_WORKOUTS.find((w) => w.id === 'custom-emom-oddeven');
  assert.ok(oddEvenWorkout, 'Expected custom-emom-oddeven in DRIVE_WORKOUTS');
  assert.equal(oddEvenWorkout.durationMin, 32);
  assert.equal(oddEvenWorkout.blocks.length, 3);

  const engine = new TabataFlowEngine(oddEvenWorkout, {
    autoFlow: true,
    preset: 'exercise',
    prepSec: 5,
  });

  assert.equal(engine.steps.length, 30); // 10 + 10 + 10 minutes

  // Prep -> Block 1 Minute 1 (Slot A · Ungerade)
  const prep = engine.start();
  assert.equal(prep.phase, 'prep');
  assert.match(engine.getUpNextInfo().name, /Block 1.*Minute A/);

  const b1m1 = engine.completeCurrentPhase();
  assert.equal(b1m1.phase, 'work');
  assert.equal(b1m1.durationSec, 60);
  assert.equal(engine.getCurrentStep().blockIndex, 0);
  assert.equal(engine.getCurrentStep().emomMinute, 1);
  assert.equal(engine.getCurrentStep().emomSlotIndex, 0);
  assert.equal(engine.getCurrentStep().emomSlotsCount, 2);
  assert.match(engine.getCurrentStep().emomSlotLabel, /Minute A · Ungerade/);
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Push Ups', 'Goblet Squats', 'Single Leg V-Ups']
  );

  // UpNext during Block 1 Min 1 previews Min 2 Slot B + its exercises concisely
  const upNextM2 = engine.getUpNextInfo();
  assert.match(upNextM2.name, /^Minute B · Thrusters/);
  assert.equal(upNextM2.target, 'Min. 2/10');

  // Queue shows Block 2 (stepIndex 10) & Block 3 (stepIndex 20) as 2 compact entries
  const queue = engine.getUpcomingItems();
  assert.equal(queue.length, 2);
  assert.equal(queue[0].stepIndex, 10);
  assert.equal(queue[0].blockTitle, 'Block 2 (Min. 12–21)');
  assert.equal(queue[1].stepIndex, 20);
  assert.equal(queue[1].blockTitle, 'Block 3 (Min. 23–32)');

  // Block 1 Min 2 (Slot B · Gerade)
  const b1m2 = engine.completeCurrentPhase();
  assert.equal(b1m2.phase, 'work');
  assert.equal(b1m2.durationSec, 60);
  assert.equal(engine.getCurrentStep().emomMinute, 2);
  assert.equal(engine.getCurrentStep().emomSlotIndex, 1);
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Thrusters', 'Mountain Climbers', 'Jump Switch Lunges']
  );

  // Advance through Block 1 Minutes 3..10 (alternating A/B/A/B...)
  for (let m = 3; m <= 10; m += 1) {
    const res = engine.completeCurrentPhase();
    assert.equal(res.phase, 'work');
    assert.equal(engine.getCurrentStep().emomMinute, m);
    assert.equal(engine.getCurrentStep().emomSlotIndex, (m - 1) % 2);
  }
  assert.equal(engine.getCurrentStep().emomMinute, 10);
  assert.equal(engine.getCurrentStep().emomSlotIndex, 1); // Minute 10 = Slot B

  // Block 1 finishes -> 60s Block Pause previewing Block 2 + Minute A
  const pause1 = engine.completeCurrentPhase();
  assert.equal(pause1.phase, 'rest');
  assert.equal(pause1.durationSec, 60);
  assert.match(engine.getUpNextInfo().name, /Block 2.*Minute A$/);

  // Block 2 Min 1 = Slot A (Chest Press, Glute Bridge (DB), Bicycles)
  const b2m1 = engine.completeCurrentPhase();
  assert.equal(b2m1.phase, 'work');
  assert.equal(engine.getCurrentStep().blockIndex, 1);
  assert.equal(engine.getCurrentStep().emomMinute, 1);
  assert.equal(engine.getCurrentStep().emomSlotIndex, 0);
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Chest Press', 'Glute Bridge (DB)', 'Bicycles']
  );

  // Block 2 Min 2 = Slot B (Upright Rows, Dumbbell Swing, Half Burpees)
  engine.completeCurrentPhase();
  assert.equal(engine.getCurrentStep().emomSlotIndex, 1);
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Upright Rows', 'Dumbbell Swing', 'Half Burpees']
  );

  // Finish Block 2 (Min 3..10) -> 60s Block Pause
  for (let m = 3; m <= 10; m += 1) {
    engine.completeCurrentPhase();
  }
  const pause2 = engine.completeCurrentPhase();
  assert.equal(pause2.phase, 'rest');
  assert.equal(pause2.durationSec, 60);
  assert.match(engine.getUpNextInfo().name, /Block 3.*Minute A$/);

  // Block 3 Min 1..10 -> Complete!
  const b3m1 = engine.completeCurrentPhase();
  assert.equal(b3m1.phase, 'work');
  assert.equal(engine.getCurrentStep().blockIndex, 2);
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Bent Over Rows', 'Suitcase Squat', 'High Knees']
  );

  const b3m2 = engine.completeCurrentPhase();
  assert.equal(b3m2.phase, 'work');
  assert.deepEqual(
    engine.getCurrentStep().emomExercises.map((e) => e.name),
    ['Jump Squats', 'DB Snatch (R)', 'DB Snatch (L)', 'Spider Climbers']
  );

  for (let m = 3; m <= 10; m += 1) {
    engine.completeCurrentPhase();
  }
  const done = engine.completeCurrentPhase();
  assert.equal(done.phase, 'complete');
  assert.equal(done.completed, true);
  assert.equal(engine.getProgress().pct, 100);
});

test('TabataFlowEngine.getProgress updates live during active timer and immediately on skip/jump', () => {
  const workout = {
    id: 'w-progress',
    title: 'Progress Test',
    blocks: [
      {
        id: 'b1',
        type: 'emom',
        title: 'Block 1',
        durationMin: 2,
        restAfterBlockSec: 60,
        exercises: [{ id: 'e1', name: 'Push Ups', mode: 'reps', sets: 1, target: 10 }],
      },
      {
        id: 'b2',
        type: 'emom',
        title: 'Block 2',
        durationMin: 2,
        restAfterBlockSec: 0,
        exercises: [{ id: 'e2', name: 'Squats', mode: 'reps', sets: 1, target: 10 }],
      },
    ],
  };

  const engine = new TabataFlowEngine(workout, { autoFlow: true, preset: 'exercise', prepSec: 0 });
  engine.start(); // Step 0 of 4 (Block 1 Min 1)

  // Live halfway through Minute 1 -> 0.5 / 4 = 13%
  assert.equal(engine.getProgress(0).pct, 0);
  assert.equal(engine.getProgress(0.5).pct, 13);

  // Jumping straight to Block 2 Min 1 (stepIndex = 2) -> 2 / 4 = 50% immediately!
  engine.jumpToStep(2);
  assert.equal(engine.getProgress(0).pct, 50);
  assert.equal(engine.getProgress(0.5).pct, 63);

  // Skipping to last minute (stepIndex = 3) -> 75%
  engine.goToNextExercise();
  assert.equal(engine.getProgress(0).pct, 75);
});




