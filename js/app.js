/* ==========================================================================
   WorkoutHub — Main Application Controller (ES Module, Zero Dependencies)
   ========================================================================== */

import {
  CATEGORY_LABELS,
  DIFFICULTY_LABELS,
  EFFORT_META,
  SOURCE_LABELS,
  createBlock,
  createExercise,
  estimateWorkoutDuration,
  formatExercisePrescription,
  formatExerciseTargetUnit,
  getWorkoutBlocks,
  hasStructuredBlocks,
} from './models.js';
import { WorkoutStore } from './store.js';
import {
  exportAllToMarkdown,
  exportBackupJson,
  exportWorkoutToMarkdown,
  parseImportedFile,
  parseWorkoutText,
} from './parser.js';
import { AudioFeedback } from './audio.js';
import { CountdownTimer, ElapsedTimer, WakeLockManager } from './timer.js';
import {
  DEFAULT_PLAYER_TIMING,
  TabataFlowEngine,
  formatTimingSummary,
  resolveStepDurations,
} from './player-flow.js';
import {
  downloadTextFile,
  escapeHtml,
  formatDateTimeDe,
  formatRelativeDate,
  formatTimer,
  formatTotalMinutes,
  slugifyFilename,
} from './utils.js';

const SAMPLE_KEEP_NOTE = `Ganzkörper Feierabend-Express
Kategorie: Ganzkörper
Notiz: 2 Min. lockeres Aufwärmen, kein Equipment nötig

- Kniebeugen 4x15 (Pause 60s)
- Liegestütze 3x12 (Pause 45s) | langsam absenken
- Ausfallschritte im Wechsel 3x16 (Pause 45s) - 8 pro Bein
- Plank 3x45s (Pause 30s)
- Mountain Climbers 3x30s Pause 30s`;

// ============================================================================
// App State & Core Services
// ============================================================================

const store = new WorkoutStore();
const audio = new AudioFeedback(true);
const wakeLock = new WakeLockManager();

const appState = {
  activeView: 'workouts',
  previousView: 'workouts',
  searchQuery: '',
  categoryFilter: 'all',
  sortBy: 'recent',
  activeDetailWorkoutId: null,
  editorBlocks: [],
  editorDurationTouched: false,
  editorReturnView: 'workouts',
  importActiveTab: 'text',
  importParsedTextWorkout: null,
  importQueuedFiles: [], // { workout, sourceFilename, status: 'ready'|'duplicate'|'error', errorMsg? }
  deferredInstallPrompt: null,
  confirmResolve: null,
  lastFocusedBeforeModal: null,
};

const playerState = {
  active: false,
  workout: null,
  engine: null,
  timingPanelOpen: false,
  selectedEffort: 'good',
  summaryOpen: false,
};

let totalTimer = null;
let phaseTimer = null;
let textParseDebounceId = null;

// ============================================================================
// DOM Helpers
// ============================================================================

const $ = (id) => document.getElementById(id);

function setContainerState(containerEl, state) {
  if (!containerEl) return;
  containerEl.dataset.state = state;
}

function showToast(message, variant = 'info', durationMs = 3200) {
  const container = $('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  if (variant === 'success') toast.classList.add('toast--success');
  if (variant === 'error') toast.classList.add('toast--error');
  toast.textContent = message;
  container.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, durationMs);
}

// ============================================================================
// Confirmation Modal (Accessible, Escape & Backdrop Support)
// ============================================================================

function openConfirmModal({
  title = 'Bestätigen',
  desc = 'Möchtest du diese Aktion wirklich ausführen?',
  okText = 'Bestätigen',
  cancelText = 'Abbrechen',
  okVariant = 'danger',
} = {}) {
  const modal = $('confirm-modal');
  const titleEl = $('confirm-modal-title');
  const descEl = $('confirm-modal-desc');
  const okBtn = $('btn-confirm-ok');
  const cancelBtn = $('btn-confirm-cancel');

  if (!modal) return Promise.resolve(false);

  appState.lastFocusedBeforeModal = document.activeElement;
  titleEl.textContent = title;
  descEl.textContent = desc;
  okBtn.textContent = okText;
  cancelBtn.textContent = cancelText;
  okBtn.className = `btn btn--${okVariant}`;

  modal.hidden = false;
  cancelBtn.focus();

  return new Promise((resolve) => {
    appState.confirmResolve = resolve;
  });
}

function closeConfirmModal(confirmed) {
  const modal = $('confirm-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;

  const resolve = appState.confirmResolve;
  appState.confirmResolve = null;

  if (appState.lastFocusedBeforeModal && typeof appState.lastFocusedBeforeModal.focus === 'function') {
    appState.lastFocusedBeforeModal.focus();
  }
  appState.lastFocusedBeforeModal = null;

  if (resolve) resolve(Boolean(confirmed));
}

// ============================================================================
// Theme, Offline Status & PWA Setup
// ============================================================================

function applyTheme(theme, persist = false) {
  const valid = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = valid;

  const toggleBtn = $('btn-theme-toggle');
  if (toggleBtn) {
    const isDark = valid === 'dark';
    toggleBtn.setAttribute('aria-pressed', String(isDark));
    toggleBtn.setAttribute(
      'aria-label',
      isDark ? 'Helles Design aktivieren' : 'Dunkles Design umschalten'
    );
  }

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', valid === 'dark' ? '#0b1120' : '#2563eb');
  }

  if (persist) {
    store.setTheme(valid);
  }
}

function initTheme() {
  const saved = store.getTheme();
  if (saved) {
    applyTheme(saved, false);
    return;
  }
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(prefersDark ? 'dark' : 'light', false);
}

function updateOnlineBadge() {
  const badge = $('offline-badge');
  if (!badge) return;
  badge.hidden = navigator.onLine !== false;
}

function initPwa() {
  if ('serviceWorker' in navigator) {
    let reloadingForSw = false;
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloadingForSw) return;
      if (appState.activeView === 'player') return;
      reloadingForSw = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          reg.update().catch(() => {});
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && navigator.onLine !== false) {
              reg.update().catch(() => {});
            }
          });
        })
        .catch(() => {
          // Ignore registration issues in unsupported contexts
        });
    });
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    appState.deferredInstallPrompt = event;
    const banner = $('install-banner');
    if (banner && appState.activeView !== 'player') {
      banner.hidden = false;
    }
  });

  window.addEventListener('appinstalled', () => {
    appState.deferredInstallPrompt = null;
    const banner = $('install-banner');
    if (banner) banner.hidden = true;
    showToast('WorkoutHub wurde installiert!', 'success');
  });

  $('btn-install-pwa')?.addEventListener('click', async () => {
    const promptEvent = appState.deferredInstallPrompt;
    if (!promptEvent) return;
    promptEvent.prompt();
    try {
      await promptEvent.userChoice;
    } catch {
      // Ignore
    }
    appState.deferredInstallPrompt = null;
    const banner = $('install-banner');
    if (banner) banner.hidden = true;
  });

  $('btn-install-dismiss')?.addEventListener('click', () => {
    const banner = $('install-banner');
    if (banner) banner.hidden = true;
  });
}

// ============================================================================
// View Navigation
// ============================================================================

