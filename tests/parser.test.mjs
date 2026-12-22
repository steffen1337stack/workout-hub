import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseExerciseLine,
  parseWorkoutText,
  parseImportedFile,
  exportWorkoutToMarkdown,
  exportAllToMarkdown,
  exportBackupJson,
} from '../js/parser.js';

test('parseExerciseLine handles German & English rep formats, bullets, pauses and notes', () => {
  const cases = [
    {
      input: '3x12 Liegestütze',
      expect: { name: 'Liegestütze', mode: 'reps', sets: 3, target: 12, restSec: 60 },
    },
    {
      input: '- 3 x 12 Liegestütze (Pause 45s)',
      expect: { name: 'Liegestütze', mode: 'reps', sets: 3, target: 12, restSec: 45 },
    },
    {
      input: '• Liegestütze 3x12 60s Pause',
      expect: { name: 'Liegestütze', mode: 'reps', sets: 3, target: 12, restSec: 60 },
    },
    {
      input: '1. Liegestütze: 3 Sätze x 12 Wdh. P: 45s',
      expect: { name: 'Liegestütze', mode: 'reps', sets: 3, target: 12, restSec: 45 },
    },
    {
      input: '[ ] Bankdrücken 4x8 (Pause 90s) @ 60 kg',
      expect: { name: 'Bankdrücken', mode: 'reps', sets: 4, target: 8, restSec: 90, note: '60 kg' },
    },
    {
      input: '☐ Rudern 4x10 | 16 kg Kurzhantel (Pause 75s)',
      expect: { name: 'Rudern', mode: 'reps', sets: 4, target: 10, restSec: 75, note: '16 kg Kurzhantel' },
    },
  ];

  for (const tc of cases) {
    const ex = parseExerciseLine(tc.input);
    assert.ok(ex, `Expected exercise to parse: ${tc.input}`);
    assert.equal(ex.name, tc.expect.name, `name mismatch for ${tc.input}`);
    assert.equal(ex.mode, tc.expect.mode, `mode mismatch for ${tc.input}`);
    assert.equal(ex.sets, tc.expect.sets, `sets mismatch for ${tc.input}`);
    assert.equal(ex.target, tc.expect.target, `target mismatch for ${tc.input}`);
    assert.equal(ex.restSec, tc.expect.restSec, `restSec mismatch for ${tc.input}`);
    if (tc.expect.note !== undefined) {
      assert.equal(ex.note, tc.expect.note, `note mismatch for ${tc.input}`);
    }
  }
});

test('parseExerciseLine handles time-based exercises (s, Sek., MM:SS, sets x time)', () => {
  const p1 = parseExerciseLine('Plank 60s');
  assert.equal(p1.name, 'Plank');
  assert.equal(p1.mode, 'time');
  assert.equal(p1.sets, 1);
  assert.equal(p1.target, 60);

  const p2 = parseExerciseLine('3x45s Plank (Pause 30s)');
  assert.equal(p2.name, 'Plank');
  assert.equal(p2.mode, 'time');
  assert.equal(p2.sets, 3);
  assert.equal(p2.target, 45);
  assert.equal(p2.restSec, 30);

  const p3 = parseExerciseLine('Plank 1:30');
  assert.equal(p3.name, 'Plank');
  assert.equal(p3.mode, 'time');
  assert.equal(p3.sets, 1);
  assert.equal(p3.target, 90);

  const p4 = parseExerciseLine('* Unterarmstütz 45 Sek.');
  assert.equal(p4.name, 'Unterarmstütz');
  assert.equal(p4.mode, 'time');
  assert.equal(p4.sets, 1);
  assert.equal(p4.target, 45);
});

test('parseWorkoutText extracts title, category, notes, exercises and duration estimate', () => {
  const note = `HIIT Tabata Abend-Session
Notiz: 3 Min. Warm-up vorab
- Jumping Jacks 4x30s (Pause 15s)
- Burpees 4x30s Pause 15s
- Mountain Climbers 4x30s P: 15s`;

  const workout = parseWorkoutText(note);
  assert.ok(workout);
  assert.equal(workout.title, 'HIIT Tabata Abend-Session');
  assert.equal(workout.category, 'hiit');
  assert.equal(workout.difficulty, 'intensiv');
  assert.equal(workout.source, 'keep');
  assert.equal(workout.notes, '3 Min. Warm-up vorab');
  assert.equal(workout.exercises.length, 3);
  assert.ok(workout.durationMin >= 5 && workout.durationMin <= 20);
});

test('parseWorkoutText handles notes without title (exercises starting on line 1)', () => {
  const raw = `3x12 Liegestütze
4x15 Kniebeugen
3x45s Plank`;
  const workout = parseWorkoutText(raw, { fallbackTitle: 'Schnell-Notiz' });
  assert.ok(workout);
  assert.equal(workout.title, 'Schnell-Notiz');
  assert.equal(workout.exercises.length, 3);
});

