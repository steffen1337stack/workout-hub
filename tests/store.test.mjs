import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WorkoutStore,
  MemoryStorage,
  DATA_STORAGE_KEY,
} from '../js/store.js';

test('WorkoutStore seeds starter workouts on first launch and respects deletion afterwards', () => {
  const storage = new MemoryStorage();
  const store = new WorkoutStore({ storage });
  store.load();

  const initial = store.getWorkouts();
  assert.ok(initial.length >= 4, 'Expected at least 4 starter workouts');

  for (const w of initial) {
    store.deleteWorkout(w.id);
  }
  assert.equal(store.getWorkouts().length, 0);

  // Reloading should NOT re-seed deleted starter workouts
  const store2 = new WorkoutStore({ storage });
  store2.load();
  assert.equal(store2.getWorkouts().length, 0);
});

test('WorkoutStore supports full workout CRUD, favorite toggle and duplication', () => {
  const storage = new MemoryStorage();
  const store = new WorkoutStore({ storage, seedDefaults: false });
  store.load();

  const created = store.saveWorkout({
    title: 'Test Kraftplan',
    category: 'kraft',
    difficulty: 'mittel',
    source: 'manual',
    exercises: [
      { name: 'Liegestütze', mode: 'reps', sets: 3, target: 15, restSec: 60 },
    ],
  });

  assert.ok(created.id);
  assert.equal(store.getWorkouts().length, 1);
  assert.equal(store.hasDuplicateTitle('test kraftplan'), true);

  const toggled = store.toggleFavorite(created.id);
  assert.equal(toggled.favorite, true);

  const updated = store.saveWorkout({
    id: created.id,
    title: 'Test Kraftplan V2',
    exercises: created.exercises,
  });
  assert.equal(updated.title, 'Test Kraftplan V2');
  assert.equal(updated.favorite, true);

  const copy = store.duplicateWorkout(created.id);
  assert.notEqual(copy.id, created.id);
  assert.equal(copy.title, 'Test Kraftplan V2 (Kopie)');
  assert.equal(copy.favorite, false);
  assert.equal(store.getWorkouts().length, 2);

  assert.equal(store.deleteWorkout(copy.id), true);
  assert.equal(store.getWorkouts().length, 1);
});

test('WorkoutStore tracks history, updates lastCompletedAt and computes KPIs & 7-day chart', () => {
  const storage = new MemoryStorage();
  const store = new WorkoutStore({ storage, seedDefaults: false });
  store.load();

  const workout = store.saveWorkout({
    title: 'HIIT Sprint',
    category: 'hiit',
    exercises: [{ name: 'Burpees', mode: 'time', sets: 4, target: 30, restSec: 15 }],
  });

  // Anchor reference date: Wednesday 2026-12-23 18:00 local
  const now = new Date(2026, 11, 23, 18, 0, 0);
  const daysAgoAt = (days, hour = 10) =>
    new Date(2026, 11, 23 - days, hour, 0, 0).toISOString();

  // Today (Wed): 30 Min
  const h1 = store.addHistoryEntry({
    workoutId: workout.id,
    workoutTitle: workout.title,
    category: workout.category,
    completedAt: daysAgoAt(0, 17),
    durationSec: 1800,
    setsCompleted: 4,
    setsTotal: 4,
    effort: 'good',
  });

  // Yesterday (Tue): 20 Min
  store.addHistoryEntry({
    workoutId: workout.id,
    workoutTitle: workout.title,
    category: workout.category,
    completedAt: daysAgoAt(1, 12),
    durationSec: 1200,
    setsCompleted: 4,
    setsTotal: 4,
    effort: 'hard',
  });

  // 2 days ago (Mon): 15 Min
  store.addHistoryEntry({
    workoutId: workout.id,
    workoutTitle: workout.title,
    category: workout.category,
    completedAt: daysAgoAt(2, 9),
    durationSec: 900,
    setsCompleted: 3,
    setsTotal: 4,
    effort: 'easy',
  });

  // 4 days ago (Sat - last week, still in last 7 days, breaks streak before Mon)
  store.addHistoryEntry({
    workoutId: workout.id,
    workoutTitle: workout.title,
    category: workout.category,
    completedAt: daysAgoAt(4, 14),
    durationSec: 1500,
    setsCompleted: 4,
    setsTotal: 4,
    effort: 'good',
  });

  const refreshedWorkout = store.getWorkoutById(workout.id);
  assert.equal(refreshedWorkout.lastCompletedAt, h1.completedAt);

  const stats = store.getStats(now);
  assert.equal(stats.totalWorkouts, 4);
  assert.equal(stats.weekWorkouts, 3); // Mon, Tue, Wed in current Mon-Sun week
  assert.equal(stats.last7DaysWorkouts, 4);
  assert.equal(stats.totalMinutes, 90); // 30 + 20 + 15 + 25
  assert.equal(stats.streakDays, 3); // Mon, Tue, Wed consecutive
  assert.equal(stats.daily7Days.length, 7);

  const todayBucket = stats.daily7Days[6];
  assert.equal(todayBucket.isToday, true);
  assert.equal(todayBucket.minutes, 30);
  assert.equal(todayBucket.pct, 100);

  assert.equal(store.deleteHistoryEntry(h1.id), true);
  assert.equal(store.getHistory().length, 3);
});