function navigateTo(viewName, { focusMain = true } = {}) {
  const shell = $('app-shell');
  if (!shell) return;

  appState.previousView = appState.activeView;
  appState.activeView = viewName;
  shell.dataset.activeView = viewName;

  document.querySelectorAll('.view[data-view]').forEach((section) => {
    section.hidden = section.dataset.view !== viewName;
  });

  // Update bottom navigation active state (detail keeps workouts active)
  const navTarget = viewName === 'detail' ? 'workouts' : viewName;
  document.querySelectorAll('#bottom-nav [data-nav]').forEach((btn) => {
    const active = btn.dataset.nav === navTarget;
    btn.classList.toggle('is-active', active);
    if (active) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  window.scrollTo({ top: 0, behavior: 'instant' });
  if (focusMain) {
    $('app-main')?.focus({ preventScroll: true });
  }

  // Trigger view-specific refresh
  if (viewName === 'workouts') {
    renderLibraryView();
  } else if (viewName === 'history') {
    renderHistoryView();
  } else if (viewName === 'import') {
    updateBackupStatsText();
  }
}

// ============================================================================
// VIEW 1: Bibliothek (Workouts)
// ============================================================================

function getFilteredAndSortedWorkouts() {
  const all = store.getWorkouts();
  const query = appState.searchQuery.trim().toLowerCase();
  const cat = appState.categoryFilter;

  const filtered = all.filter((w) => {
    if (cat === 'favorites' && !w.favorite) return false;
    if (cat !== 'all' && cat !== 'favorites' && w.category !== cat) return false;

    if (query) {
      const inTitle = w.title.toLowerCase().includes(query);
      const inNotes = (w.notes || '').toLowerCase().includes(query);
      const inCat = (CATEGORY_LABELS[w.category] || '').toLowerCase().includes(query);
      const inExercises = (w.exercises || []).some(
        (ex) =>
          ex.name.toLowerCase().includes(query) ||
          (ex.note || '').toLowerCase().includes(query)
      );
      if (!inTitle && !inNotes && !inCat && !inExercises) return false;
    }

    return true;
  });

  const sorted = [...filtered];
  const byTimeDesc = (aVal, bVal) => {
    const aMs = aVal ? new Date(aVal).getTime() : 0;
    const bMs = bVal ? new Date(bVal).getTime() : 0;
    return bMs - aMs;
  };

  switch (appState.sortBy) {
    case 'updated':
      sorted.sort((a, b) => byTimeDesc(a.updatedAt, b.updatedAt));
      break;
    case 'title':
      sorted.sort((a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }));
      break;
    case 'duration-asc':
      sorted.sort((a, b) => a.durationMin - b.durationMin);
      break;
    case 'duration-desc':
      sorted.sort((a, b) => b.durationMin - a.durationMin);
      break;
    case 'recent':
    default:
      sorted.sort((a, b) => {
        const diff = byTimeDesc(a.lastCompletedAt, b.lastCompletedAt);
        if (diff !== 0) return diff;
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        return byTimeDesc(a.updatedAt, b.updatedAt);
      });
      break;
  }

  return { totalCount: all.length, items: sorted };
}

function renderWorkoutCardHtml(workout) {
  const catLabel = CATEGORY_LABELS[workout.category] || 'Sonstiges';
  const diffLabel = DIFFICULTY_LABELS[workout.difficulty] || 'Mittel';
  const sourceLabel = SOURCE_LABELS[workout.source] || 'Manuell';
  const exCount = workout.exercises.length;
  const exLabel = exCount === 1 ? '1 Übung' : `${exCount} Übungen`;
  const lastDoneText = workout.lastCompletedAt
    ? `Zuletzt: ${formatRelativeDate(workout.lastCompletedAt)}`
    : 'Noch nie absolviert';
  const favClass = workout.favorite ? ' is-favorite' : '';
  const favPressed = workout.favorite ? 'true' : 'false';

  return `
    <article class="workout-card" role="listitem" data-workout-id="${escapeHtml(workout.id)}" tabindex="0">
      <div class="workout-card__top">
        <div class="workout-card__badges">
          <span class="badge" data-category="${escapeHtml(workout.category)}">${escapeHtml(catLabel)}</span>
          <span class="badge" data-difficulty="${escapeHtml(workout.difficulty)}">${escapeHtml(diffLabel)}</span>
        </div>
        <button
          type="button"
          class="icon-btn icon-btn--sm icon-btn--favorite workout-card__fav${favClass}"
          data-action="toggle-favorite"
          data-workout-id="${escapeHtml(workout.id)}"
          aria-label="Favorit umschalten"
          aria-pressed="${favPressed}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
          </svg>
        </button>
      </div>

      <h2 class="workout-card__title">${escapeHtml(workout.title)}</h2>

      <div class="workout-card__meta tabular-nums">
        <span class="workout-card__meta-item">${escapeHtml(workout.durationMin)} Min.</span>
        <span class="workout-card__meta-item">${escapeHtml(exLabel)}</span>
        <span class="workout-card__meta-item">${escapeHtml(sourceLabel)}</span>
      </div>

      <div class="workout-card__footer">
        <span class="workout-card__last truncate">${escapeHtml(lastDoneText)}</span>
        <button
          type="button"
          class="btn btn--primary workout-card__start"
          data-action="start-workout"
          data-workout-id="${escapeHtml(workout.id)}">
          Starten
        </button>
      </div>
    </article>
  `;
}

function renderLibraryView() {
  const stateContainer = $('workouts-state-container');
  const listEl = $('workouts-list');
  const countLabel = $('workouts-count-label');

  try {
    const stats = store.getStats();
    $('summary-total-workouts').textContent = String(stats.libraryCount);
    $('summary-week-workouts').textContent = String(stats.weekWorkouts);

    const { totalCount, items } = getFilteredAndSortedWorkouts();
    const hasFilters = appState.searchQuery.trim().length > 0 || appState.categoryFilter !== 'all';

    if (items.length === 0) {
      countLabel.textContent = hasFilters ? `0 von ${totalCount} Workouts` : '0 Workouts';

      const emptyTitle = $('workouts-empty-title');
      const emptyDesc = $('workouts-empty-desc');
      const btnNew = $('btn-empty-new');
      const btnImport = $('btn-empty-import');
      const btnReset = $('btn-empty-reset-filters');

      if (hasFilters && totalCount > 0) {
        emptyTitle.textContent = 'Keine passenden Workouts gefunden';
        emptyDesc.textContent =
          'Für deine aktuelle Suche oder den gewählten Filter gibt es keine Treffer.';
        btnNew.hidden = true;
        btnImport.hidden = true;
        btnReset.hidden = false;
      } else {
        emptyTitle.textContent = 'Noch keine Workouts vorhanden';
        emptyDesc.textContent =
          'Lege dein erstes Workout an oder übernimm bestehende Trainingspläne direkt aus Google Notizen oder Google Drive.';
        btnNew.hidden = false;
        btnImport.hidden = false;
        btnReset.hidden = true;
      }

      listEl.innerHTML = '';
      setContainerState(stateContainer, 'empty');
      return;
    }

    countLabel.textContent = hasFilters
      ? `${items.length} von ${totalCount} Workouts`
      : items.length === 1
        ? '1 Workout'
        : `${items.length} Workouts`;

    listEl.innerHTML = items.map(renderWorkoutCardHtml).join('');
    setContainerState(stateContainer, 'ready');
  } catch (err) {
    $('workouts-error-message').textContent =
      err?.message || 'Beim Zugriff auf den lokalen Speicher ist ein Fehler aufgetreten.';
    setContainerState(stateContainer, 'error');
  }
}

function resetLibraryFilters() {
  appState.searchQuery = '';
  appState.categoryFilter = 'all';

  const searchInput = $('search-workouts');
  if (searchInput) searchInput.value = '';
  const clearBtn = $('btn-clear-search');
  if (clearBtn) clearBtn.hidden = true;

  document.querySelectorAll('#category-chips .chip').forEach((chip) => {
    const active = chip.dataset.category === 'all';
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  });

  renderLibraryView();
}

// ============================================================================
// VIEW 2: Workout-Detail
// ============================================================================

function openWorkoutDetail(workoutId) {
  const workout = store.getWorkoutById(workoutId);
  if (!workout) {
    showToast('Workout nicht gefunden.', 'error');
    navigateTo('workouts');
    return;
  }

  appState.activeDetailWorkoutId = workout.id;

  const favBtn = $('btn-detail-favorite');
  favBtn.classList.toggle('is-favorite', workout.favorite);
  favBtn.setAttribute('aria-pressed', String(workout.favorite));
  favBtn.setAttribute(
    'aria-label',
    workout.favorite ? 'Aus Favoriten entfernen' : 'Als Favorit markieren'
  );

  const catEl = $('detail-category');
  catEl.dataset.category = workout.category;
  catEl.textContent = CATEGORY_LABELS[workout.category] || 'Sonstiges';

  const diffEl = $('detail-difficulty');
  diffEl.dataset.difficulty = workout.difficulty;
  diffEl.textContent = DIFFICULTY_LABELS[workout.difficulty] || 'Mittel';

  $('detail-source').textContent = SOURCE_LABELS[workout.source] || 'Manuell';
  $('detail-title').textContent = workout.title;
  $('detail-duration').textContent = `${workout.durationMin} Min.`;
  $('detail-exercise-count').textContent = String(workout.exercises.length);
  $('detail-last-done').textContent = formatRelativeDate(workout.lastCompletedAt);

  const notesWrap = $('detail-notes-wrap');
  const notesEl = $('detail-notes');
  if (workout.notes) {
    notesEl.textContent = workout.notes;
    notesWrap.hidden = false;
  } else {
    notesEl.textContent = '';
    notesWrap.hidden = true;
  }

  const blocksListEl = $('detail-blocks-list');
  const listEl = $('detail-exercises-list');

  const renderDetailExerciseRow = (ex, idx, block = null) => {
    const isAmrapOrEmom = block && (block.type === 'amrap' || block.type === 'emom');
    const isHiitFixed = block && block.type === 'hiit' && block.workSec > 0;
    const prescText = isAmrapOrEmom
      ? formatExerciseTargetUnit(ex)
      : isHiitFixed
        ? `${block.workSec} Sek.`
        : formatExercisePrescription(ex);
    const restBadge = isAmrapOrEmom
      ? ''
      : isHiitFixed
        ? block.restSec > 0
          ? `<span class="badge badge--neutral">Pause ${escapeHtml(block.restSec)}s</span>`
          : `<span class="badge badge--neutral">Ohne Pause</span>`
        : ex.restSec > 0
          ? `<span class="badge badge--neutral">Pause ${escapeHtml(ex.restSec)}s</span>`
          : `<span class="badge badge--neutral">Ohne Pause</span>`;
    const noteHtml = ex.note
      ? `<p class="exercise-row__note">${escapeHtml(ex.note)}</p>`
      : '';
    return `
      <li class="exercise-row">
        <span class="exercise-row__num tabular-nums">${idx + 1}</span>
        <div class="exercise-row__body">
          <span class="exercise-row__name">${escapeHtml(ex.name)}</span>
          <div class="exercise-row__meta tabular-nums">
            <span class="badge badge--primary">${escapeHtml(prescText)}</span>
            ${restBadge}
          </div>
          ${noteHtml}
        </div>
      </li>
    `;
  };

  if (hasStructuredBlocks(workout)) {
    const blocks = getWorkoutBlocks(workout);
    listEl.hidden = true;
    listEl.innerHTML = '';
    blocksListEl.hidden = false;

    blocksListEl.innerHTML = blocks
      .map((block, bIdx) => {
        const isAmrap = block.type === 'amrap';
        const isEmom = block.type === 'emom';
        const hasEmomSlots = isEmom && Array.isArray(block.emomSlots) && block.emomSlots.length >= 2;
        const badgeCls = isAmrap ? 'badge--amrap' : isEmom ? 'badge--emom' : 'badge--hiit';
        const badgeLabel = isAmrap ? 'AMRAP' : isEmom ? 'EMOM' : 'HIIT';
        const metaSpans = [];
        if (isAmrap) {
          metaSpans.push(`<span>${escapeHtml(block.durationMin)} Min.</span>`);
        } else if (hasEmomSlots) {
          metaSpans.push(`<span>${escapeHtml(block.durationMin)} Min. · A / B</span>`);
        } else if (isEmom) {
          metaSpans.push(`<span>${escapeHtml(block.durationMin)} Min.</span>`);
        } else {
          if (block.workSec > 0) {
            metaSpans.push(
              `<span>${escapeHtml(block.workSec)}s Arbeit · ${escapeHtml(block.restSec)}s Pause</span>`
            );
          } else {
            metaSpans.push(`<span>Individuelle Übungszeiten</span>`);
          }
          const rLabel = block.rounds === 1 ? '1 Runde' : `${block.rounds} Runden`;
          metaSpans.push(`<span>${escapeHtml(rLabel)}</span>`);
        }
        if (bIdx < blocks.length - 1 && block.restAfterBlockSec > 0) {
          metaSpans.push(`<span>Pause danach: ${escapeHtml(block.restAfterBlockSec)}s</span>`);
        }

        const titleDisplay = block.title.toLowerCase().startsWith('block ')
          ? block.title
          : `Block ${bIdx + 1} · ${block.title}`;

        let bodyHtml = '';
        if (hasEmomSlots) {
          const slotsHtml = block.emomSlots
            .map((slot, sIdx) => {
              const letter = String.fromCharCode(65 + sIdx);
              const slotRows = (slot.exercises || [])
                .map((ex, eIdx) => renderDetailExerciseRow(ex, eIdx, block))
                .join('');
              return `
                <div class="detail-emom-slot" data-emom-slot="${sIdx}">
                  <div class="detail-emom-slot__head">
                    <span class="emom-slot-pill" data-emom-slot="${sIdx}">${escapeHtml(letter)}</span>
                    <span class="detail-emom-slot__title">${escapeHtml(slot.label)}</span>
                  </div>
                  <ol class="exercise-list">${slotRows}</ol>
                </div>
              `;
            })
            .join('');
          bodyHtml = `<div class="detail-emom-slots">${slotsHtml}</div>`;
        } else {
          const rowsHtml = (block.exercises || [])
            .map((ex, eIdx) => renderDetailExerciseRow(ex, eIdx, block))
            .join('');
          bodyHtml = `<ol class="exercise-list">${rowsHtml}</ol>`;
        }

        return `
          <article class="detail-block-card" data-block-type="${escapeHtml(block.type)}">
            <div class="detail-block-card__head">
              <div class="detail-block-card__top">
                <span class="badge ${badgeCls}">${badgeLabel}</span>
                <h3 class="detail-block-card__title">${escapeHtml(titleDisplay)}</h3>
              </div>
              <div class="detail-block-card__meta tabular-nums">
                ${metaSpans.join('')}
              </div>
            </div>
            ${bodyHtml}
          </article>
        `;
      })
      .join('');
  } else {
    blocksListEl.hidden = true;
    blocksListEl.innerHTML = '';
    listEl.hidden = false;

    if (workout.exercises.length === 0) {
      listEl.innerHTML = `
        <li class="exercise-row">
          <span class="exercise-row__num">—</span>
          <div class="exercise-row__body">
            <span class="exercise-row__name">Noch keine Übungen eingetragen</span>
            <p class="exercise-row__note">Tippe auf „Bearbeiten“, um Übungen hinzuzufügen.</p>
          </div>
        </li>
      `;
    } else {
      listEl.innerHTML = workout.exercises
        .map((ex, idx) => renderDetailExerciseRow(ex, idx, null))
        .join('');
    }
  }

  navigateTo('detail');
}

// ============================================================================
// VIEW 3: Workout-Editor (Block-Builder: AMRAP + HIIT / Intervall)
// ============================================================================

function makeBlankEditorExercise(mode = 'reps') {
  const ex = createExercise({
    mode,
    sets: 1,
    target: mode === 'time' ? 45 : 12,
    restSec: mode === 'time' ? 15 : 60,
  });
  ex.name = '';
  return ex;
}

function openWorkoutEditor({ workout = null, isNewFromDraft = false, returnView = 'workouts' } = {}) {
  appState.editorReturnView = returnView;
  appState.editorDurationTouched = Boolean(workout && !isNewFromDraft);

  const isEditingExisting = Boolean(workout && workout.id && !isNewFromDraft);

  $('editor-heading').textContent = isEditingExisting ? 'Workout bearbeiten' : 'Neues Workout';
  $('editor-workout-id').value = isEditingExisting ? workout.id : '';
  $('editor-title').value = workout ? workout.title : '';
  $('editor-title').removeAttribute('aria-invalid');
  $('editor-title-error').hidden = true;
  $('editor-title-error').textContent = '';

  $('editor-category').value = workout ? workout.category : 'ganzkoerper';
  $('editor-difficulty').value = workout ? workout.difficulty : 'mittel';
  $('editor-source').value = workout ? workout.source : 'manual';
  $('editor-notes').value = workout ? workout.notes || '' : '';

  if (workout && Array.isArray(workout.blocks) && workout.blocks.length > 0) {
    appState.editorBlocks = workout.blocks.map((b) => createBlock(b));
  } else if (workout && Array.isArray(workout.exercises) && workout.exercises.length > 0) {
    appState.editorBlocks = [
      createBlock({
        type: 'hiit',
        title: 'Hauptteil',
        workSec: 0,
        restSec: 30,
        rounds: 1,
        restAfterBlockSec: 60,
        exercises: workout.exercises.map((ex) => createExercise(ex)),
      }),
    ];
  } else {
    appState.editorBlocks = [
      createBlock({
        type: 'hiit',
        title: 'Hauptteil',
        workSec: 0,
        restSec: 30,
        rounds: 1,
        restAfterBlockSec: 60,
        exercises: [makeBlankEditorExercise('reps')],
      }),
    ];
    appState.editorBlocks[0].exercises[0].name = '';
  }

  const flatEx = appState.editorBlocks.flatMap((b) => b.exercises);
  $('editor-duration').value = String(
    workout && workout.durationMin
      ? workout.durationMin
      : estimateWorkoutDuration(flatEx, appState.editorBlocks)
  );

  renderEditorBlocks();
  navigateTo('editor');
  $('editor-title')?.focus();
}

function syncEditorBlocksFromDom() {
  const blockCards = document.querySelectorAll('#editor-blocks-list .editor-block-card');
  blockCards.forEach((card) => {
    const bIdx = Number.parseInt(card.dataset.blockIndex, 10);
    const block = appState.editorBlocks[bIdx];
    if (!block) return;

    const titleInput = card.querySelector('[data-block-field="title"]');
    const durInput = card.querySelector('[data-block-field="durationMin"]');
    const workInput = card.querySelector('[data-block-field="workSec"]');
    const restInput = card.querySelector('[data-block-field="restSec"]');
    const roundsInput = card.querySelector('[data-block-field="rounds"]');
    const restAfterInput = card.querySelector('[data-block-field="restAfterBlockSec"]');

    if (titleInput) block.title = titleInput.value;
    if (durInput) block.durationMin = Math.max(1, Number.parseInt(durInput.value, 10) || 10);
    if (workInput) block.workSec = Math.max(0, Number.parseInt(workInput.value, 10) || 0);
    if (restInput) block.restSec = Math.max(0, Number.parseInt(restInput.value, 10) || 0);
    if (roundsInput) block.rounds = Math.max(1, Number.parseInt(roundsInput.value, 10) || 1);
    if (restAfterInput) {
      block.restAfterBlockSec = Math.max(0, Number.parseInt(restAfterInput.value, 10) || 0);
    }

    const exRows = card.querySelectorAll('.editor-exercise-item');
    const hasEmomSlots =
      block.type === 'emom' && Array.isArray(block.emomSlots) && block.emomSlots.length >= 2;

    exRows.forEach((row) => {
      const eIdx = Number.parseInt(row.dataset.exerciseIndex, 10);
      let ex;
      if (hasEmomSlots && row.dataset.slotIndex !== undefined) {
        const sIdx = Number.parseInt(row.dataset.slotIndex, 10);
        ex = block.emomSlots[sIdx]?.exercises?.[eIdx];
      } else {
        ex = block.exercises[eIdx];
      }
      if (!ex) return;

      const nameInput = row.querySelector('[data-field="name"]');
      const setsInput = row.querySelector('[data-field="sets"]');
      const targetInput = row.querySelector('[data-field="target"]');
      const exRestInput = row.querySelector('[data-field="restSec"]');
      const noteInput = row.querySelector('[data-field="note"]');

      if (nameInput) ex.name = nameInput.value;
      if (setsInput) ex.sets = Math.max(1, Number.parseInt(setsInput.value, 10) || 1);
      if (targetInput) ex.target = Math.max(1, Number.parseInt(targetInput.value, 10) || 1);
      if (exRestInput) ex.restSec = Math.max(0, Number.parseInt(exRestInput.value, 10) || 0);
      if (noteInput) ex.note = noteInput.value;
    });

    if (hasEmomSlots) {
      block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
    }
  });
}

function maybeUpdateEstimatedDuration() {
  if (appState.editorDurationTouched) return;
  const flatEx = appState.editorBlocks.flatMap((b) => b.exercises);
  const est = estimateWorkoutDuration(flatEx, appState.editorBlocks);
  $('editor-duration').value = String(est);
}

function renderEditorBlocks() {
  const listEl = $('editor-blocks-list');
  const countEl = $('editor-exercises-count');
  const emptyHint = $('editor-exercises-empty');

  const blockCount = appState.editorBlocks.length;
  const totalExercises = appState.editorBlocks.reduce((sum, b) => {
    if (b.type === 'emom' && Array.isArray(b.emomSlots) && b.emomSlots.length >= 2) {
      return sum + b.emomSlots.reduce((s, slot) => s + (slot.exercises?.length || 0), 0);
    }
    return sum + (b.exercises?.length || 0);
  }, 0);
  const showBlockCount =
    blockCount > 1 || appState.editorBlocks.some((b) => b.type === 'amrap' || b.type === 'emom');

  if (showBlockCount) {
    const bWord = blockCount === 1 ? 'Block' : 'Blöcke';
    const eWord = totalExercises === 1 ? 'Übung' : 'Übungen';
    countEl.textContent = `${blockCount} ${bWord} · ${totalExercises} ${eWord}`;
  } else {
    countEl.textContent = totalExercises === 1 ? '1 Übung' : `${totalExercises} Übungen`;
  }
  emptyHint.hidden = totalExercises > 0;

  const renderEditorExerciseCard = (ex, bIdx, eIdx, totalInGroup, { isAmrap, isEmom, slotIdx = null }) => {
    const isTime = ex.mode === 'time';
    const targetLabel = isTime ? 'Zeit (s)' : 'Wdh.';
    const exUpDisabled = eIdx === 0 ? ' disabled' : '';
    const exDownDisabled = eIdx === totalInGroup - 1 ? ' disabled' : '';
    const idPrefix = slotIdx !== null ? `${bIdx}-s${slotIdx}-${eIdx}` : `${bIdx}-${eIdx}`;
    const slotAttr = slotIdx !== null ? ` data-slot-index="${slotIdx}"` : '';

    const numsHtml =
      isAmrap || isEmom
        ? `
          <div class="editor-exercise-item__nums--2">
            <div class="field">
              <label class="field__label" for="ex-target-${idPrefix}" data-target-label>${escapeHtml(targetLabel)}</label>
              <input id="ex-target-${idPrefix}" type="number" class="input tabular-nums" data-field="target" min="1" max="3600" value="${escapeHtml(ex.target)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="ex-note-${idPrefix}">Notiz (optional)</label>
              <input id="ex-note-${idPrefix}" type="text" class="input" data-field="note" value="${escapeHtml(ex.note || '')}" placeholder="${isEmom ? 'z. B. pro Minute, Rest = Pause' : 'z. B. +1 pro Runde'}">
            </div>
          </div>
        `
        : `
          <div class="editor-exercise-item__nums">
            <div class="field">
              <label class="field__label" for="ex-sets-${idPrefix}">Sätze</label>
              <input id="ex-sets-${idPrefix}" type="number" class="input tabular-nums" data-field="sets" min="1" max="20" value="${escapeHtml(ex.sets)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="ex-target-${idPrefix}" data-target-label>${escapeHtml(targetLabel)}</label>
              <input id="ex-target-${idPrefix}" type="number" class="input tabular-nums" data-field="target" min="1" max="3600" value="${escapeHtml(ex.target)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="ex-rest-${idPrefix}">Pause (s)</label>
              <input id="ex-rest-${idPrefix}" type="number" class="input tabular-nums" data-field="restSec" min="0" max="600" value="${escapeHtml(ex.restSec)}" inputmode="numeric">
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="ex-note-${idPrefix}">Notiz / Hinweis (optional)</label>
            <input id="ex-note-${idPrefix}" type="text" class="input" data-field="note" value="${escapeHtml(ex.note || '')}" placeholder="z. B. 12 kg Kurzhantel">
          </div>
        `;

    return `
      <div class="editor-exercise-item" data-block-index="${bIdx}"${slotAttr} data-exercise-index="${eIdx}">
        <div class="editor-exercise-item__head">
          <span class="editor-ex-index tabular-nums">Übung ${eIdx + 1}</span>
          <div class="editor-exercise-item__controls">
            <button type="button" class="icon-btn icon-btn--sm" data-action="move-up" aria-label="Übung nach oben"${exUpDisabled}>↑</button>
            <button type="button" class="icon-btn icon-btn--sm" data-action="move-down" aria-label="Übung nach unten"${exDownDisabled}>↓</button>
            <button type="button" class="icon-btn icon-btn--sm" data-action="remove" aria-label="Übung entfernen">✕</button>
          </div>
        </div>

        <div class="field">
          <label class="field__label" for="ex-name-${idPrefix}">Übungsname *</label>
          <input id="ex-name-${idPrefix}" type="text" class="input" data-field="name" value="${escapeHtml(ex.name)}" placeholder="z. B. Kniebeugen" required>
        </div>

        <div class="segmented" role="group" aria-label="Übungsmodus">
          <button type="button" class="segmented__btn${!isTime ? ' is-active' : ''}" data-field="mode" data-mode="reps" aria-pressed="${!isTime}">Wiederholungen</button>
          <button type="button" class="segmented__btn${isTime ? ' is-active' : ''}" data-field="mode" data-mode="time" aria-pressed="${isTime}">Zeit (Sek.)</button>
        </div>

        ${numsHtml}
      </div>
    `;
  };

  listEl.innerHTML = appState.editorBlocks
    .map((block, bIdx) => {
      const isAmrap = block.type === 'amrap';
      const isEmom = block.type === 'emom';
      const isHiit = !isAmrap && !isEmom;
      const isAlternatingEmom = isEmom && Array.isArray(block.emomSlots) && block.emomSlots.length >= 2;
      const upDisabled = bIdx === 0 ? ' disabled' : '';
      const downDisabled = bIdx === blockCount - 1 ? ' disabled' : '';

      const settingsHtml = isAmrap
        ? `
          <div class="editor-block-settings editor-block-settings--amrap">
            <div class="field">
              <label class="field__label" for="blk-dur-${bIdx}">AMRAP-Dauer (Min.)</label>
              <input id="blk-dur-${bIdx}" type="number" class="input tabular-nums" data-block-field="durationMin" min="1" max="120" value="${escapeHtml(block.durationMin)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="blk-restafter-${bIdx}">Pause nach Block (s)</label>
              <input id="blk-restafter-${bIdx}" type="number" class="input tabular-nums" data-block-field="restAfterBlockSec" min="0" max="600" value="${escapeHtml(block.restAfterBlockSec)}" inputmode="numeric">
            </div>
          </div>
        `
        : isEmom
          ? `
          <div class="editor-block-settings editor-block-settings--emom">
            <div class="field">
              <label class="field__label" for="blk-dur-${bIdx}">EMOM-Minuten</label>
              <input id="blk-dur-${bIdx}" type="number" class="input tabular-nums" data-block-field="durationMin" min="1" max="120" value="${escapeHtml(block.durationMin)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="blk-restafter-${bIdx}">Pause nach Block (s)</label>
              <input id="blk-restafter-${bIdx}" type="number" class="input tabular-nums" data-block-field="restAfterBlockSec" min="0" max="600" value="${escapeHtml(block.restAfterBlockSec)}" inputmode="numeric">
            </div>
          </div>
          <div class="segmented" role="group" aria-label="EMOM-Modus">
            <button type="button" class="segmented__btn${!isAlternatingEmom ? ' is-active' : ''}" data-block-field="emomMode" data-value="single" aria-pressed="${!isAlternatingEmom}">Jede Minute gleich</button>
            <button type="button" class="segmented__btn${isAlternatingEmom ? ' is-active' : ''}" data-block-field="emomMode" data-value="alternating" aria-pressed="${isAlternatingEmom}">Wechselnd (A / B)</button>
          </div>
        `
          : `
          <div class="editor-block-settings editor-block-settings--hiit">
            <div class="field">
              <label class="field__label" for="blk-work-${bIdx}">Arbeit (s)</label>
              <input id="blk-work-${bIdx}" type="number" class="input tabular-nums" data-block-field="workSec" min="0" max="600" value="${escapeHtml(block.workSec)}" placeholder="0 = Übung" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="blk-rest-${bIdx}">Pause (s)</label>
              <input id="blk-rest-${bIdx}" type="number" class="input tabular-nums" data-block-field="restSec" min="0" max="300" value="${escapeHtml(block.restSec)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="blk-rounds-${bIdx}">Runden</label>
              <input id="blk-rounds-${bIdx}" type="number" class="input tabular-nums" data-block-field="rounds" min="1" max="20" value="${escapeHtml(block.rounds)}" inputmode="numeric">
            </div>
            <div class="field">
              <label class="field__label" for="blk-restafter-${bIdx}">Pause danach (s)</label>
              <input id="blk-restafter-${bIdx}" type="number" class="input tabular-nums" data-block-field="restAfterBlockSec" min="0" max="600" value="${escapeHtml(block.restAfterBlockSec)}" inputmode="numeric">
            </div>
          </div>
        `;

      let exercisesAreaHtml = '';
      if (isAlternatingEmom) {
        const slotsHtml = block.emomSlots
          .map((slot, sIdx) => {
            const letter = String.fromCharCode(65 + sIdx);
            const slotExList = slot.exercises || [];
            const slotCardsHtml = slotExList
              .map((ex, eIdx) =>
                renderEditorExerciseCard(ex, bIdx, eIdx, slotExList.length, {
                  isAmrap: false,
                  isEmom: true,
                  slotIdx: sIdx,
                })
              )
              .join('');

            return `
              <div class="editor-emom-slot" data-slot-index="${sIdx}" data-emom-slot="${sIdx}">
                <div class="editor-emom-slot__head">
                  <span class="editor-emom-slot__title-wrap">
                    <span class="emom-slot-pill" data-emom-slot="${sIdx}">${escapeHtml(letter)}</span>
                    <span class="editor-emom-slot__title">${escapeHtml(slot.label)}</span>
                  </span>
                </div>
                <div class="editor-emom-slot__exercises">
                  ${slotCardsHtml}
                </div>
                <button type="button" class="btn btn--dashed btn--sm btn--block" data-block-action="add-slot-exercise" data-block-index="${bIdx}" data-slot-index="${sIdx}">
                  + Übung in Minute ${escapeHtml(letter)}
                </button>
              </div>
            `;
          })
          .join('');
        exercisesAreaHtml = `<div class="editor-emom-slots">${slotsHtml}</div>`;
      } else {
        const exList = block.exercises || [];
        const exercisesHtml = exList
          .map((ex, eIdx) =>
            renderEditorExerciseCard(ex, bIdx, eIdx, exList.length, { isAmrap, isEmom, slotIdx: null })
          )
          .join('');
        exercisesAreaHtml = `
          <div class="editor-block-exercises">
            ${exercisesHtml}
            <button type="button" class="btn btn--dashed btn--sm btn--block" data-block-action="add-exercise" data-block-index="${bIdx}">
              + Übung in diesem Block
            </button>
          </div>
        `;
      }

      return `
        <article class="editor-block-card" data-block-index="${bIdx}" data-block-type="${escapeHtml(block.type)}">
          <div class="editor-block-card__head">
            <span class="editor-block-index tabular-nums">Block ${bIdx + 1}</span>
            <div class="editor-exercise-item__controls">
              <button type="button" class="icon-btn icon-btn--sm" data-block-action="move-up" data-block-index="${bIdx}" aria-label="Block nach oben"${upDisabled}>↑</button>
              <button type="button" class="icon-btn icon-btn--sm" data-block-action="move-down" data-block-index="${bIdx}" aria-label="Block nach unten"${downDisabled}>↓</button>
              <button type="button" class="icon-btn icon-btn--sm" data-block-action="remove" data-block-index="${bIdx}" aria-label="Block entfernen">✕</button>
            </div>
          </div>

          <div class="segmented" role="group" aria-label="Block-Typ">
            <button type="button" class="segmented__btn${isAmrap ? ' is-active' : ''}" data-block-field="type" data-value="amrap" aria-pressed="${isAmrap}">AMRAP</button>
            <button type="button" class="segmented__btn${isEmom ? ' is-active' : ''}" data-block-field="type" data-value="emom" aria-pressed="${isEmom}">EMOM</button>
            <button type="button" class="segmented__btn${isHiit ? ' is-active' : ''}" data-block-field="type" data-value="hiit" aria-pressed="${isHiit}">HIIT</button>
          </div>

          <div class="field">
            <label class="field__label" for="blk-title-${bIdx}">Block-Titel</label>
            <input id="blk-title-${bIdx}" type="text" class="input" data-block-field="title" value="${escapeHtml(block.title)}" placeholder="z. B. Warmup AMRAP, 2 Min. EMOM oder 90s Intervall">
          </div>

          ${settingsHtml}

          ${exercisesAreaHtml}
        </article>
      `;
    })
    .join('');

  maybeUpdateEstimatedDuration();
}

function handleEditorSubmit(event) {
  event.preventDefault();
  syncEditorBlocksFromDom();

  const titleInput = $('editor-title');
  const titleError = $('editor-title-error');
  const title = titleInput.value.trim();

  if (!title) {
    titleInput.setAttribute('aria-invalid', 'true');
    titleError.textContent = 'Bitte gib einen Titel für das Workout ein.';
    titleError.hidden = false;
    titleInput.focus();
    return;
  }

  titleInput.removeAttribute('aria-invalid');
  titleError.hidden = true;
  titleError.textContent = '';

  const validBlocks = appState.editorBlocks
    .map((block) => {
      if (block.type === 'emom' && Array.isArray(block.emomSlots) && block.emomSlots.length >= 2) {
        const cleanedSlots = block.emomSlots.map((slot) => ({
          ...slot,
          exercises: (slot.exercises || [])
            .filter((ex) => String(ex.name || '').trim().length > 0)
            .map((ex) => createExercise(ex)),
        }));
        return createBlock({
          ...block,
          emomSlots: cleanedSlots,
        });
      }
      const validEx = (block.exercises || [])
        .filter((ex) => String(ex.name || '').trim().length > 0)
        .map((ex) => createExercise(ex));
      return createBlock({
        ...block,
        emomSlots: null,
        exercises: validEx,
      });
    })
    .filter((b) => b.exercises.length > 0);

  const validExercises = validBlocks.flatMap((b) => b.exercises);

  if (validExercises.length === 0) {
    $('editor-exercises-empty').hidden = false;
    showToast('Bitte füge mindestens eine Übung mit Namen hinzu.', 'error');
    const firstNameInput = document.querySelector('#editor-blocks-list [data-field="name"]');
    firstNameInput?.focus();
    return;
  }

  const existingId = $('editor-workout-id').value.trim() || undefined;
  const durationVal = Number.parseInt($('editor-duration').value, 10);
  const saveStructured =
    validBlocks.length > 1 ||
    validBlocks.some((b) => b.type === 'amrap' || b.type === 'emom' || b.workSec > 0 || b.rounds > 1);

  try {
    const saved = store.saveWorkout({
      id: existingId,
      title,
      category: $('editor-category').value,
      difficulty: $('editor-difficulty').value,
      durationMin:
        Number.isFinite(durationVal) && durationVal > 0
          ? durationVal
          : estimateWorkoutDuration(validExercises, saveStructured ? validBlocks : null),
      source: $('editor-source').value,
      notes: $('editor-notes').value.trim(),
      blocks: saveStructured ? validBlocks : undefined,
      exercises: validExercises,
    });

    showToast(existingId ? 'Workout aktualisiert' : 'Workout gespeichert', 'success');
    openWorkoutDetail(saved.id);
  } catch (err) {
    showToast(err?.message || 'Speichern fehlgeschlagen.', 'error');
  }
}

// ============================================================================
// VIEW 4: Aktiver Workout-Player (Fullscreen Tabata Auto-Flow)
// ============================================================================

function initPlayerTimers() {
  totalTimer = new ElapsedTimer({
    onTick: (sec) => {
      $('player-total-timer').textContent = formatTimer(sec);
    },
  });

  phaseTimer = new CountdownTimer({
    onTick: (remainingSec, progressPct) => {
      $('player-interval-display').textContent = formatTimer(remainingSec);
      $('player-interval-bar').style.width = `${progressPct}%`;
      renderPlayerProgressUi(progressPct / 100);
      if (remainingSec > 0 && remainingSec <= 3 && phaseTimer.isRunning()) {
        audio.playTick();
      }
    },
    onComplete: () => {
      handlePhaseTimerComplete();
    },
  });
}

function updatePlayerAudioButton() {
  const btn = $('btn-player-audio');
  if (!btn) return;
  const enabled = audio.isEnabled();
  btn.setAttribute('aria-pressed', String(enabled));
  btn.setAttribute('aria-label', enabled ? 'Signalton ausschalten' : 'Signalton einschalten');
}

function syncTimingControlsUi(timing) {
  const viewEl = $('view-player');
  if (viewEl) {
    viewEl.dataset.autoflow = String(Boolean(timing.autoFlow));
  }

  const autoBtn = $('btn-player-autoflow');
  if (autoBtn) {
    autoBtn.classList.toggle('is-active', Boolean(timing.autoFlow));
    autoBtn.setAttribute('aria-pressed', String(Boolean(timing.autoFlow)));
  }

  const autoLabel = $('player-autoflow-label');
  if (autoLabel) {
    autoLabel.textContent = timing.autoFlow ? 'Auto-Ablauf: AN' : 'Auto-Ablauf: AUS';
  }

  const summaryEl = $('player-timing-summary');
  if (summaryEl) {
    summaryEl.textContent = formatTimingSummary(timing);
  }

  document.querySelectorAll('#player-timing-presets .chip[data-preset]').forEach((chip) => {
    const active = chip.dataset.preset === timing.preset;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  });

  const workInput = $('player-custom-work');
  const restInput = $('player-custom-rest');
  const prepInput = $('player-custom-prep');
  if (workInput && document.activeElement !== workInput) workInput.value = String(timing.workSec);
  if (restInput && document.activeElement !== restInput) restInput.value = String(timing.restSec);
  if (prepInput && document.activeElement !== prepInput) prepInput.value = String(timing.prepSec);
}

function setTimingPanelOpen(open) {
  playerState.timingPanelOpen = Boolean(open);
  const panel = $('player-timing-panel');
  const toggleBtn = $('btn-player-timing-toggle');
  if (panel) panel.hidden = !playerState.timingPanelOpen;
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(playerState.timingPanelOpen));
}