test('parseImportedFile splits multiple workouts from Markdown (.md)', () => {
  const md = `# Oberkörper Kraft
- Bankdrücken 4x10 (Pause 90s)
- Rudern 4x10 (Pause 75s)

---

# Core Mobility Flow
- Cat-Cow 2x45s (Pause 15s)
- Plank 3x60s (Pause 30s)`;

  const res = parseImportedFile('meine-plaene.md', md);
  assert.equal(res.workouts.length, 2);
  assert.equal(res.workouts[0].title, 'Oberkörper Kraft');
  assert.equal(res.workouts[0].category, 'kraft');
  assert.equal(res.workouts[1].title, 'Core Mobility Flow');
  assert.equal(res.workouts[1].category, 'mobility');
});

test('parseImportedFile imports Google Keep Takeout JSON (listContent & textContent)', () => {
  const keepListNote = JSON.stringify({
    title: 'Morgen Core Routine',
    isTrashed: false,
    labels: [{ name: 'Core' }],
    listContent: [
      { text: 'Dead Bug 3x12 (Pause 30s)', isChecked: false },
      { text: 'Plank 3x60s (Pause 30s)', isChecked: true },
    ],
  });

  const res1 = parseImportedFile('Morgen Core Routine.json', keepListNote);
  assert.equal(res1.workouts.length, 1);
  assert.equal(res1.workouts[0].title, 'Morgen Core Routine');
  assert.equal(res1.workouts[0].source, 'keep');
  assert.equal(res1.workouts[0].category, 'core');
  assert.equal(res1.workouts[0].exercises.length, 2);

  const keepTextNotes = JSON.stringify([
    {
      title: 'Push Tag',
      isTrashed: false,
      textContent: 'Liegestütze 4x15\nSchulterdrücken 3x12 (10 kg)',
    },
    {
      title: 'Gelöschte Notiz',
      isTrashed: true,
      textContent: 'Burpees 3x20',
    },
  ]);

  const res2 = parseImportedFile('keep-export.json', keepTextNotes);
  assert.equal(res2.workouts.length, 1);
  assert.equal(res2.workouts[0].title, 'Push Tag');
});

test('parseImportedFile imports semicolon-separated German CSV & groups by workout', () => {
  const csv = [
    'Workout;Kategorie;Übung;Sätze;Wiederholungen;Zeit;Pause;Notiz',
    'Beine A;Kraft;Kniebeugen;4;10;;90s;Langhantel',
    'Beine A;Kraft;Ausfallschritte;3;12;;60s;Kurzhanteln',
    'Core B;Core;Plank;3;;45s;30s;Ruhig atmen',
  ].join('\n');

  const res = parseImportedFile('plaene.csv', csv);
  assert.equal(res.workouts.length, 2);
  assert.equal(res.workouts[0].title, 'Beine A');
  assert.equal(res.workouts[0].category, 'kraft');
  assert.equal(res.workouts[0].exercises.length, 2);
  assert.equal(res.workouts[0].exercises[0].restSec, 90);
  assert.equal(res.workouts[1].title, 'Core B');
  assert.equal(res.workouts[1].exercises[0].mode, 'time');
  assert.equal(res.workouts[1].exercises[0].target, 45);
});

test('Markdown & JSON exporters produce valid output and round-trip cleanly', () => {
  const original = parseWorkoutText(`# Ganzkörper Zirkel
Kategorie: Ganzkörper
Notiz: Ohne Geräte
- Kniebeugen 3x15 (Pause 45s) | Tief runter
- Plank 3x45s (Pause 30s)`);

  const md = exportWorkoutToMarkdown(original);
  const reimported = parseImportedFile('export.md', md);
  assert.equal(reimported.workouts.length, 1);
  assert.equal(reimported.workouts[0].title, original.title);
  assert.equal(reimported.workouts[0].category, original.category);
  assert.equal(reimported.workouts[0].exercises.length, 2);
  assert.equal(reimported.workouts[0].exercises[0].name, 'Kniebeugen');
  assert.equal(reimported.workouts[0].exercises[0].note, 'Tief runter');
  assert.equal(reimported.workouts[0].exercises[1].mode, 'time');
  assert.equal(reimported.workouts[0].exercises[1].target, 45);

  const allMd = exportAllToMarkdown([original, original]);
  const reimportedAll = parseImportedFile('all.md', allMd);
  assert.equal(reimportedAll.workouts.length, 2);

  const json = exportBackupJson({ app: 'WorkoutHub', workouts: [original], history: [] });
  const parsedJson = parseImportedFile('backup.json', json);
  assert.equal(parsedJson.workouts.length, 1);
});
