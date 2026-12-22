# WorkoutHub — UI-Contract (Handover für `fullstack-engineer`)

Dieses Dokument definiert alle DOM-IDs, `data-*`-Attribute, CSS-Klassen, State-Mechanismen und erwarteten HTML-Templates für dynamisch gerenderte Elemente. `index.html` und `css/*.css` sind vollständig auf diesen Vertrag abgestimmt.

---

## 1. App Shell, Navigation & Theme

### Theme-Steuerung
- Element: `document.documentElement` (`<html>`)
- Attribut: `data-theme="light"` (Standard) oder `data-theme="dark"`
- Toggle-Button: `#btn-theme-toggle`
  - Bei Dark Mode: `aria-pressed="true"`, `aria-label="Helles Design aktivieren"`
  - Bei Light Mode: `aria-pressed="false"`, `aria-label="Dunkles Design umschalten"`
  - Optional `<meta name="theme-color">` aktualisieren (`#2563eb` Light / `#0b1120` Dark).

### View-Umschaltung
- Container: `#app-shell`
- Attribut: `data-active-view="workouts" | "detail" | "editor" | "player" | "import" | "history"`
  - **Wichtig:** CSS nutzt `data-active-view` automatisch für:
    - `workouts`: zeigt `#fab-new-workout`
    - `editor`: blendet `#bottom-nav` aus (damit der Sticky-Footer frei liegt)
    - `player`: Fullscreen-Modus (blendet `#app-header`, `#bottom-nav`, `#install-banner` und `#fab-new-workout` aus)
- View-Panels: `<section id="view-{name}" class="view" data-view="{name}">`
  - Aktive View: `hidden = false`
  - Alle anderen Views: `hidden = true`
- Bottom-Navigation (`#bottom-nav`):
  - Buttons mit `[data-nav="workouts"]`, `[data-nav="import"]`, `[data-nav="history"]`
  - Aktiver Tab: Klasse `.is-active` und `aria-current="page"` (bei `detail` bleibt `workouts` aktiv markiert).

### Globale Shell-Elemente
| Element / ID | Zweck | Steuerung |
|---|---|---|
| `#btn-brand-home` | Klick auf Logo → zurück zu `workouts` | Click-Handler |
| `#btn-header-new` | `+ Neu` Button (Tablet/Desktop Header) | Öffnet `editor` (neu) |
| `#fab-new-workout` | Floating Action Button `+ Neu` (Mobile) | Öffnet `editor` (neu) |
| `#offline-badge` | Offline-Indikator | `hidden = navigator.onLine` |
| `#install-banner` | PWA Install-Banner | Initial `hidden`, bei `beforeinstallprompt` einblenden |
| `#btn-install-pwa` | Startet PWA-Install-Prompt | Click-Handler |
| `#btn-install-dismiss` | Schließt Banner (`hidden = true`) | Click-Handler |
| `#toast-container` | Toast-Meldungen (`aria-live="polite"`) | Dynamische `.toast`-Elemente |
| `#confirm-modal` | Bestätigungsdialog | `hidden = false` zum Öffnen; Titel `#confirm-modal-title`, Text `#confirm-modal-desc`, Buttons `#btn-confirm-cancel` & `#btn-confirm-ok` |

---

## 2. Einheitlicher State-Container-Mechanismus

Alle asynchronen oder datenabhängigen Bereiche nutzen `.state-container` mit `data-state`:

```html
<div id="workouts-state-container" class="state-container" data-state="loading">
  <div data-state-panel="loading">...</div>
  <div data-state-panel="empty">...</div>
  <div data-state-panel="error">...</div>
  <div data-state-panel="ready">...</div>
</div>
```

**Gültige Werte für `data-state`:**
- `"loading"` → zeigt Skeletons
- `"empty"` → zeigt Leerzustand
- `"error"` → zeigt Fehlerpanel
- `"ready"` → zeigt echte Daten

**Vorhandene State-Container:**
1. `#workouts-state-container` (`loading | empty | error | ready`)
2. `#history-state-container` (`loading | empty | error | ready`)
3. `#import-text-preview` (`empty | error | ready`)
4. `#import-files-state` (`loading | empty | error | ready`)

---

## 3. Datenmodell & erlaubte Enum-Werte

Die CSS-Farbcodierung (`.badge[data-category="..."]` etc.) erwartet exakt diese Keys:

- **Kategorien (`category`):**
  - `kraft` ("Kraft")
  - `hiit` ("HIIT")
  - `ausdauer` ("Ausdauer")
  - `mobility` ("Mobility")
  - `ganzkoerper` ("Ganzkörper")
  - `core` ("Core")
  - `sonstiges` ("Sonstiges")
- **Filter-Chips (`#category-chips button[data-category]`):** `all`, `favorites`, sowie die 7 Kategorien.
- **Schwierigkeit (`difficulty`):** `leicht` ("Leicht"), `mittel` ("Mittel"), `intensiv` ("Intensiv")
- **Quelle (`source`):** `manual` ("Manuell"), `keep` ("Google Notizen"), `drive` ("Google Drive")
- **Übungsmodus (`mode`):** `reps` (Wiederholungen) oder `time` (Sekunden)
- **Belastung im Player-Abschluss (`effort`):** `easy` ("Leicht"), `good` ("Genau richtig"), `hard` ("Intensiv")

---

## 4. Alle View-IDs & Kontrollen

### View 1: Bibliothek (`#view-workouts`)
- Summary: `#summary-total-workouts`, `#summary-week-workouts`
- Suche: `#search-workouts`, Clear-Button `#btn-clear-search` (`hidden` wenn Input leer)
- Filter-Chips: `#category-chips` → Buttons `.chip[data-category]` (aktiv: `.is-active` + `aria-pressed="true"`)
- Zähler & Sortierung: `#workouts-count-label`, `#sort-workouts` (`recent | updated | title | duration-asc | duration-desc`)
- Empty-State Anpassung (leer vs. 0 Suchtreffer):
  - `#workouts-empty-title`, `#workouts-empty-desc`
  - `#btn-empty-new`, `#btn-empty-import` (bei leerer Bibliothek zeigen)
  - `#btn-empty-reset-filters` (bei aktiven Filtern ohne Treffer `hidden = false`)
- Error-State: `#workouts-error-message`, `#btn-workouts-retry`
- Liste: `#workouts-list`

### View 2: Workout-Detail (`#view-detail`)
- Navigation/Fav: `#btn-detail-back`, `#btn-detail-favorite` (`.is-favorite` + `aria-pressed="true|false"`)
- Badges: `#detail-category` (`data-category`), `#detail-difficulty` (`data-difficulty`), `#detail-source`
- Kopf/Stats: `#detail-title`, `#detail-duration`, `#detail-exercise-count`, `#detail-last-done`
- Notizen: `#detail-notes-wrap` (`hidden` wenn leer), `#detail-notes`
- Aktionen: `#btn-detail-start`, `#btn-detail-edit`, `#btn-detail-duplicate`, `#btn-detail-export`, `#btn-detail-delete`
- Übungsliste: `#detail-exercises-list`

### View 3: Workout-Editor (`#view-editor`)
- Header: `#btn-editor-back`, `#editor-heading` ("Neues Workout" / "Workout bearbeiten")
- Formular: `#workout-editor-form`
- Felder: `#editor-workout-id` (hidden), `#editor-title` (+ Fehler `#editor-title-error`), `#editor-category`, `#editor-difficulty`, `#editor-duration`, `#editor-source`, `#editor-notes`
- Übungs-Builder: `#editor-exercises-count`, `#editor-exercises-empty` (`hidden` sobald >= 1 Übung), `#editor-exercises-list`, `#btn-editor-add-exercise`
- Footer: `#btn-editor-cancel`, `#btn-editor-save`

### View 4: Aktiver Workout-Player (`#view-player`, Tabata Auto-Flow)
- **Phasen-Steuerung am Container `#view-player`:**
  - `data-phase="prep" | "work" | "rest" | "paused"` — steuert automatisch alle Farben (Fokus-Karten-Rand, Phasen-Badge, Timer-Box, Fortschrittsbalken, prominente `Als Nächstes`-Karte bei `rest`/`prep`, zentraler CTA-Button):
    - `prep`: Blau — „MACH DICH BEREIT“ (Vorlauf-Countdown vor Start, Standard `5s`)
    - `work`: Rot — „LOS! · ÜBUNG“ (aktive Belastungsphase)
    - `rest`: Grün — „PAUSE“ (Pausen-Countdown + prominente Vorschau „Als Nächstes“)
    - `paused`: Slate (gestrichelter Rahmen) — „PAUSIERT“
  - `data-autoflow="true" | "false"` — kennzeichnet, ob der automatische Tabata-Durchlauf aktiv ist (Standard: `"true"`).