function startWorkoutPlayer(workoutId) {
  const workout = store.getWorkoutById(workoutId);
  if (!workout) {
    showToast('Workout konnte nicht gestartet werden.', 'error');
    return;
  }

  if (!workout.exercises || workout.exercises.length === 0) {
    showToast('Füge zuerst mindestens eine Übung hinzu.', 'error');
    openWorkoutEditor({ workout, returnView: 'detail' });
    return;
  }

  const savedTiming = store.getPlayerTiming ? store.getPlayerTiming() : DEFAULT_PLAYER_TIMING;
  const engine = new TabataFlowEngine(workout, savedTiming);

  playerState.active = true;
  playerState.workout = workout;
  playerState.engine = engine;
  playerState.selectedEffort = 'good';
  playerState.summaryOpen = false;

  $('player-workout-title').textContent = workout.title;
  $('player-summary-overlay').hidden = true;
  setTimingPanelOpen(false);
  updatePlayerAudioButton();
  syncTimingControlsUi(engine.timing);

  totalTimer.reset();
  totalTimer.start();
  phaseTimer.stop();

  wakeLock.acquire();
  navigateTo('player');

  const initialTransition = engine.start();
  applyPlayerTransition(initialTransition);
}

function stopPlayerResources() {
  totalTimer?.pause();
  phaseTimer?.stop();
  wakeLock.release();
  playerState.active = false;
  playerState.summaryOpen = false;
  playerState.engine = null;
  $('player-summary-overlay').hidden = true;
  setTimingPanelOpen(false);
}