test('WorkoutStore persists preferences and restores JSON backups (merge & replace)', () => {
  const storage = new MemoryStorage();
  const store = new WorkoutStore({ storage, seedDefaults: false });
  store.load();

  store.setTheme('dark');
  store.setAudioEnabled(false);

  const reloaded = new WorkoutStore({ storage, seedDefaults: false });
  reloaded.load();
  assert.equal(reloaded.getTheme(), 'dark');
  assert.equal(reloaded.getAudioEnabled(), false);

  const w1 = reloaded.saveWorkout({
    id: 'w-a',
    title: 'Workout A',
    exercises: [{ name: 'Squats', mode: 'reps', sets: 3, target: 12, restSec: 60 }],
  });

  const backup = reloaded.exportBackup();
  assert.equal(backup.app, 'WorkoutHub');
  assert.equal(backup.workouts.length, 1);

  // Merge another workout + history entry
  const mergeRes = reloaded.restoreBackup(
    {
      workouts: [
        { ...w1, title: 'Workout A Updated' },
        { id: 'w-b', title: 'Workout B', exercises: [{ name: 'Plank', mode: 'time', sets: 2, target: 60, restSec: 30 }] },
      ],
      history: [
        { id: 'h-1', workoutId: 'w-b', workoutTitle: 'Workout B', durationSec: 600, setsCompleted: 2, setsTotal: 2 },
      ],
    },
    { merge: true }
  );

  assert.equal(mergeRes.workoutsUpdated, 1);
  assert.equal(mergeRes.workoutsAdded, 1);
  assert.equal(mergeRes.historyAdded, 1);
  assert.equal(reloaded.getWorkouts().length, 2);
  assert.equal(reloaded.getWorkoutById('w-a').title, 'Workout A Updated');

  // Replace mode
  reloaded.restoreBackup(backup, { merge: false });
  assert.equal(reloaded.getWorkouts().length, 1);
  assert.equal(reloaded.getHistory().length, 0);
});

test('WorkoutStore migrates v1 demo seeds to v2 Google Drive workouts while preserving custom workouts & history', () => {
  const storage = new MemoryStorage();
  storage.setItem(
    DATA_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      seeded: true,
      workouts: [
        { id: 'seed-ganzkoerper-express', title: 'Ganzkörper Express', exercises: [{ name: 'Squats', mode: 'reps', sets: 3, target: 15, restSec: 45 }] },
        { id: 'w-custom-1', title: 'Mein Eigenes Workout', exercises: [{ name: 'Klimmzüge', mode: 'reps', sets: 4, target: 8, restSec: 90 }] },
      ],
      history: [
        { id: 'h-keep-1', workoutId: 'w-custom-1', workoutTitle: 'Mein Eigenes Workout', durationSec: 1200, setsCompleted: 4, setsTotal: 4 },
      ],
    })
  );

  const store = new WorkoutStore({ storage });
  store.load();

  const workouts = store.getWorkouts();
  assert.ok(workouts.length > 100, 'Expected imported Google Drive workouts');
  assert.equal(workouts.some((w) => w.id === 'w-custom-1'), true);
  assert.equal(workouts.some((w) => w.id === 'seed-ganzkoerper-express'), false);
  assert.equal(store.getHistory().length, 1);
});