- **Header:** `#btn-player-exit`, `#player-workout-title`, `#player-total-timer`, `#btn-player-audio` (`aria-pressed="true|false"`)
- **Fortschritt:** `#player-progress-text` (z. B. `Übung 2 von 6`), `#player-sets-progress` (z. B. `4 / 18 Sätze`), `#player-progress-bar` (`aria-valuenow`), `#player-progress-fill` (`style.width = "${pct}%"`)
- **Timing-Leiste & Aufklapp-Panel:**
  - `#btn-player-autoflow` (`aria-pressed="true|false"`, `.is-active`) + Text `#player-autoflow-label` (`"Auto-Ablauf: AN"` / `"Auto-Ablauf: AUS"`)
  - `#btn-player-timing-toggle` (`aria-expanded="false|true"`, `aria-controls="player-timing-panel"`) + Text `#player-timing-summary` (z. B. `"Timing: Übungszeit"` oder `"Timing: 45s / 15s"`)
  - `#player-timing-panel` (`hidden` wenn zugeklappt):
    - `#player-timing-presets` → Preset-Chips `.chip[data-preset]` (`exercise`, `30-15`, `40-20`, `45-15`, `60-30`, `60-45`, `90-45`, jeweils mit `data-work` & `data-rest`; aktiv: `.is-active` + `aria-pressed="true"`)
    - Eigene Zeiten: `#player-custom-work` (Arbeit Sek.), `#player-custom-rest` (Pause Sek.), `#player-custom-prep` (Vorlauf Sek., Standard `5`)
- **Fokus-Karte (`.player-focus-card`):**
  - Kopf-Meta: `#player-phase-badge` (z. B. `MACH DICH BEREIT`, `LOS! · ÜBUNG`, `PAUSE`, `PAUSIERT`), `#player-ex-badge` (z. B. `Übung 2 / 6`)
  - Übungs-Info: `#player-ex-name`, `#player-ex-target` (z. B. `Satz 1 von 3 · Ziel: 12 Wdh.` oder `45 Sek.`), `#player-ex-note` (`hidden` wenn leer)
  - **Haupt-Timer-Box (`#player-interval-box`):** immer sichtbar im Auto-Ablauf (und bei `time`-Übungen im manuellen Modus; nur ausblenden wenn Auto-Ablauf `AUS` UND `reps`-Übung ohne aktive Pause):
    - `#player-interval-display` (riesiger Countdown `00:45`, `tabular-nums`)
    - `#player-interval-bar` (`style.width = "${pct}%"`)
    - `#player-phase-subtitle` (z. B. `Noch 12 Wdh. · Satz 2 von 3` oder `Als Nächstes: Liegestütze`)
    - `#player-rest-actions` (`hidden` außerhalb der `rest`-Phase): `#btn-rest-add` (`+15s`), `#btn-rest-skip` (`Pause überspringen`)
    - `#player-manual-interval-actions` (`hidden` wenn Auto-Ablauf `AN`; nur im manuellen Modus bei `time`-Übungen zeigen): `#btn-interval-toggle`, `#btn-interval-reset`
  - Satz-Kacheln: `#player-sets-grid`
- **Vorschau „Als Nächstes“ (`#player-up-next`):**
  - `#player-up-next-label` (`"Als Nächstes"` / `"Gleich startet"`), `#player-next-name`, `#player-next-target`
  - Wird durch CSS bei `data-phase="rest"` und `data-phase="prep"` automatisch groß & farblich hervorgehoben.
- **Weitere Übungen (`#player-queue-section`, direkt unter `#player-up-next`):**
  - Kopfzeile mit Titel „Weitere Übungen“ und Zähler-Badge `#player-queue-count` (z. B. `Noch 5 Übungen` / `Noch 1 Übung` / `Letzte Übung`)
  - Geordnete Liste `#player-queue-list` (`<ol>`) für alle verbleibenden Übungen ab `currentExerciseIndex + 1` bis zum Ende des Workouts (Klick auf `[data-action="jump-exercise"]` springt zur jeweiligen `data-exercise-index`-Übung; unmittelbar nächste Übung erhält `.is-next`)
  - Endspurt-Hinweis `#player-queue-empty` (`hidden = false`, wenn keine weiteren Übungen mehr folgen, sonst `hidden = true`; `#player-queue-list` entsprechend `hidden = true` oder leer)