function handlePhaseTimerComplete() {
  const engine = playerState.engine;
  if (!playerState.active || !engine) return;

  // In manual mode, completing a time-based HIIT exercise countdown checks off the next set
  const blockType = engine.getCurrentBlockType();
  if (!engine.timing.autoFlow && engine.phase === 'work' && blockType !== 'amrap' && blockType !== 'emom') {
    const flags = engine.completedSets[engine.exIndex] || [];
    const nextUnchecked = flags.findIndex((done) => !done);
    if (nextUnchecked >= 0) {
      const transition = engine.handleSetTap(nextUnchecked);
      if (transition.event === 'rest-start') {
        audio.playRestStart();
        applyPlayerTransition(transition, { skipAudio: true });
      } else {
        audio.playSetDone();
        phaseTimer.reset(engine.phaseDurationSec);
        renderPlayerState();
      }
      return;
    }
    audio.playSetDone();
    renderPlayerState();
    return;
  }

  const transition = engine.completeCurrentPhase();
  applyPlayerTransition(transition);
}

function applyPlayerTransition(transition, { skipAudio = false } = {}) {
  const engine = playerState.engine;
  if (!engine || !transition) return;

  if (transition.completed || transition.phase === 'complete') {
    phaseTimer.stop();
    renderPlayerState();
    openPlayerSummary();
    return;
  }

  if (!skipAudio) {
    if (transition.event === 'prep-start') {
      audio.unlock();
      audio.playStart();
    } else if (transition.event === 'manual-start') {
      audio.playWhistle();
    } else if (transition.event === 'work-start') {
      if (transition.isWorkoutStart) {
        audio.playWhistle();
      } else {
        audio.playGo();
      }
    } else if (transition.event === 'rest-start') {
      audio.playRestStart();
    } else if (transition.event === 'rest-end-manual') {
      audio.playGo();
      showToast('Pause beendet — weiter geht’s!', 'success', 2200);
    } else if (transition.event === 'manual-set-done') {
      audio.playSetDone();
    }
  }

  // Start or reset countdown timer based on mode & phase
  const currentStep = engine.getCurrentStep();
  const isTimedBlockActive = currentStep && (currentStep.kind === 'amrap' || currentStep.kind === 'emom');
  if (engine.phase === 'paused') {
    if (transition.event === 'jump-paused') {
      phaseTimer.reset(transition.durationSec || 0);
    } else {
      phaseTimer.pause();
    }
  } else if ((engine.timing.autoFlow || isTimedBlockActive) && transition.durationSec > 0) {
    phaseTimer.start(transition.durationSec);
  } else if (!engine.timing.autoFlow && engine.phase === 'rest' && transition.durationSec > 0) {
    phaseTimer.start(transition.durationSec);
  } else {
    phaseTimer.reset(transition.durationSec || 0);
  }

  renderPlayerState();
}

function renderPlayerProgressUi(phaseFraction = null) {
  const engine = playerState.engine;
  if (!engine) return;

  const step = engine.getCurrentStep();
  const fraction =
    typeof phaseFraction === 'number'
      ? phaseFraction
      : phaseTimer.isActive()
        ? phaseTimer.getProgressPct() / 100
        : 0;
  const { setsDone, setsTotal, exercisesTotal, pct } = engine.getProgress(fraction);

  if (engine.isMultiBlock && step && step.kind === 'amrap') {
    $('player-progress-text').textContent = `Block ${step.blockIndex + 1} von ${engine.blocks.length}`;
    const rLabel = step.amrapRounds === 1 ? '1 Runde' : `${step.amrapRounds} Runden`;
    $('player-sets-progress').textContent = rLabel;
  } else if (step && step.kind === 'emom') {
    $('player-progress-text').textContent = engine.isMultiBlock
      ? `Block ${step.blockIndex + 1} von ${engine.blocks.length}`
      : step.blockTitle;
    $('player-sets-progress').textContent = `Min. ${step.emomMinute} / ${step.emomMinutesTotal}`;
  } else if (engine.isMultiBlock && step) {
    $('player-progress-text').textContent =
      `Block ${step.blockIndex + 1}/${engine.blocks.length} · Schritt ${engine.exIndex + 1} von ${exercisesTotal}`;
    $('player-sets-progress').textContent = `${setsDone} / ${setsTotal} Sätze`;
  } else {
    $('player-progress-text').textContent = `Übung ${engine.exIndex + 1} von ${exercisesTotal}`;
    $('player-sets-progress').textContent = `${setsDone} / ${setsTotal} Sätze`;
  }

  $('player-progress-bar').setAttribute('aria-valuenow', String(pct));
  $('player-progress-fill').style.width = `${pct}%`;
}