test('WorkoutStore saves structured multi-block workouts, duplicates blocks and migrates v4 -> v5 non-destructively', () => {
  // 1) Save & duplicate a structured AMRAP + HIIT workout
  const mem = new MemoryStorage();
  const storeA = new WorkoutStore({ storage: mem, seedDefaults: false });
  storeA.load();

  const saved = storeA.saveWorkout({
    title: 'Mein Kombi Plan',
    category: 'hiit',
    blocks: [
      {
        type: 'amrap',
        title: 'Warmup',
        durationMin: 8,
        restAfterBlockSec: 60,
        exercises: [{ name: 'Burpees', mode: 'reps', sets: 1, target: 5 }],
      },
      {
        type: 'hiit',
        title: 'Main 60s',
        workSec: 60,
        restSec: 30,
        rounds: 1,
        restAfterBlockSec: 0,
        exercises: [
          { name: 'Pull-Ups', mode: 'time', sets: 1, target: 60, restSec: 30 },
          { name: 'Dips', mode: 'time', sets: 1, target: 60, restSec: 30 },
        ],
      },
    ],
  });

  assert.equal(saved.blocks.length, 2);
  assert.equal(saved.exercises.length, 3); // synced flat exercises
  assert.equal(saved.durationMin, 12); // 8m + 1m rest + 2.5m HIIT = 11.5 -> 12 Min

  const copy = storeA.duplicateWorkout(saved.id);
  assert.equal(copy.blocks.length, 2);
  assert.notEqual(copy.blocks[0].id, saved.blocks[0].id);

  // 2) v4 -> v5 migration upgrades drive-002, drive-005, drive-012, drive-016 without losing favorites/custom blocks/history
  const migStorage = new MemoryStorage();
  migStorage.setItem(
    DATA_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 4,
      seeded: true,
      workouts: [
        { id: 'drive-005', title: 'KI-Workout', favorite: true, lastCompletedAt: '2026-12-20T10:00:00.000Z', exercises: [{ name: 'Old Flat', mode: 'reps', sets: 1, target: 10 }] },
        { id: 'drive-002', title: 'Cindy adaption', favorite: false, exercises: [{ name: 'Old Cindy', mode: 'reps', sets: 1, target: 5 }] },
        { id: 'drive-016', title: 'KI Workout 2', favorite: true, blocks: [{ id: 'custom-user-blk', type: 'amrap', title: 'Custom User Block', durationMin: 12, exercises: [{ name: 'Custom Ex', mode: 'reps', sets: 1, target: 10 }] }], exercises: [{ name: 'Custom Ex', mode: 'reps', sets: 1, target: 10 }] },
        { id: 'w-user-other', title: 'Eigenes Workout', favorite: true, exercises: [{ name: 'Squats', mode: 'reps', sets: 3, target: 15 }] },
      ],
      history: [
        { id: 'h-v4-1', workoutId: 'drive-005', workoutTitle: 'KI-Workout', durationSec: 2400, setsCompleted: 10, setsTotal: 10 },
      ],
    })
  );

  const migratedStore = new WorkoutStore({ storage: migStorage });
  migratedStore.load();

  const ki = migratedStore.getWorkoutById('drive-005');
  assert.equal(ki.blocks.length, 4);
  assert.equal(ki.blocks[0].type, 'amrap');
  assert.equal(ki.blocks[0].durationMin, 10);
  assert.equal(ki.blocks[1].workSec, 90);
  assert.equal(ki.favorite, true);
  assert.equal(ki.lastCompletedAt, '2026-12-20T10:00:00.000Z');

  const cindy = migratedStore.getWorkoutById('drive-002');
  assert.equal(cindy.blocks.length, 3);
  assert.equal(cindy.blocks.every((b) => b.type === 'amrap' && b.durationMin === 9), true);

  // User already had custom blocks on drive-016 -> must NOT be overwritten!
  const ki2 = migratedStore.getWorkoutById('drive-016');
  assert.equal(ki2.blocks.length, 1);
  assert.equal(ki2.blocks[0].title, 'Custom User Block');

  // Unrelated workout & history untouched
  assert.ok(migratedStore.getWorkoutById('w-user-other'));
  assert.equal(migratedStore.getHistory().length, 1);
});