- **Bottom-Steuerung (`.player-controls`):**
  - Links (Nebenaktion): `#btn-player-prev` (`← Zurück`)
  - Mitte (Haupt-CTA): `#btn-player-pause` (`Start` / `Pause` / `Weiter`, `aria-pressed="false|true"`)
  - Rechts (Nebenaktion): `#btn-player-next` + Label-Span `#player-next-btn-label` (`"Überspringen"` bzw. `"Abschließen"` beim letzten Schritt)
- **Abschluss-Overlay:** `#player-summary-overlay` (`hidden`), `#summary-workout-name`, `#summary-duration`, `#summary-sets`, `#summary-exercises`, `#summary-effort-group` (`.effort-btn[data-effort]`, aktiv: `.is-active` + `aria-pressed="true"`), `#summary-note`, `#btn-summary-save`, `#btn-summary-discard`

### View 5: Import & Digitalisieren (`#view-import`)
- Tabs: `#tab-import-text` (`data-import-tab="text"`), `#tab-import-files` (`files`), `#tab-import-backup` (`backup`)
  - Aktiver Tab: `.is-active` + `aria-selected="true"`; passendes Panel (`#panel-import-{tab}`) mit `hidden = false`, andere `hidden = true`.
- Tab 1 (Text): `#import-text-input`, `#btn-import-sample`, `#btn-import-clear`, `#btn-import-parse`, `#import-text-preview` (`data-state`), `#import-text-error-msg`, `#import-preview-title`, `#import-preview-category` (`data-category`), `#import-preview-meta`, `#import-preview-exercises`, `#btn-import-edit-text`, `#btn-import-save-text`.
- Tab 2 (Dateien): `#import-dropzone` (Drag-Klasse `.is-dragover`), `#import-file-input`, `#import-files-state` (`data-state`), `#import-files-error-msg`, `#import-files-summary`, `#import-files-list`, `#btn-import-files-clear`, `#btn-import-files-confirm`.
- Tab 3 (Backup): `#backup-stats-text`, `#btn-export-json`, `#btn-export-md`, `#restore-mode-merge` (Checkbox), `#restore-backup-input`.

### View 6: Verlauf & Statistik (`#view-history`)
- KPI-Karten: `#kpi-total-workouts`, `#kpi-week-workouts`, `#kpi-total-time`, `#kpi-streak`
- 7-Tage-Chart: `#chart-7d-summary`, `#history-chart-7d`
- Liste & States: `#history-count-label`, `#history-state-container` (`data-state`), `#btn-history-go-workouts`, `#history-error-message`, `#btn-history-retry`, `#history-list`

---

## 5. HTML-Templates für dynamisch gerenderte Elemente

### 5.1 Workout-Card (in `#workouts-list`)
```html
<article class="workout-card" role="listitem" data-workout-id="w-123" tabindex="0">
  <div class="workout-card__top">
    <div class="workout-card__badges">
      <span class="badge" data-category="kraft">Kraft</span>
      <span class="badge" data-difficulty="mittel">Mittel</span>
    </div>
    <button
      type="button"
      class="icon-btn icon-btn--sm icon-btn--favorite workout-card__fav is-favorite"
      data-action="toggle-favorite"
      data-workout-id="w-123"
      aria-label="Favorit umschalten"
      aria-pressed="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
      </svg>
    </button>
  </div>

  <h2 class="workout-card__title">Oberkörper Kraft A</h2>

  <div class="workout-card__meta tabular-nums">
    <span class="workout-card__meta-item">35 Min.</span>
    <span class="workout-card__meta-item">6 Übungen</span>
    <span class="workout-card__meta-item">Google Notizen</span>
  </div>

  <div class="workout-card__footer">
    <span class="workout-card__last truncate">Zuletzt: vor 2 Tagen</span>
    <button
      type="button"
      class="btn btn--primary workout-card__start"
      data-action="start-workout"
      data-workout-id="w-123">
      Starten
    </button>
  </div>
</article>
```
*(Hinweis: Klick auf Buttons mit `data-action` per `e.stopPropagation()` abfangen; Klick auf Karte oder `Enter` öffnet die Detailansicht.)*