function renderPlayerState() {
  const engine = playerState.engine;
  if (!engine || !playerState.workout) return;

  const viewEl = $('view-player');
  const step = engine.getCurrentStep();
  if (!step) return;

  const ex = step.exercise;
  const totalSteps = engine.steps.length;
  const effPhase = engine.getEffectivePhase();
  const displayPhase = engine.phase === 'complete' ? 'work' : engine.phase;
  const isPaused = engine.phase === 'paused';
  const autoFlow = engine.timing.autoFlow;
  const isAmrap = step.kind === 'amrap';
  const isEmom = step.kind === 'emom';
  const isEmomRestTime = isEmom && engine.phase === 'work' && step.emomDoneInMinute;
  const durations = resolveStepDurations(step, engine.timing);
  const upNext = engine.getUpNextInfo();

  viewEl.dataset.phase = isEmomRestTime ? 'rest' : displayPhase;
  viewEl.dataset.blockType = step.blockType;
  viewEl.dataset.autoflow = String(autoFlow);

  // Phase Badge (short, crisp labels — block type is already in #player-block-badge)
  let phaseBadgeText = 'ARBEIT';
  if (isPaused) {
    phaseBadgeText = 'PAUSIERT';
  } else if (effPhase === 'prep') {
    phaseBadgeText = 'BEREIT';
  } else if (effPhase === 'rest') {
    phaseBadgeText = 'PAUSE';
  } else if (isEmomRestTime) {
    phaseBadgeText = 'REST-TIME';
  } else if (!autoFlow && !isAmrap && !isEmom) {
    phaseBadgeText = 'MANUELL';
  }
  $('player-phase-badge').textContent = phaseBadgeText;

  // Block Badge (#player-block-badge)
  const blockBadgeEl = $('player-block-badge');
  if (blockBadgeEl) {
    if (engine.isMultiBlock || isAmrap || isEmom) {
      blockBadgeEl.hidden = false;
      const badgeCls = isAmrap ? 'badge--amrap' : isEmom ? 'badge--emom' : 'badge--hiit';
      const badgeText = isAmrap ? 'AMRAP' : isEmom ? 'EMOM' : 'HIIT';
      blockBadgeEl.className = `badge ${badgeCls} tabular-nums`;
      blockBadgeEl.textContent = engine.isMultiBlock
        ? `Block ${step.blockIndex + 1}/${engine.blocks.length} · ${badgeText}`
        : badgeText;
    } else {
      blockBadgeEl.hidden = true;
    }
  }

  // Exercise Badge (#player-ex-badge) — hidden for EMOM work to avoid repeating the minute counter
  const exBadgeEl = $('player-ex-badge');
  if (effPhase === 'rest' && engine.nextExIndex !== null && engine.nextExIndex !== engine.exIndex) {
    const nextStep = engine.steps[engine.nextExIndex];
    exBadgeEl.hidden = false;
    if (engine.isMultiBlock && nextStep && nextStep.blockIndex !== step.blockIndex) {
      exBadgeEl.textContent = `→ Block ${nextStep.blockIndex + 1}/${engine.blocks.length}`;
    } else {
      exBadgeEl.textContent = `→ Übung ${engine.nextExIndex + 1} / ${totalSteps}`;
    }
  } else if (isEmom) {
    exBadgeEl.hidden = true;
    exBadgeEl.textContent = '';
  } else if (isAmrap) {
    exBadgeEl.hidden = false;
    const exCount = step.amrapExercises.length;
    exBadgeEl.textContent = exCount === 1 ? '1 Übung' : `${exCount} Übungen`;
  } else if (engine.isMultiBlock) {
    exBadgeEl.hidden = false;
    const roundSuffix = step.roundsTotal > 1 ? ` · R${step.roundNumber}/${step.roundsTotal}` : '';
    exBadgeEl.textContent =
      `Übung ${step.exerciseIndexInBlock + 1} / ${step.exercisesInBlock}${roundSuffix}`;
  } else {
    exBadgeEl.hidden = false;
    exBadgeEl.textContent = `Übung ${engine.exIndex + 1} / ${totalSteps}`;
  }

  // Exercise / Block Head (Name, Target, Note)
  const targetEl = $('player-ex-target');
  const noteEl = $('player-ex-note');
  if (effPhase === 'rest') {
    const nextStep = engine.nextExIndex !== null ? engine.steps[engine.nextExIndex] : null;
    const isBlockPause = nextStep && nextStep.blockIndex !== step.blockIndex;
    $('player-ex-name').textContent = isBlockPause ? 'Block-Pause' : 'Kurz durchatmen';
    targetEl.textContent = isBlockPause
      ? `${step.blockTitle} abgeschlossen`
      : `Satz ${engine.setIndex + 1} von ${step.setsCount} geschafft`;
    targetEl.hidden = false;
    noteEl.textContent = '';
    noteEl.hidden = true;
  } else if (isAmrap) {
    $('player-ex-name').textContent = step.blockTitle;
    targetEl.textContent = `${step.durationMin} Min.`;
    targetEl.hidden = false;
    noteEl.textContent = '';
    noteEl.hidden = true;
  } else if (isEmom) {
    $('player-ex-name').textContent = step.blockTitle;
    targetEl.textContent = '';
    targetEl.hidden = true;
    noteEl.textContent = '';
    noteEl.hidden = true;
  } else {
    $('player-ex-name').textContent = ex.name;
    const isTimedWork = ex.mode === 'time' || step.blockWorkSec > 0 || engine.timing.preset !== 'exercise';
    const targetDesc = isTimedWork
      ? `${durations.workSec} Sek.`
      : `Ziel: ${ex.target} Wdh.${autoFlow ? ` (${durations.workSec}s)` : ''}`;
    const roundPrefix = step.roundsTotal > 1 ? `Runde ${step.roundNumber}/${step.roundsTotal} · ` : '';
    targetEl.textContent =
      `${roundPrefix}Satz ${engine.setIndex + 1} von ${step.setsCount} · ${targetDesc}`;
    targetEl.hidden = false;

    if (ex.note) {
      noteEl.textContent = ex.note;
      noteEl.hidden = false;
    } else {
      noteEl.textContent = '';
      noteEl.hidden = true;
    }
  }

  // Hero Interval Timer Box visibility & controls
  const intervalBox = $('player-interval-box');
  const restActions = $('player-rest-actions');
  const manualActions = $('player-manual-interval-actions');
  const showIntervalBox =
    autoFlow || isAmrap || isEmom || effPhase === 'rest' || ex.mode === 'time' || step.blockWorkSec > 0;

  intervalBox.hidden = !showIntervalBox;
  // Keep #player-rest-actions hidden during EMOM Rest-Time (60s minute continues normally!)
  restActions.hidden = effPhase !== 'rest';
  manualActions.hidden =
    autoFlow || isAmrap || isEmom || effPhase === 'rest' || (ex.mode !== 'time' && step.blockWorkSec === 0);

  if (showIntervalBox) {
    const shownSec = phaseTimer.isActive()
      ? phaseTimer.getRemainingSec()
      : engine.phaseDurationSec || durations.workSec;
    $('player-interval-display').textContent = formatTimer(shownSec);
    $('player-interval-bar').style.width = `${phaseTimer.isActive() ? phaseTimer.getProgressPct() : 0}%`;

    // Contextual subtitle inside hero box — keep clean & hide when redundant
    let subtitle = '';
    if (isPaused) {
      subtitle = 'Pausiert';
    } else if (effPhase === 'prep') {
      subtitle = `Start: ${isAmrap || isEmom ? step.blockTitle : ex.name}`;
    } else if (effPhase === 'rest') {
      subtitle = `Als Nächstes: ${upNext.name}`;
    } else if (isEmomRestTime) {
      subtitle =
        step.emomMinute < step.emomMinutesTotal
          ? `Restzeit bis Minute ${step.emomMinute + 1}`
          : 'Restzeit bis Block-Ende';
    } else if (isAmrap || isEmom) {
      subtitle = '';
    } else if (!autoFlow && (ex.mode === 'time' || step.blockWorkSec > 0)) {
      subtitle = phaseTimer.isRunning()
        ? `Satz ${engine.setIndex + 1} / ${step.setsCount}`
        : 'Timer starten oder Satz abhaken';
    } else if (ex.mode === 'reps' && step.blockWorkSec === 0 && engine.timing.preset === 'exercise') {
      subtitle = `Ziel: ${ex.target} Wdh.`;
    }
    const subtitleEl = $('player-phase-subtitle');
    subtitleEl.textContent = subtitle;
    subtitleEl.hidden = subtitle.length === 0;

    if (!manualActions.hidden) {
      const targetTimeSec = step.blockWorkSec > 0 ? step.blockWorkSec : ex.target;
      $('btn-interval-toggle').textContent = phaseTimer.isRunning()
        ? 'Timer pausieren'
        : phaseTimer.getRemainingMs() > 0 && phaseTimer.getRemainingSec() < targetTimeSec
          ? 'Timer fortsetzen'
          : 'Timer starten';
    }
  }

  // AMRAP Mode Panel (#player-amrap-panel)
  const amrapPanel = $('player-amrap-panel');
  if (amrapPanel) {
    const showAmrapPanel = isAmrap && effPhase !== 'rest';
    amrapPanel.hidden = !showAmrapPanel;
    if (showAmrapPanel) {
      renderPlayerAmrapPanel(step);
    }
  }

  // EMOM Mode Panel (#player-emom-panel): visible during active EMOM work/paused (hidden during prep & block rest)
  const emomPanel = $('player-emom-panel');
  if (emomPanel) {
    const showEmomPanel = isEmom && (engine.phase === 'work' || (isPaused && effPhase === 'work'));
    emomPanel.hidden = !showEmomPanel;
    if (showEmomPanel) {
      renderPlayerEmomPanel(step);
    }
  }

  // Render Interactive Set Progress Tiles (.set-pill / .is-current / .is-done) for HIIT steps
  const setFlags = engine.completedSets[engine.exIndex] || [];
  const pillUnit =
    ex.mode === 'time' || step.blockWorkSec > 0 || engine.timing.preset !== 'exercise'
      ? `${durations.workSec} Sek.`
      : formatExerciseTargetUnit(ex);

  $('player-sets-grid').innerHTML =
    isAmrap || isEmom
      ? ''
      : setFlags
        .map((done, setIdx) => {
          const isCurrent =
            !done &&
            setIdx === engine.setIndex &&
            (effPhase === 'work' || effPhase === 'prep') &&
            autoFlow;
          const cls = ['set-pill'];
          if (done) cls.push('is-done');
          else if (isCurrent) cls.push('is-current');

          return `
            <button
              type="button"
              class="${cls.join(' ')}"
              data-set-index="${setIdx}"
              aria-pressed="${done}">
              <span class="set-pill__label">Satz ${setIdx + 1}</span>
              <span class="set-pill__value tabular-nums">
                <svg class="set-pill__check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5"/>
                </svg>
                <span>${escapeHtml(pillUnit)}</span>
              </span>
            </button>
          `;
        })
        .join('');

  // Up Next Preview
  $('player-up-next-label').textContent = upNext.label;
  $('player-next-name').textContent = upNext.name;
  $('player-next-target').textContent = upNext.target;

  // Upcoming Exercises / Blocks Queue ("Weitere Übungen")
  renderPlayerQueue(engine);

  // Bottom Control Dock
  $('btn-player-prev').disabled = engine.exIndex === 0;

  const pauseBtn = $('btn-player-pause');
  pauseBtn.textContent = isPaused ? 'Weiter' : 'Pause';
  pauseBtn.setAttribute('aria-pressed', String(isPaused));

  const isLastStep = engine.exIndex === totalSteps - 1;
  $('player-next-btn-label').textContent = isLastStep ? 'Abschließen' : 'Überspringen';
  $('btn-player-next').setAttribute(
    'aria-label',
    isLastStep ? 'Workout abschließen' : 'Nächster Schritt'
  );

  renderPlayerProgressUi();
}

function renderPlayerAmrapPanel(step) {
  const countEl = $('player-amrap-rounds-count');
  const listEl = $('player-amrap-exercises-list');
  const subBtn = $('btn-amrap-sub-round');

  if (countEl) {
    countEl.textContent =
      step.amrapRounds === 1 ? '1 Runde' : `${step.amrapRounds} Runden`;
  }
  if (subBtn) {
    subBtn.disabled = step.amrapRounds <= 0;
  }
  if (listEl) {
    listEl.innerHTML = (step.amrapExercises || [])
      .map((ex, idx) => {
        const noteHtml = ex.note
          ? `<span class="amrap-ex-row__note">${escapeHtml(ex.note)}</span>`
          : '';
        return `
          <li class="amrap-ex-row">
            <span class="amrap-ex-row__num tabular-nums">${idx + 1}</span>
            <div class="amrap-ex-row__body">
              <span class="amrap-ex-row__name">${escapeHtml(ex.name)}</span>
              ${noteHtml}
            </div>
            <span class="amrap-ex-row__target tabular-nums">${escapeHtml(formatExerciseTargetUnit(ex))}</span>
          </li>
        `;
      })
      .join('');
  }
}

function renderPlayerEmomPanel(step) {
  const minuteEl = $('player-emom-minute-label');
  const slotBadgeEl = $('player-emom-slot-badge');
  const doneBtn = $('btn-emom-done');
  const listEl = $('player-emom-exercises-list');

  if (minuteEl) {
    minuteEl.textContent = `Minute ${step.emomMinute} / ${step.emomMinutesTotal}`;
  }
  if (slotBadgeEl) {
    if (step.emomSlotsCount >= 2 && step.emomSlotIndex !== null) {
      slotBadgeEl.hidden = false;
      slotBadgeEl.dataset.emomSlot = String(step.emomSlotIndex);
      const letter = String.fromCharCode(65 + step.emomSlotIndex);
      slotBadgeEl.textContent = `Minute ${letter}`;
    } else {
      slotBadgeEl.hidden = true;
    }
  }
  if (doneBtn) {
    const isDone = Boolean(step.emomDoneInMinute);
    doneBtn.setAttribute('aria-pressed', String(isDone));
    const labelSpan = doneBtn.querySelector('span');
    if (labelSpan) {
      labelSpan.textContent = isDone ? 'Rest-Time ✓' : 'Fertig';
    }
  }
  if (listEl) {
    listEl.innerHTML = (step.emomExercises || [])
      .map((ex, idx) => {
        const noteHtml = ex.note
          ? `<span class="amrap-ex-row__note">${escapeHtml(ex.note)}</span>`
          : '';
        return `
          <li class="amrap-ex-row">
            <span class="amrap-ex-row__num tabular-nums">${idx + 1}</span>
            <div class="amrap-ex-row__body">
              <span class="amrap-ex-row__name">${escapeHtml(ex.name)}</span>
              ${noteHtml}
            </div>
            <span class="amrap-ex-row__target tabular-nums">${escapeHtml(formatExerciseTargetUnit(ex))}</span>
          </li>
        `;
      })
      .join('');
  }
}

function renderPlayerQueue(engine) {
  const countEl = $('player-queue-count');
  const listEl = $('player-queue-list');
  const emptyEl = $('player-queue-empty');
  if (!countEl || !listEl || !emptyEl) return;

  const upcoming = engine.getUpcomingItems();

  if (upcoming.length === 0) {
    const curType = engine.getCurrentBlockType();
    countEl.textContent =
      curType === 'amrap' || curType === 'emom' ? 'Letzter Block' : 'Letzte Übung';
    listEl.innerHTML = '';
    listEl.hidden = true;
    emptyEl.hidden = false;
    return;
  }

  countEl.textContent =
    upcoming.length === 1 ? 'Noch 1 Schritt' : `Noch ${upcoming.length} Übungen`;
  if (!engine.isMultiBlock) {
    countEl.textContent =
      upcoming.length === 1 ? 'Noch 1 Übung' : `Noch ${upcoming.length} Übungen`;
  }
  emptyEl.hidden = true;
  listEl.hidden = false;

  const htmlParts = [];
  for (const item of upcoming) {
    if (item.isBlockStart) {
      const badgeCls =
        item.blockType === 'amrap'
          ? 'badge--amrap'
          : item.blockType === 'emom'
            ? 'badge--emom'
            : 'badge--hiit';
      const badgeText =
        item.blockType === 'amrap' ? 'AMRAP' : item.blockType === 'emom' ? 'EMOM' : 'HIIT';
      const headerTitle = item.blockTitle.toLowerCase().startsWith('block ')
        ? item.blockTitle
        : `Block ${item.blockIndex + 1} · ${item.blockTitle}`;
      htmlParts.push(`
        <li class="player-queue-block-header" data-block-type="${escapeHtml(item.blockType)}">
          <span class="player-queue-block-header__left">
            <span class="badge ${badgeCls}">${badgeText}</span>
            <span class="player-queue-block-header__title">${escapeHtml(headerTitle)}</span>
          </span>
          <span class="player-queue-block-header__meta tabular-nums">${escapeHtml(item.blockMeta)}</span>
        </li>
      `);
    }

    const noteHtml = item.note
      ? `<span class="player-queue-item__note">${escapeHtml(item.note)}</span>`
      : '';

    htmlParts.push(`
      <li class="player-queue-list__entry">
        <button
          type="button"
          class="player-queue-item${item.isNext ? ' is-next' : ''}"
          data-action="jump-exercise"
          data-exercise-index="${item.stepIndex}"
          data-block-index="${item.blockIndex}">
          <span class="player-queue-item__num tabular-nums">${item.displayNum}</span>
          <span class="player-queue-item__body">
            <span class="player-queue-item__name">${escapeHtml(item.name)}</span>
            ${noteHtml}
          </span>
          <span class="player-queue-item__meta tabular-nums">${escapeHtml(item.meta)}</span>
        </button>
      </li>
    `);
  }

  listEl.innerHTML = htmlParts.join('');
}

function togglePlayerGlobalPause() {
  const engine = playerState.engine;
  if (!playerState.active || !engine) return;

  if (engine.phase !== 'paused') {
    engine.pause();
    totalTimer.pause();
    phaseTimer.pause();
  } else {
    engine.resume();
    totalTimer.resume();
    const blockType = engine.getCurrentBlockType();
    const isTimedBlock = blockType === 'amrap' || blockType === 'emom';
    if (engine.timing.autoFlow || isTimedBlock || engine.phase === 'rest') {
      if (phaseTimer.getRemainingMs() > 0) {
        phaseTimer.resume();
      } else if (engine.phaseDurationSec > 0) {
        phaseTimer.start(engine.phaseDurationSec);
      }
    }
  }

  renderPlayerState();
}

function applyTimingPreferenceChange(partial) {
  const persisted = store.setPlayerTiming(partial);
  syncTimingControlsUi(persisted);

  const engine = playerState.engine;
  if (!playerState.active || !engine) return;

  const res = engine.updateTiming(persisted);
  if (res.restartPhase) {
    if (engine.phase === 'paused') {
      phaseTimer.reset(res.durationSec || 0);
    } else if ((engine.timing.autoFlow || engine.phase === 'rest') && res.durationSec > 0) {
      phaseTimer.start(res.durationSec);
    } else {
      phaseTimer.reset(res.durationSec || 0);
    }
  }
  renderPlayerState();
}

