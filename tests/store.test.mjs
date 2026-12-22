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

test('WorkoutStore throws clear error on corrupt JSON in storage', () => {
  const storage = new MemoryStorage();
  storage.setItem(DATA_STORAGE_KEY, '{corrupt json!!!');
  const store = new WorkoutStore({ storage });

  assert.throws(() => store.load(), /beschädigt|JSON/i);
});