### 5.2 Exercise-Row (in `#detail-exercises-list`)
```html
<li class="exercise-row">
  <span class="exercise-row__num tabular-nums">1</span>
  <div class="exercise-row__body">
    <span class="exercise-row__name">Liegestütze</span>
    <div class="exercise-row__meta tabular-nums">
      <span class="badge badge--primary">3 × 15 Wdh.</span>
      <span class="badge badge--neutral">Pause 60s</span>
    </div>
    <p class="exercise-row__note">Langsam absenken, Körper gerade halten</p>
  </div>
</li>
```
*(Bei `mode === "time"`: z. B. `3 × 45 Sek.`; `.exercise-row__note` weglassen wenn keine Notiz vorhanden.)*

### 5.3 Editor-Exercise-Item (in `#editor-exercises-list`)
```html
<div class="editor-exercise-item" data-exercise-index="0">
  <div class="editor-exercise-item__head">
    <span class="editor-ex-index tabular-nums">Übung 1</span>
    <div class="editor-exercise-item__controls">
      <button type="button" class="icon-btn icon-btn--sm" data-action="move-up" aria-label="Übung nach oben">↑</button>
      <button type="button" class="icon-btn icon-btn--sm" data-action="move-down" aria-label="Übung nach unten">↓</button>
      <button type="button" class="icon-btn icon-btn--sm" data-action="remove" aria-label="Übung entfernen">✕</button>
    </div>
  </div>

  <div class="field">
    <label class="field__label">Übungsname *</label>
    <input type="text" class="input" data-field="name" value="Liegestütze" placeholder="z. B. Kniebeugen" required>
  </div>

  <div class="segmented" role="group" aria-label="Übungsmodus">
    <button type="button" class="segmented__btn is-active" data-field="mode" data-mode="reps" aria-pressed="true">Wiederholungen</button>
    <button type="button" class="segmented__btn" data-field="mode" data-mode="time" aria-pressed="false">Zeit (Sek.)</button>
  </div>

  <div class="editor-exercise-item__nums">
    <div class="field">
      <label class="field__label">Sätze</label>
      <input type="number" class="input tabular-nums" data-field="sets" min="1" max="20" value="3" inputmode="numeric">
    </div>
    <div class="field">
      <label class="field__label" data-target-label>Wdh.</label>
      <input type="number" class="input tabular-nums" data-field="target" min="1" max="600" value="12" inputmode="numeric">
    </div>
    <div class="field">
      <label class="field__label">Pause (s)</label>
      <input type="number" class="input tabular-nums" data-field="restSec" min="0" max="600" value="60" inputmode="numeric">
    </div>
  </div>

  <div class="field">
    <label class="field__label">Notiz / Gewicht (optional)</label>
    <input type="text" class="input" data-field="note" value="" placeholder="z. B. 12 kg Kurzhantel">
  </div>
</div>
```

### 5.4 Player-Set-Pill (in `#player-sets-grid`)
```html
<button
  type="button"
  class="set-pill is-current"
  data-set-index="0"
  aria-pressed="false">
  <span class="set-pill__label">Satz 1</span>
  <span class="set-pill__value tabular-nums">
    <svg class="set-pill__check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
      <path d="M20 6 9 17l-5-5"/>
    </svg>
    <span>12 Wdh.</span>
  </span>
</button>
```
*(Zustände: offen = nur `.set-pill` + `aria-pressed="false"`; aktuell laufender Satz im Auto-Ablauf = `.set-pill.is-current` + `aria-pressed="false"`; erledigter Satz = `.set-pill.is-done` + `aria-pressed="true"`. Bei `mode === "time"` z. B. `45 Sek.`.)*

### 5.4b Player-Queue-Item (in `#player-queue-list`)
```html
<li class="player-queue-list__entry">
  <button
    type="button"
    class="player-queue-item is-next"
    data-action="jump-exercise"
    data-exercise-index="2">
    <span class="player-queue-item__num tabular-nums">3</span>
    <span class="player-queue-item__body">
      <span class="player-queue-item__name">Ausfallschritte im Wechsel</span>
      <span class="player-queue-item__note">8 pro Bein, sauberer Stand</span>
    </span>
    <span class="player-queue-item__meta tabular-nums">3 × 16 Wdh.</span>
  </button>
</li>
```
*(Hinweise: `.is-next` nur am ersten verbleibenden Item (`exerciseIndex === currentExerciseIndex + 1`); `.player-queue-item__note` weglassen wenn keine Notiz vorhanden. Bei `mode === "time"` bzw. aktivem Tabata-Preset in `.player-queue-item__meta` z. B. `45 Sek.` oder `3 × 45 Sek.` anzeigen.)*