function openPlayerSummary() {
  const engine = playerState.engine;
  if (!playerState.workout || !engine) return;

  totalTimer.pause();
  phaseTimer.stop();

  const { setsDone, setsTotal, exercisesDone, exercisesTotal } = engine.getProgress();
  const elapsedSec = Math.max(1, totalTimer.getElapsedSec());

  $('summary-workout-name').textContent = playerState.workout.title;
  $('summary-duration').textContent = formatTimer(elapsedSec);
  $('summary-sets').textContent = `${setsDone}/${setsTotal}`;
  $('summary-exercises').textContent = `${exercisesDone}/${exercisesTotal}`;

  const amrapSummary = engine.getAmrapSummary().filter((a) => a.rounds > 0);
  if (amrapSummary.length > 0) {
    const summaryText = amrapSummary
      .map((a) => `${a.blockTitle}: ${a.rounds} ${a.rounds === 1 ? 'Runde' : 'Runden'}`)
      .join(' · ');
    $('summary-note').value = `AMRAP: ${summaryText}`;
  } else {
    $('summary-note').value = '';
  }

  playerState.selectedEffort = 'good';
  document.querySelectorAll('#summary-effort-group .effort-btn').forEach((btn) => {
    const active = btn.dataset.effort === 'good';
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  playerState.summaryOpen = true;
  $('player-summary-overlay').hidden = false;
  audio.playComplete();
  $('btn-summary-save')?.focus();
}

function closePlayerSummaryAndResume() {
  const engine = playerState.engine;
  playerState.summaryOpen = false;
  $('player-summary-overlay').hidden = true;
  if (engine && engine.phase === 'complete') {
    engine.phase = 'paused';
    engine.pausedFromPhase = 'work';
  }
  if (engine && engine.phase !== 'paused') {
    totalTimer.resume();
  }
  renderPlayerState();
  $('btn-player-next')?.focus();
}

function saveCompletedWorkout() {
  const engine = playerState.engine;
  if (!playerState.workout || !engine) return;

  const { setsDone, setsTotal, exercisesDone, exercisesTotal } = engine.getProgress();
  const elapsedSec = Math.max(1, totalTimer.getElapsedSec());
  const note = $('summary-note').value.trim();

  try {
    store.addHistoryEntry({
      workoutId: playerState.workout.id,
      workoutTitle: playerState.workout.title,
      category: playerState.workout.category,
      completedAt: new Date().toISOString(),
      durationSec: elapsedSec,
      setsCompleted: setsDone,
      setsTotal,
      exercisesCompleted: exercisesDone,
      exercisesTotal,
      effort: playerState.selectedEffort,
      note,
    });

    stopPlayerResources();
    showToast('Training im Verlauf gespeichert!', 'success');
    navigateTo('history');
  } catch (err) {
    showToast(err?.message || 'Verlauf konnte nicht gespeichert werden.', 'error');
  }
}

// ============================================================================
// VIEW 5: Import & Digitalisieren (Text, Dateien, Backup)
// ============================================================================

function switchImportTab(tabName) {
  appState.importActiveTab = tabName;

  document.querySelectorAll('[data-import-tab]').forEach((btn) => {
    const active = btn.dataset.importTab === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  ['text', 'files', 'backup'].forEach((name) => {
    const panel = $(`panel-import-${name}`);
    if (panel) panel.hidden = name !== tabName;
  });

  if (tabName === 'backup') {
    updateBackupStatsText();
  }
}

function runTextImportPreview() {
  const raw = $('import-text-input').value;
  const previewContainer = $('import-text-preview');

  if (!raw.trim()) {
    appState.importParsedTextWorkout = null;
    setContainerState(previewContainer, 'empty');
    return;
  }

  const parsed = parseWorkoutText(raw, { source: 'keep' });
  if (!parsed || parsed.exercises.length === 0) {
    appState.importParsedTextWorkout = null;
    $('import-text-error-msg').textContent =
      'Es wurden keine Übungen erkannt. Schreibe z. B. „Liegestütze 3x15“ oder „Plank 3x45s“ in eigene Zeilen.';
    setContainerState(previewContainer, 'error');
    return;
  }

  appState.importParsedTextWorkout = parsed;

  $('import-preview-title').textContent = parsed.title;
  const catBadge = $('import-preview-category');
  catBadge.dataset.category = parsed.category;
  catBadge.textContent = CATEGORY_LABELS[parsed.category] || 'Sonstiges';

  const exWord = parsed.exercises.length === 1 ? 'Übung' : 'Übungen';
  $('import-preview-meta').textContent =
    `${parsed.exercises.length} ${exWord} · ca. ${parsed.durationMin} Min. · ${DIFFICULTY_LABELS[parsed.difficulty]}`;

  $('import-preview-exercises').innerHTML = parsed.exercises
    .map((ex) => {
      const restPart = ex.restSec > 0 ? ` · ${ex.restSec}s Pause` : '';
      const notePart = ex.note ? ` · ${ex.note}` : '';
      return `
        <li class="import-preview-ex">
          <span class="import-preview-ex__name">${escapeHtml(ex.name)}</span>
          <span class="import-preview-ex__meta tabular-nums">${escapeHtml(formatExercisePrescription(ex))}${escapeHtml(restPart)}${escapeHtml(notePart)}</span>
        </li>
      `;
    })
    .join('');

  setContainerState(previewContainer, 'ready');
}

function renderQueuedImportFiles() {
  const stateEl = $('import-files-state');
  const listEl = $('import-files-list');
  const summaryEl = $('import-files-summary');
  const confirmBtn = $('btn-import-files-confirm');

  const items = appState.importQueuedFiles;
  if (items.length === 0) {
    listEl.innerHTML = '';
    setContainerState(stateEl, 'empty');
    return;
  }

  const validCount = items.filter((item) => item.status !== 'error').length;
  summaryEl.textContent = `${validCount} bereit`;
  confirmBtn.disabled = validCount === 0;
  confirmBtn.textContent =
    validCount === 1 ? '1 Workout importieren' : `Alle ${validCount} importieren`;

  listEl.innerHTML = items
    .map((item, idx) => {
      let badgeClass = 'badge--success';
      let badgeText = 'Bereit';
      if (item.status === 'duplicate') {
        badgeClass = 'badge--warning';
        badgeText = 'Duplikat';
      } else if (item.status === 'error') {
        badgeClass = 'badge--danger';
        badgeText = 'Fehler';
      }

      const title = item.workout ? item.workout.title : item.sourceFilename;
      const meta = item.workout
        ? `${item.workout.exercises.length} Übungen · ca. ${item.workout.durationMin} Min. · ${SOURCE_LABELS[item.workout.source] || 'Google Drive'}`
        : item.errorMsg || 'Datei konnte nicht geparst werden';

      return `
        <div class="import-file-card" data-import-index="${idx}">
          <div class="import-file-card__info">
            <span class="import-file-card__title truncate">${escapeHtml(title)}</span>
            <span class="import-file-card__meta tabular-nums">${escapeHtml(meta)}</span>
          </div>
          <div class="import-file-card__right">
            <span class="badge ${badgeClass}">${badgeText}</span>
            <button type="button" class="icon-btn icon-btn--sm" data-action="remove-import-item" data-import-index="${idx}" aria-label="Aus Importliste entfernen">✕</button>
          </div>
        </div>
      `;
    })
    .join('');

  setContainerState(stateEl, 'ready');
}

async function handleImportedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const stateEl = $('import-files-state');
  setContainerState(stateEl, 'loading');

  let anyParsed = false;
  let lastError = '';

  for (const file of files) {
    try {
      const content = await file.text();
      const result = parseImportedFile(file.name, content);
      if (!result.workouts || result.workouts.length === 0) {
        appState.importQueuedFiles.push({
          workout: null,
          sourceFilename: file.name,
          status: 'error',
          errorMsg: 'Keine Workouts in dieser Datei gefunden.',
        });
      } else {
        anyParsed = true;
        for (const workout of result.workouts) {
          const isDup =
            store.hasDuplicateTitle(workout.title) ||
            appState.importQueuedFiles.some(
              (q) => q.workout && q.workout.title.toLowerCase() === workout.title.toLowerCase()
            );
          appState.importQueuedFiles.push({
            workout,
            sourceFilename: file.name,
            status: isDup ? 'duplicate' : 'ready',
          });
        }
      }
    } catch (err) {
      lastError = err?.message || 'Datei konnte nicht gelesen werden.';
      appState.importQueuedFiles.push({
        workout: null,
        sourceFilename: file.name,
        status: 'error',
        errorMsg: lastError,
      });
    }
  }

  if (appState.importQueuedFiles.length === 0 && !anyParsed) {
    $('import-files-error-msg').textContent =
      lastError || 'Bitte prüfe das Dateiformat (.txt, .md, .json oder .csv).';
    setContainerState(stateEl, 'error');
    return;
  }

  renderQueuedImportFiles();
}

function updateBackupStatsText() {
  const el = $('backup-stats-text');
  if (!el) return;
  const stats = store.getStats();
  const wWord = stats.libraryCount === 1 ? 'Workout' : 'Workouts';
  const hWord = stats.totalWorkouts === 1 ? 'Training' : 'Trainings';
  el.textContent = `Aktuell gespeichert: ${stats.libraryCount} ${wWord} · ${stats.totalWorkouts} ${hWord}`;
}

async function handleRestoreBackupFile(file) {
  if (!file) return;

  let parsed;
  try {
    const text = await file.text();
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    showToast('Ungültige JSON-Datei.', 'error');
    return;
  }

  const merge = Boolean($('restore-mode-merge')?.checked);
  if (!merge) {
    const confirmed = await openConfirmModal({
      title: 'Bestehende Daten ersetzen?',
      desc: 'Alle aktuell gespeicherten Workouts und der gesamte Trainingsverlauf werden durch das Backup ersetzt.',
      okText: 'Ersetzen',
      okVariant: 'danger',
    });
    if (!confirmed) return;
  }

  try {
    const res = store.restoreBackup(parsed, { merge });
    updateBackupStatsText();
    renderLibraryView();
    showToast(
      `Wiederhergestellt: ${res.workoutsAdded} neu, ${res.workoutsUpdated} aktualisiert, ${res.historyAdded} Trainings`,
      'success',
      4200
    );
  } catch (err) {
    showToast(err?.message || 'Backup konnte nicht wiederhergestellt werden.', 'error');
  }
}

// ============================================================================
// VIEW 6: Verlauf & Statistik (History)
// ============================================================================

function renderHistoryView() {
  const stateContainer = $('history-state-container');
  const chartEl = $('history-chart-7d');
  const listEl = $('history-list');

  try {
    const stats = store.getStats();
    const history = store.getHistory();

    $('kpi-total-workouts').textContent = String(stats.totalWorkouts);
    $('kpi-week-workouts').textContent = String(stats.last7DaysWorkouts);
    $('kpi-total-time').textContent = formatTotalMinutes(stats.totalMinutes);
    $('kpi-streak').textContent =
      stats.streakDays === 1 ? '1 Tag' : `${stats.streakDays} Tage`;

    const wWord = stats.last7DaysWorkouts === 1 ? 'Workout' : 'Workouts';
    $('chart-7d-summary').textContent =
      `${stats.last7DaysWorkouts} ${wWord} · ${stats.last7DaysMinutes} Min.`;

    chartEl.innerHTML = stats.daily7Days
      .map((day) => {
        const classes = ['chart-bar-col'];
        if (day.isToday) classes.push('is-today');
        if (day.minutes === 0) classes.push('is-empty');

        const ariaDay = day.isToday ? 'Heute' : day.weekdayLabel;
        const valText = day.minutes > 0 ? `${day.minutes}m` : '';
        return `
          <div class="${classes.join(' ')}" role="listitem" aria-label="${escapeHtml(ariaDay)}: ${escapeHtml(day.minutes)} Minuten">
            <span class="chart-bar-val tabular-nums">${escapeHtml(valText)}</span>
            <div class="chart-bar-track">
              <div class="chart-bar-fill" style="--bar-pct: ${day.pct}%;"></div>
            </div>
            <span class="chart-bar-label">${escapeHtml(day.weekdayLabel)}</span>
          </div>
        `;
      })
      .join('');

    const countText = history.length === 1 ? '1 Eintrag' : `${history.length} Einträge`;
    $('history-count-label').textContent = countText;

    if (history.length === 0) {
      listEl.innerHTML = '';
      setContainerState(stateContainer, 'empty');
      return;
    }

    listEl.innerHTML = history
      .map((entry) => {
        const effort = EFFORT_META[entry.effort] || EFFORT_META.good;
        const noteHtml = entry.note
          ? `<p class="history-item__note">${escapeHtml(entry.note)}</p>`
          : '';
        return `
          <li class="history-item" data-history-id="${escapeHtml(entry.id)}">
            <div class="history-item__body">
              <span class="history-item__title">${escapeHtml(entry.workoutTitle)}</span>
              <div class="history-item__meta tabular-nums">
                <span>${escapeHtml(formatDateTimeDe(entry.completedAt))}</span>
                <span>${escapeHtml(entry.durationMin)} Min.</span>
                <span>${escapeHtml(entry.setsCompleted)}/${escapeHtml(entry.setsTotal)} Sätze</span>
                <span class="badge ${effort.badgeClass}">${escapeHtml(effort.label)}</span>
              </div>
              ${noteHtml}
            </div>
            <button
              type="button"
              class="icon-btn icon-btn--sm history-item__delete"
              data-action="delete-history"
              data-history-id="${escapeHtml(entry.id)}"
              aria-label="Trainingseintrag löschen">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
              </svg>
            </button>
          </li>
        `;
      })
      .join('');

    setContainerState(stateContainer, 'ready');
  } catch (err) {
    $('history-error-message').textContent =
      err?.message || 'Fehler beim Lesen der Verlaufsdaten.';
    setContainerState(stateContainer, 'error');
  }
}

// ============================================================================
// Event Wiring
// ============================================================================

function bindGlobalEvents() {
  // Brand & Top/FAB Actions
  $('btn-brand-home')?.addEventListener('click', () => navigateTo('workouts'));
  $('btn-header-new')?.addEventListener('click', () =>
    openWorkoutEditor({ returnView: appState.activeView })
  );
  $('fab-new-workout')?.addEventListener('click', () =>
    openWorkoutEditor({ returnView: 'workouts' })
  );

  // Theme Toggle
  $('btn-theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  });

  // Bottom Navigation
  document.querySelectorAll('#bottom-nav [data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.nav);
    });
  });

  // Online / Offline Badge
  window.addEventListener('online', updateOnlineBadge);
  window.addEventListener('offline', updateOnlineBadge);

  // Confirm Modal Buttons & Backdrop
  $('btn-confirm-cancel')?.addEventListener('click', () => closeConfirmModal(false));
  $('btn-confirm-ok')?.addEventListener('click', () => closeConfirmModal(true));
  $('confirm-modal')?.addEventListener('click', (e) => {
    if (e.target === $('confirm-modal')) closeConfirmModal(false);
  });

  // Global Escape handler for Modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const confirmModal = $('confirm-modal');
    if (confirmModal && !confirmModal.hidden) {
      e.preventDefault();
      closeConfirmModal(false);
      return;
    }
    if (playerState.summaryOpen) {
      e.preventDefault();
      closePlayerSummaryAndResume();
    }
  });
}