test('WorkoutStore saves and reloads EMOM blocks with default 2 Min. duration & 60s restAfterBlockSec', () => {
  const storage = new MemoryStorage();
  const store1 = new WorkoutStore({ storage, seedDefaults: false });
  store1.load();

  const saved = store1.saveWorkout({
    title: 'EMOM Doppelpack',
    category: 'hiit',
    blocks: [
      {
        type: 'emom',
        title: 'EMOM 1',
        // Omit durationMin & restAfterBlockSec to verify EMOM defaults (2 Min., 60s)
        exercises: [{ name: 'Burpees', mode: 'reps', sets: 1, target: 8 }],
      },
      {
        type: 'emom',
        title: 'EMOM 2',
        durationMin: 3,
        restAfterBlockSec: 0,
        exercises: [{ name: 'Push-Ups', mode: 'reps', sets: 1, target: 12 }],
      },
    ],
  });

  assert.equal(saved.blocks.length, 2);
  assert.equal(saved.blocks[0].type, 'emom');
  assert.equal(saved.blocks[0].durationMin, 2);
  assert.equal(saved.blocks[0].restAfterBlockSec, 60);
  assert.equal(saved.blocks[1].durationMin, 3);
  // Duration estimate: 2m + 1m block rest + 3m = 6 Min.
  assert.equal(saved.durationMin, 6);

  const store2 = new WorkoutStore({ storage, seedDefaults: false });
  store2.load();
  const reloaded = store2.getWorkoutById(saved.id);
  assert.equal(reloaded.blocks.length, 2);
  assert.equal(reloaded.blocks[0].type, 'emom');
  assert.equal(reloaded.blocks[0].durationMin, 2);
  assert.equal(reloaded.blocks[1].durationMin, 3);
  assert.equal(reloaded.userEdited, true);
});

test('WorkoutStore saves & duplicates alternating A/B emomSlots and runs append-only v5 -> v6 migration without overwriting user workouts', () => {
  // 1) Save & duplicate alternating A/B EMOM block
  const mem = new MemoryStorage();
  const storeA = new WorkoutStore({ storage: mem, seedDefaults: false });
  storeA.load();

  const saved = storeA.saveWorkout({
    title: 'Mein A/B EMOM',
    category: 'hiit',
    blocks: [
      {
        type: 'emom',
        title: 'Wechsel-Block',
        durationMin: 6,
        restAfterBlockSec: 0,
        emomSlots: [
          { label: 'Minute A · Ungerade', exercises: [{ name: 'Push Ups', mode: 'reps', sets: 1, target: 10 }] },
          { label: 'Minute B · Gerade', exercises: [{ name: 'Squats', mode: 'reps', sets: 1, target: 15 }] },
        ],
      },
    ],
  });

  assert.equal(saved.userEdited, true);
  assert.equal(saved.blocks[0].emomSlots.length, 2);
  assert.equal(saved.blocks[0].exercises.length, 2);
  assert.equal(saved.exercises.length, 2);

  const copy = storeA.duplicateWorkout(saved.id);
  assert.equal(copy.blocks[0].emomSlots.length, 2);
  assert.notEqual(copy.blocks[0].emomSlots[0].id, saved.blocks[0].emomSlots[0].id);
  assert.notEqual(copy.blocks[0].emomSlots[0].exercises[0].id, saved.blocks[0].emomSlots[0].exercises[0].id);

  // 2) Append-only v5 -> v6 migration adds custom-emom-oddeven while leaving all existing workouts intact
  const v5Storage = new MemoryStorage();
  v5Storage.setItem(
    DATA_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 5,
      seeded: true,
      workouts: [
        {
          id: 'drive-005',
          title: 'Mein editiertes KI-Workout',
          userEdited: true,
          favorite: true,
          exercises: [{ name: 'Eigene Übung', mode: 'reps', sets: 3, target: 10 }],
        },
      ],
      history: [{ id: 'h-v5-1', workoutId: 'drive-005', workoutTitle: 'Mein editiertes KI-Workout', durationSec: 1200 }],
    })
  );

  const migrated = new WorkoutStore({ storage: v5Storage });
  migrated.load();

  const addedOddEven = migrated.getWorkoutById('custom-emom-oddeven');
  assert.ok(addedOddEven, 'Expected custom-emom-oddeven to be appended in v5 -> v6 migration');
  assert.equal(addedOddEven.blocks.length, 3);
  assert.equal(addedOddEven.blocks[0].emomSlots.length, 2);

  // Existing user-edited workout & history remain 100% untouched
  const userW = migrated.getWorkoutById('drive-005');
  assert.equal(userW.title, 'Mein editiertes KI-Workout');
  assert.equal(userW.exercises.length, 1);
  assert.equal(migrated.getHistory().length, 1);
});

test('WorkoutStore throws clear error on corrupt JSON in storage', () => {
  const storage = new MemoryStorage();
  storage.setItem(DATA_STORAGE_KEY, '{corrupt json!!!');
  const store = new WorkoutStore({ storage });

  assert.throws(() => store.load(), /beschädigt|JSON/i);
});