### 5.5 Import-Preview-Exercise (in `#import-preview-exercises`) & File-Card (in `#import-files-list`)
**Text-Vorschau-Zeile:**
```html
<li class="import-preview-ex">
  <span class="import-preview-ex__name">Kniebeugen</span>
  <span class="import-preview-ex__meta tabular-nums">4 × 12 Wdh. · 60s Pause</span>
</li>
```

**Datei-Import-Karte:**
```html
<div class="import-file-card" data-import-index="0">
  <div class="import-file-card__info">
    <span class="import-file-card__title truncate">HIIT Zirkel.txt</span>
    <span class="import-file-card__meta tabular-nums">5 Übungen · ca. 20 Min. · Google Drive</span>
  </div>
  <div class="import-file-card__right">
    <span class="badge badge--success">Bereit</span>
    <button type="button" class="icon-btn icon-btn--sm" data-action="remove-import-item" data-import-index="0" aria-label="Aus Importliste entfernen">✕</button>
  </div>
</div>
```
*(Status-Badges: `.badge--success` "Bereit", `.badge--warning` "Duplikat", `.badge--danger` "Fehler".)*

### 5.6 7-Tage-Chart-Bar (in `#history-chart-7d`)
```html
<div class="chart-bar-col is-today" role="listitem" aria-label="Heute: 35 Minuten">
  <span class="chart-bar-val tabular-nums">35m</span>
  <div class="chart-bar-track">
    <div class="chart-bar-fill" style="--bar-pct: 78%;"></div>
  </div>
  <span class="chart-bar-label">Di</span>
</div>
```
*(Für Tage mit `0` Minuten: Klasse `.is-empty`, `--bar-pct: 0%`, `.chart-bar-val` leer oder `""`. Für heute: `.is-today`.)*

### 5.7 History-Item (in `#history-list`)
```html
<li class="history-item" data-history-id="h-1">
  <div class="history-item__body">
    <span class="history-item__title">Oberkörper Kraft A</span>
    <div class="history-item__meta tabular-nums">
      <span>22.12.2026 · 18:15</span>
      <span>34 Min.</span>
      <span>18/18 Sätze</span>
      <span class="badge badge--primary">Genau richtig</span>
    </div>
    <p class="history-item__note">Gutes Tempo, beim letzten Satz +2 Wdh.</p>
  </div>
  <button
    type="button"
    class="icon-btn icon-btn--sm history-item__delete"
    data-action="delete-history"
    data-history-id="h-1"
    aria-label="Trainingseintrag löschen">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
    </svg>
  </button>
</li>
```
*(Effort-Badge-Farben: `easy` → `.badge--success` "Leicht", `good` → `.badge--primary` "Genau richtig", `hard` → `.badge--warning` "Intensiv".)*

### 5.8 Toast (in `#toast-container`)
```html
<div class="toast toast--success">Workout gespeichert</div>
```
*(Varianten: `.toast` neutral/info, `.toast--success`, `.toast--error`. Nach ~3s automatisch entfernen.)*

---

## 6. Accessibility-Anforderungen für die Logik-Implementierung
- **Fokus-Management:** Nach View-Wechsel optional `window.scrollTo(0, 0)` und Fokus auf `#app-main` oder View-Überschrift setzen.
- **Modals (`#confirm-modal`, `#player-summary-overlay`):** Mit `Escape` schließbar, Fokus beim Öffnen in den Dialog setzen und beim Schließen zurückgeben.
- **Formular-Validierung (Editor):** Bei leerem Titel `aria-invalid="true"` auf `#editor-title`, Fehlermeldung in `#editor-title-error` (`hidden = false`) anzeigen und Feld fokussieren.
- **Zahlen & Timer:** Alle dynamischen Timer im Format `MM:SS` (bzw. `H:MM:SS` ab 60 Min.) rendern; `.tabular-nums` verhindert Springen der Ziffern.
- **Touch & Tastatur:** Alle interaktiven Karten (`.workout-card`) zusätzlich auf `Enter`/`Space` reagieren lassen.