function bindLibraryEvents() {
  const searchInput = $('search-workouts');
  const clearBtn = $('btn-clear-search');

  searchInput?.addEventListener('input', () => {
    appState.searchQuery = searchInput.value;
    if (clearBtn) clearBtn.hidden = searchInput.value.length === 0;
    renderLibraryView();
  });

  clearBtn?.addEventListener('click', () => {
    searchInput.value = '';
    appState.searchQuery = '';
    clearBtn.hidden = true;
    renderLibraryView();
    searchInput.focus();
  });

  $('category-chips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-category]');
    if (!chip) return;
    appState.categoryFilter = chip.dataset.category;
    document.querySelectorAll('#category-chips .chip').forEach((btn) => {
      const active = btn === chip;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    renderLibraryView();
  });

  $('sort-workouts')?.addEventListener('change', (e) => {
    appState.sortBy = e.target.value;
    renderLibraryView();
  });

  // Empty & Error State buttons
  $('btn-empty-new')?.addEventListener('click', () => openWorkoutEditor({ returnView: 'workouts' }));
  $('btn-empty-import')?.addEventListener('click', () => navigateTo('import'));
  $('btn-empty-reset-filters')?.addEventListener('click', resetLibraryFilters);
  $('btn-workouts-retry')?.addEventListener('click', () => loadAppData());

  // Card Delegation (click & keyboard)
  const workoutsList = $('workouts-list');
  workoutsList?.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const id = actionBtn.dataset.workoutId;
      if (actionBtn.dataset.action === 'toggle-favorite') {
        const updated = store.toggleFavorite(id);
        if (updated) {
          renderLibraryView();
          showToast(
            updated.favorite ? 'Zu Favoriten hinzugefügt' : 'Aus Favoriten entfernt',
            'info',
            1800
          );
        }
      } else if (actionBtn.dataset.action === 'start-workout') {
        startWorkoutPlayer(id);
      }
      return;
    }

    const card = e.target.closest('.workout-card[data-workout-id]');
    if (card) {
      openWorkoutDetail(card.dataset.workoutId);
    }
  });

  workoutsList?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('button')) return;
    const card = e.target.closest('.workout-card[data-workout-id]');
    if (!card) return;
    e.preventDefault();
    openWorkoutDetail(card.dataset.workoutId);
  });
}

function bindDetailEvents() {
  $('btn-detail-back')?.addEventListener('click', () => navigateTo('workouts'));

  $('btn-detail-favorite')?.addEventListener('click', () => {
    if (!appState.activeDetailWorkoutId) return;
    const updated = store.toggleFavorite(appState.activeDetailWorkoutId);
    if (!updated) return;
    const btn = $('btn-detail-favorite');
    btn.classList.toggle('is-favorite', updated.favorite);
    btn.setAttribute('aria-pressed', String(updated.favorite));
    showToast(updated.favorite ? 'Als Favorit markiert' : 'Aus Favoriten entfernt', 'info', 1800);
  });

  $('btn-detail-start')?.addEventListener('click', () => {
    if (appState.activeDetailWorkoutId) {
      startWorkoutPlayer(appState.activeDetailWorkoutId);
    }
  });

  $('btn-detail-edit')?.addEventListener('click', () => {
    const w = store.getWorkoutById(appState.activeDetailWorkoutId);
    if (w) openWorkoutEditor({ workout: w, returnView: 'detail' });
  });

  $('btn-detail-duplicate')?.addEventListener('click', () => {
    const copy = store.duplicateWorkout(appState.activeDetailWorkoutId);
    if (copy) {
      showToast('Workout dupliziert', 'success');
      openWorkoutDetail(copy.id);
    }
  });

  $('btn-detail-export')?.addEventListener('click', () => {
    const w = store.getWorkoutById(appState.activeDetailWorkoutId);
    if (!w) return;
    const md = exportWorkoutToMarkdown(w);
    const filename = `${slugifyFilename(w.title)}.md`;
    downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
    showToast(`Exportiert als ${filename}`, 'success');
  });

  $('btn-detail-delete')?.addEventListener('click', async () => {
    const w = store.getWorkoutById(appState.activeDetailWorkoutId);
    if (!w) return;
    const confirmed = await openConfirmModal({
      title: 'Workout löschen?',
      desc: `„${w.title}“ wird dauerhaft aus deiner Bibliothek entfernt.`,
      okText: 'Löschen',
      okVariant: 'danger',
    });
    if (!confirmed) return;

    store.deleteWorkout(w.id);
    appState.activeDetailWorkoutId = null;
    showToast('Workout gelöscht', 'info');
    navigateTo('workouts');
  });
}

function bindEditorEvents() {
  const goBackFromEditor = () => {
    if (appState.editorReturnView === 'detail' && appState.activeDetailWorkoutId) {
      openWorkoutDetail(appState.activeDetailWorkoutId);
    } else if (appState.editorReturnView === 'import') {
      navigateTo('import');
    } else {
      navigateTo('workouts');
    }
  };

  $('btn-editor-back')?.addEventListener('click', goBackFromEditor);
  $('btn-editor-cancel')?.addEventListener('click', goBackFromEditor);
  $('workout-editor-form')?.addEventListener('submit', handleEditorSubmit);

  $('editor-title')?.addEventListener('input', () => {
    if ($('editor-title').value.trim()) {
      $('editor-title').removeAttribute('aria-invalid');
      $('editor-title-error').hidden = true;
    }
  });

  $('editor-duration')?.addEventListener('input', () => {
    appState.editorDurationTouched = true;
  });

  $('btn-add-block-amrap')?.addEventListener('click', () => {
    syncEditorBlocksFromDom();
    const blockNum = appState.editorBlocks.length + 1;
    const newBlock = createBlock({
      type: 'amrap',
      title: blockNum === 1 ? 'Warmup AMRAP' : `AMRAP Block ${blockNum}`,
      durationMin: 10,
      restAfterBlockSec: 60,
      exercises: [makeBlankEditorExercise('reps')],
    });
    newBlock.exercises[0].name = '';
    appState.editorBlocks.push(newBlock);
    renderEditorBlocks();

    const titles = document.querySelectorAll('#editor-blocks-list [data-block-field="title"]');
    titles[titles.length - 1]?.focus();
  });

  $('btn-add-block-emom')?.addEventListener('click', () => {
    syncEditorBlocksFromDom();
    const blockNum = appState.editorBlocks.length + 1;
    const newBlock = createBlock({
      type: 'emom',
      title: `EMOM ${blockNum}`,
      durationMin: 2,
      restAfterBlockSec: 60,
      exercises: [makeBlankEditorExercise('reps')],
    });
    newBlock.exercises[0].name = '';
    appState.editorBlocks.push(newBlock);
    renderEditorBlocks();

    const titles = document.querySelectorAll('#editor-blocks-list [data-block-field="title"]');
    titles[titles.length - 1]?.focus();
  });

  $('btn-add-block-hiit')?.addEventListener('click', () => {
    syncEditorBlocksFromDom();
    const blockNum = appState.editorBlocks.length + 1;
    const newBlock = createBlock({
      type: 'hiit',
      title: `Intervall Block ${blockNum}`,
      workSec: 45,
      restSec: 15,
      rounds: 1,
      restAfterBlockSec: 60,
      exercises: [makeBlankEditorExercise('time')],
    });
    newBlock.exercises[0].name = '';
    appState.editorBlocks.push(newBlock);
    renderEditorBlocks();

    const titles = document.querySelectorAll('#editor-blocks-list [data-block-field="title"]');
    titles[titles.length - 1]?.focus();
  });

  const blocksList = $('editor-blocks-list');
  blocksList?.addEventListener('click', (e) => {
    // 1. Block type switch (AMRAP <-> EMOM <-> HIIT)
    const blockTypeBtn = e.target.closest('[data-block-field="type"]');
    if (blockTypeBtn) {
      const card = blockTypeBtn.closest('.editor-block-card');
      if (!card) return;
      const bIdx = Number.parseInt(card.dataset.blockIndex, 10);
      const rawVal = blockTypeBtn.dataset.value;
      const nextType = rawVal === 'amrap' ? 'amrap' : rawVal === 'emom' ? 'emom' : 'hiit';
      syncEditorBlocksFromDom();
      const block = appState.editorBlocks[bIdx];
      if (!block || block.type === nextType) return;
      const prevType = block.type;
      // Preserve exercises if switching away from alternating EMOM
      if (prevType === 'emom' && Array.isArray(block.emomSlots) && block.emomSlots.length >= 2) {
        block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
        block.emomSlots = null;
      }
      block.type = nextType;
      if (nextType === 'amrap' && !block.durationMin) block.durationMin = 10;
      if (nextType === 'emom' && prevType === 'hiit') block.durationMin = 2;
      if (nextType === 'hiit' && block.workSec === 0) block.workSec = 45;
      renderEditorBlocks();
      return;
    }

    // 1b. EMOM mode toggle (single <-> alternating A/B)
    const emomModeBtn = e.target.closest('[data-block-field="emomMode"]');
    if (emomModeBtn) {
      const card = emomModeBtn.closest('.editor-block-card');
      if (!card) return;
      const bIdx = Number.parseInt(card.dataset.blockIndex, 10);
      const targetMode = emomModeBtn.dataset.value === 'alternating' ? 'alternating' : 'single';
      syncEditorBlocksFromDom();
      const block = appState.editorBlocks[bIdx];
      if (!block || block.type !== 'emom') return;

      const currentlyAlternating = Array.isArray(block.emomSlots) && block.emomSlots.length >= 2;
      if (targetMode === 'alternating' && !currentlyAlternating) {
        const slotAEx = block.exercises.length > 0 ? [...block.exercises] : [makeBlankEditorExercise('reps')];
        const slotBEx = [makeBlankEditorExercise('reps')];
        block.emomSlots = [
          { id: `slot-a-${Date.now()}`, label: 'Minute A', exercises: slotAEx },
          { id: `slot-b-${Date.now()}`, label: 'Minute B', exercises: slotBEx },
        ];
        block.exercises = block.emomSlots.flatMap((s) => s.exercises);
        renderEditorBlocks();
      } else if (targetMode === 'single' && currentlyAlternating) {
        block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
        block.emomSlots = null;
        renderEditorBlocks();
      }
      return;
    }

    // 2. Block-level actions (move-up, move-down, remove, add-exercise, add-slot-exercise)
    const blockActionBtn = e.target.closest('[data-block-action]');
    if (blockActionBtn) {
      const bIdx = Number.parseInt(blockActionBtn.dataset.blockIndex, 10);
      const action = blockActionBtn.dataset.blockAction;
      syncEditorBlocksFromDom();

      if (action === 'move-up' && bIdx > 0) {
        const [moved] = appState.editorBlocks.splice(bIdx, 1);
        appState.editorBlocks.splice(bIdx - 1, 0, moved);
        renderEditorBlocks();
      } else if (action === 'move-down' && bIdx < appState.editorBlocks.length - 1) {
        const [moved] = appState.editorBlocks.splice(bIdx, 1);
        appState.editorBlocks.splice(bIdx + 1, 0, moved);
        renderEditorBlocks();
      } else if (action === 'remove') {
        appState.editorBlocks.splice(bIdx, 1);
        renderEditorBlocks();
      } else if (action === 'add-slot-exercise' && appState.editorBlocks[bIdx]) {
        const sIdx = Number.parseInt(blockActionBtn.dataset.slotIndex, 10);
        const block = appState.editorBlocks[bIdx];
        const slot = block.emomSlots?.[sIdx];
        if (!slot) return;
        slot.exercises.push(makeBlankEditorExercise('reps'));
        block.exercises = block.emomSlots.flatMap((s) => s.exercises);
        renderEditorBlocks();

        const inputs = document.querySelectorAll(
          `.editor-block-card[data-block-index="${bIdx}"] .editor-emom-slot[data-slot-index="${sIdx}"] [data-field="name"]`
        );
        inputs[inputs.length - 1]?.focus();
      } else if (action === 'add-exercise' && appState.editorBlocks[bIdx]) {
        const block = appState.editorBlocks[bIdx];
        const defaultMode = block.type === 'hiit' && block.workSec > 0 ? 'time' : 'reps';
        const newEx = makeBlankEditorExercise(defaultMode);
        if (defaultMode === 'time' && block.workSec > 0) {
          newEx.target = block.workSec;
          newEx.restSec = block.restSec;
        }
        block.exercises.push(newEx);
        renderEditorBlocks();

        const inputs = document.querySelectorAll(
          `.editor-block-card[data-block-index="${bIdx}"] [data-field="name"]`
        );
        inputs[inputs.length - 1]?.focus();
      }
      return;
    }

    // 3. Exercise-level actions inside a block (or inside an EMOM slot)
    const exItem = e.target.closest('.editor-exercise-item');
    if (!exItem) return;
    const bIdx = Number.parseInt(exItem.dataset.blockIndex, 10);
    const eIdx = Number.parseInt(exItem.dataset.exerciseIndex, 10);
    const block = appState.editorBlocks[bIdx];
    if (!block) return;

    const hasSlot =
      exItem.dataset.slotIndex !== undefined &&
      Array.isArray(block.emomSlots) &&
      block.emomSlots.length >= 2;
    const sIdx = hasSlot ? Number.parseInt(exItem.dataset.slotIndex, 10) : -1;
    const targetList = hasSlot ? block.emomSlots[sIdx]?.exercises : block.exercises;
    if (!Array.isArray(targetList)) return;

    const modeBtn = e.target.closest('[data-field="mode"]');
    if (modeBtn) {
      syncEditorBlocksFromDom();
      const mode = modeBtn.dataset.mode === 'time' ? 'time' : 'reps';
      const ex = targetList[eIdx];
      if (!ex || ex.mode === mode) return;
      ex.mode = mode;
      if (mode === 'time' && ex.target <= 20) ex.target = 45;
      if (mode === 'reps' && ex.target >= 30) ex.target = 12;
      renderEditorBlocks();
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (!actionBtn) return;
    syncEditorBlocksFromDom();

    const action = actionBtn.dataset.action;
    if (action === 'move-up' && eIdx > 0) {
      const [moved] = targetList.splice(eIdx, 1);
      targetList.splice(eIdx - 1, 0, moved);
      if (hasSlot) block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
      renderEditorBlocks();
    } else if (action === 'move-down' && eIdx < targetList.length - 1) {
      const [moved] = targetList.splice(eIdx, 1);
      targetList.splice(eIdx + 1, 0, moved);
      if (hasSlot) block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
      renderEditorBlocks();
    } else if (action === 'remove') {
      targetList.splice(eIdx, 1);
      if (hasSlot) block.exercises = block.emomSlots.flatMap((s) => s.exercises || []);
      renderEditorBlocks();
    }
  });

  blocksList?.addEventListener('input', (e) => {
    if (
      e.target.matches(
        '[data-block-field="durationMin"], [data-block-field="workSec"], [data-block-field="restSec"], [data-block-field="rounds"], [data-block-field="restAfterBlockSec"], [data-field="sets"], [data-field="target"], [data-field="restSec"]'
      )
    ) {
      syncEditorBlocksFromDom();
      maybeUpdateEstimatedDuration();
    }
  });
}

function bindPlayerEvents() {
  $('btn-player-exit')?.addEventListener('click', async () => {
    const confirmed = await openConfirmModal({
      title: 'Workout vorzeitig beenden?',
      desc: 'Dein aktueller Fortschritt in dieser Einheit geht verloren, wenn du jetzt abbrichst.',
      okText: 'Beenden',
      okVariant: 'danger',
    });
    if (!confirmed) return;
    stopPlayerResources();
    navigateTo('workouts');
  });

  $('btn-player-audio')?.addEventListener('click', () => {
    const next = !audio.isEnabled();
    audio.setEnabled(next);
    store.setAudioEnabled(next);
    updatePlayerAudioButton();
    if (next) audio.playTick();
  });

  // Auto-Flow Toggle
  $('btn-player-autoflow')?.addEventListener('click', () => {
    const current = store.getPlayerTiming();
    const nextAutoFlow = !current.autoFlow;
    applyTimingPreferenceChange({ autoFlow: nextAutoFlow });
    showToast(
      nextAutoFlow ? 'Auto-Ablauf aktiviert' : 'Manueller Modus aktiviert',
      'info',
      1800
    );
  });

  // Collapsible Timing Panel Toggle
  $('btn-player-timing-toggle')?.addEventListener('click', () => {
    setTimingPanelOpen(!playerState.timingPanelOpen);
  });

  // Timing Preset Chips
  $('player-timing-presets')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-preset]');
    if (!chip) return;
    const preset = chip.dataset.preset;
    if (preset === 'exercise') {
      applyTimingPreferenceChange({ preset: 'exercise' });
    } else {
      const workSec = Number.parseInt(chip.dataset.work, 10) || 45;
      const restSec = Number.parseInt(chip.dataset.rest, 10) || 15;
      applyTimingPreferenceChange({ preset, workSec, restSec });
    }
  });

  // Custom Timing Inputs (Work / Rest -> switches preset to 'custom'; Prep keeps preset)
  const onCustomWorkRestChange = () => {
    const workVal = Number.parseInt($('player-custom-work')?.value, 10);
    const restVal = Number.parseInt($('player-custom-rest')?.value, 10);
    if (!Number.isFinite(workVal) || !Number.isFinite(restVal)) return;
    applyTimingPreferenceChange({
      preset: 'custom',
      workSec: workVal,
      restSec: restVal,
    });
  };

  $('player-custom-work')?.addEventListener('change', onCustomWorkRestChange);
  $('player-custom-rest')?.addEventListener('change', onCustomWorkRestChange);

  $('player-custom-prep')?.addEventListener('change', () => {
    const prepVal = Number.parseInt($('player-custom-prep')?.value, 10);
    if (!Number.isFinite(prepVal)) return;
    applyTimingPreferenceChange({ prepSec: prepVal });
  });

  // Interactive Set Progress Tiles
  $('player-sets-grid')?.addEventListener('click', (e) => {
    const pill = e.target.closest('.set-pill[data-set-index]');
    if (!pill || !playerState.engine) return;
    const setIdx = Number.parseInt(pill.dataset.setIndex, 10);
    const transition = playerState.engine.handleSetTap(setIdx);
    if (transition.event === 'set-toggled') {
      renderPlayerState();
    } else if (transition.event !== 'noop') {
      applyPlayerTransition(transition);
    }
  });

  // Contextual Rest Actions (+15s & Skip)
  $('btn-rest-add')?.addEventListener('click', () => {
    if (!playerState.engine || playerState.engine.getEffectivePhase() !== 'rest') return;
    playerState.engine.addRestSeconds(15);
    phaseTimer.addSeconds(15);
    $('player-interval-display').textContent = formatTimer(phaseTimer.getRemainingSec());
  });

  $('btn-rest-skip')?.addEventListener('click', () => {
    if (!playerState.engine) return;
    const transition = playerState.engine.skipRest();
    if (transition.event !== 'noop') {
      applyPlayerTransition(transition);
    }
  });

  // Manual Mode Interval Timer Actions (visible only when Auto-Flow is OFF on time exercises)
  $('btn-interval-toggle')?.addEventListener('click', () => {
    const engine = playerState.engine;
    const ex = engine?.getCurrentExercise();
    if (!engine || !ex || ex.mode !== 'time' || engine.timing.autoFlow) return;

    if (phaseTimer.isRunning()) {
      phaseTimer.pause();
    } else {
      if (engine.phase === 'paused') {
        engine.resume();
        totalTimer.resume();
      }
      if (phaseTimer.getRemainingMs() > 0 && phaseTimer.getRemainingSec() < ex.target) {
        phaseTimer.resume();
      } else {
        phaseTimer.start(ex.target);
        audio.playGo();
      }
    }
    renderPlayerState();
  });

  $('btn-interval-reset')?.addEventListener('click', () => {
    const engine = playerState.engine;
    const ex = engine?.getCurrentExercise();
    if (!engine || !ex || ex.mode !== 'time' || engine.timing.autoFlow) return;
    phaseTimer.reset(ex.target);
    renderPlayerState();
  });

  // EMOM "Fertig → Rest-Time" Toggle
  $('btn-emom-done')?.addEventListener('click', () => {
    if (!playerState.engine || playerState.engine.getCurrentBlockType() !== 'emom') return;
    const nowDone = playerState.engine.toggleEmomMinuteDone();
    if (nowDone) {
      audio.playSetDone();
    }
    renderPlayerState();
  });

  // AMRAP Round Counter (+1 / -1)
  $('btn-amrap-add-round')?.addEventListener('click', () => {
    if (!playerState.engine || playerState.engine.getCurrentBlockType() !== 'amrap') return;
    playerState.engine.addAmrapRound(1);
    audio.playSetDone();
    renderPlayerState();
  });

  $('btn-amrap-sub-round')?.addEventListener('click', () => {
    if (!playerState.engine || playerState.engine.getCurrentBlockType() !== 'amrap') return;
    const prev = playerState.engine.getCurrentStep()?.amrapRounds || 0;
    if (prev <= 0) return;
    playerState.engine.addAmrapRound(-1);
    audio.playTick();
    renderPlayerState();
  });

  // Upcoming Exercises / Blocks Queue: jump directly to clicked step
  $('player-queue-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="jump-exercise"]');
    if (!btn || !playerState.engine) return;
    const idx = Number.parseInt(btn.dataset.exerciseIndex, 10);
    const transition = playerState.engine.jumpToStep(idx);
    if (transition.event !== 'noop') {
      applyPlayerTransition(transition);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  // Bottom Control Dock: Prev / Pause-Weiter / Skip-Finish
  $('btn-player-prev')?.addEventListener('click', () => {
    if (!playerState.engine) return;
    const transition = playerState.engine.goToPrevExercise();
    if (transition.event !== 'noop') {
      applyPlayerTransition(transition);
    }
  });

  $('btn-player-pause')?.addEventListener('click', togglePlayerGlobalPause);

  $('btn-player-next')?.addEventListener('click', () => {
    if (!playerState.engine) return;
    const transition = playerState.engine.goToNextExercise();
    applyPlayerTransition(transition);
  });

  // Summary Overlay Events
  $('summary-effort-group')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.effort-btn[data-effort]');
    if (!btn) return;
    playerState.selectedEffort = btn.dataset.effort;
    document.querySelectorAll('#summary-effort-group .effort-btn').forEach((el) => {
      const active = el === btn;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-pressed', String(active));
    });
  });

  $('btn-summary-save')?.addEventListener('click', saveCompletedWorkout);

  $('btn-summary-discard')?.addEventListener('click', () => {
    stopPlayerResources();
    showToast('Workout beendet (nicht protokolliert)', 'info');
    navigateTo('workouts');
  });

  $('player-summary-overlay')?.addEventListener('click', (e) => {
    if (e.target === $('player-summary-overlay')) {
      closePlayerSummaryAndResume();
    }
  });
}

function bindImportEvents() {
  document.querySelectorAll('[data-import-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => switchImportTab(tabBtn.dataset.importTab));
  });

  // Tab 1: Text / Google Notizen
  $('import-text-input')?.addEventListener('input', () => {
    window.clearTimeout(textParseDebounceId);
    textParseDebounceId = window.setTimeout(runTextImportPreview, 180);
  });

  $('btn-import-sample')?.addEventListener('click', () => {
    $('import-text-input').value = SAMPLE_KEEP_NOTE;
    runTextImportPreview();
  });

  $('btn-import-clear')?.addEventListener('click', () => {
    $('import-text-input').value = '';
    appState.importParsedTextWorkout = null;
    setContainerState($('import-text-preview'), 'empty');
    $('import-text-input')?.focus();
  });

  $('btn-import-parse')?.addEventListener('click', runTextImportPreview);

  $('btn-import-edit-text')?.addEventListener('click', () => {
    if (!appState.importParsedTextWorkout) return;
    openWorkoutEditor({
      workout: appState.importParsedTextWorkout,
      isNewFromDraft: true,
      returnView: 'import',
    });
  });

  $('btn-import-save-text')?.addEventListener('click', () => {
    if (!appState.importParsedTextWorkout) return;
    try {
      const saved = store.saveWorkout({
        ...appState.importParsedTextWorkout,
        id: undefined,
      });
      $('import-text-input').value = '';
      appState.importParsedTextWorkout = null;
      setContainerState($('import-text-preview'), 'empty');
      showToast(`„${saved.title}“ gespeichert!`, 'success');
      openWorkoutDetail(saved.id);
    } catch (err) {
      showToast(err?.message || 'Speichern fehlgeschlagen.', 'error');
    }
  });

  // Tab 2: Files (Google Drive / Keep)
  const dropzone = $('import-dropzone');
  const fileInput = $('import-file-input');

  fileInput?.addEventListener('change', async (e) => {
    await handleImportedFiles(e.target.files);
    fileInput.value = '';
  });

  if (dropzone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    });

    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    });

    dropzone.addEventListener('drop', async (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        await handleImportedFiles(files);
      }
    });
  }

  $('import-files-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="remove-import-item"]');
    if (!btn) return;
    const idx = Number.parseInt(btn.dataset.importIndex, 10);
    if (idx >= 0 && idx < appState.importQueuedFiles.length) {
      appState.importQueuedFiles.splice(idx, 1);
      renderQueuedImportFiles();
    }
  });

  $('btn-import-files-clear')?.addEventListener('click', () => {
    appState.importQueuedFiles = [];
    renderQueuedImportFiles();
  });

  $('btn-import-files-confirm')?.addEventListener('click', () => {
    const toImport = appState.importQueuedFiles
      .filter((item) => item.status !== 'error' && item.workout)
      .map((item) => item.workout);

    if (toImport.length === 0) return;

    try {
      const added = store.importWorkouts(toImport);
      appState.importQueuedFiles = [];
      renderQueuedImportFiles();
      const label = added.length === 1 ? '1 Workout importiert!' : `${added.length} Workouts importiert!`;
      showToast(label, 'success');
      navigateTo('workouts');
    } catch (err) {
      showToast(err?.message || 'Import fehlgeschlagen.', 'error');
    }
  });

  // Tab 3: Backup & Export
  $('btn-export-json')?.addEventListener('click', () => {
    const backup = store.exportBackup();
    const json = exportBackupJson(backup);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `workouthub-backup-${dateStamp}.json`;
    downloadTextFile(filename, json, 'application/json;charset=utf-8');
    showToast(`Backup gespeichert (${filename})`, 'success');
  });

  $('btn-export-md')?.addEventListener('click', () => {
    const md = exportAllToMarkdown(store.getWorkouts());
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `workouthub-workouts-${dateStamp}.md`;
    downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
    showToast(`Markdown exportiert (${filename})`, 'success');
  });

  $('restore-backup-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleRestoreBackupFile(file);
    }
    e.target.value = '';
  });
}

function bindHistoryEvents() {
  $('btn-history-go-workouts')?.addEventListener('click', () => navigateTo('workouts'));
  $('btn-history-retry')?.addEventListener('click', () => loadAppData());

  $('history-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action="delete-history"]');
    if (!btn) return;
    const id = btn.dataset.historyId;

    const confirmed = await openConfirmModal({
      title: 'Trainingseintrag löschen?',
      desc: 'Dieser Eintrag wird dauerhaft aus deinem Verlauf und deinen Statistiken entfernt.',
      okText: 'Löschen',
      okVariant: 'danger',
    });
    if (!confirmed) return;

    store.deleteHistoryEntry(id);
    renderHistoryView();
    showToast('Eintrag gelöscht', 'info');
  });
}

// ============================================================================
// Bootstrap
// ============================================================================

function loadAppData() {
  setContainerState($('workouts-state-container'), 'loading');
  setContainerState($('history-state-container'), 'loading');

  try {
    store.load();
    initTheme();
    audio.setEnabled(store.getAudioEnabled());
    updatePlayerAudioButton();
    syncTimingControlsUi(store.getPlayerTiming());
    renderLibraryView();
    renderHistoryView();
    updateBackupStatsText();
  } catch (err) {
    const msg = err?.message || 'Beim Laden der Daten ist ein Fehler aufgetreten.';
    $('workouts-error-message').textContent = msg;
    $('history-error-message').textContent = msg;
    setContainerState($('workouts-state-container'), 'error');
    setContainerState($('history-state-container'), 'error');
  }
}

function init() {
  initPlayerTimers();
  bindGlobalEvents();
  bindLibraryEvents();
  bindDetailEvents();
  bindEditorEvents();
  bindPlayerEvents();
  bindImportEvents();
  bindHistoryEvents();
  updateOnlineBadge();
  initPwa();
  loadAppData();
  audio.preloadWhistle();
}

init();
