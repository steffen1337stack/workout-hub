/* ==========================================================================
   WorkoutHub — Drift-Free Date.now() Timers & Screen Wake Lock
   ========================================================================== */

export class ElapsedTimer {
  constructor({ onTick = () => {}, intervalMs = 250 } = {}) {
    this.onTick = onTick;
    this.intervalMs = intervalMs;
    this._accumulatedMs = 0;
    this._startedAt = null;
    this._timerId = null;
    this._lastReportedSec = -1;
  }

  start() {
    if (this._startedAt !== null) return;
    this._startedAt = Date.now();
    this._emit(true);
    this._timerId = setInterval(() => this._emit(false), this.intervalMs);
  }

  pause() {
    if (this._startedAt === null) return;
    this._accumulatedMs += Date.now() - this._startedAt;
    this._startedAt = null;
    this._clear();
    this._emit(true);
  }

  resume() {
    this.start();
  }

  reset() {
    this._clear();
    this._accumulatedMs = 0;
    this._startedAt = null;
    this._lastReportedSec = -1;
    this._emit(true);
  }

  isRunning() {
    return this._startedAt !== null;
  }

  getElapsedMs() {
    if (this._startedAt === null) return this._accumulatedMs;
    return this._accumulatedMs + (Date.now() - this._startedAt);
  }

  getElapsedSec() {
    return Math.floor(this.getElapsedMs() / 1000);
  }

  _emit(force) {
    const sec = this.getElapsedSec();
    if (force || sec !== this._lastReportedSec) {
      this._lastReportedSec = sec;
      this.onTick(sec);
    }
  }

  _clear() {
    if (this._timerId !== null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
  }
}

export class CountdownTimer {
  constructor({ onTick = () => {}, onComplete = () => {}, intervalMs = 150 } = {}) {
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.intervalMs = intervalMs;
    this._totalMs = 0;
    this._remainingMs = 0;
    this._endAt = null;
    this._timerId = null;
    this._lastSec = -1;
  }

  start(durationSec) {
    this._clear();
    const safeSec = Math.max(1, Math.round(Number(durationSec) || 1));
    this._totalMs = safeSec * 1000;
    this._remainingMs = this._totalMs;
    this._endAt = Date.now() + this._remainingMs;
    this._lastSec = -1;
    this._tick(true);
    this._timerId = setInterval(() => this._tick(false), this.intervalMs);
  }

  pause() {
    if (this._endAt === null) return;
    this._remainingMs = Math.max(0, this._endAt - Date.now());
    this._endAt = null;
    this._clear();
    this._emit(true);
  }

  resume() {
    if (this._endAt !== null || this._remainingMs <= 0) return;
    this._endAt = Date.now() + this._remainingMs;
    this._timerId = setInterval(() => this._tick(false), this.intervalMs);
    this._tick(true);
  }

  addSeconds(deltaSec) {
    const deltaMs = Math.round(Number(deltaSec) || 0) * 1000;
    if (deltaMs === 0) return;

    if (this._endAt !== null) {
      this._endAt += deltaMs;
      this._remainingMs = Math.max(0, this._endAt - Date.now());
    } else {
      this._remainingMs = Math.max(0, this._remainingMs + deltaMs);
    }
    this._totalMs = Math.max(this._totalMs, this._remainingMs);
    this._emit(true);
  }

  reset(durationSec) {
    this._clear();
    const safeSec = Math.max(0, Math.round(Number(durationSec) || 0));
    this._totalMs = safeSec * 1000;
    this._remainingMs = this._totalMs;
    this._endAt = null;
    this._lastSec = -1;
    this._emit(true);
  }

  stop() {
    this._clear();
    this._endAt = null;
    this._remainingMs = 0;
    this._totalMs = 0;
    this._lastSec = -1;
  }

  isRunning() {
    return this._endAt !== null;
  }

  isActive() {
    return this._totalMs > 0 && (this._endAt !== null || this._remainingMs > 0);
  }

  getRemainingMs() {
    if (this._endAt !== null) {
      return Math.max(0, this._endAt - Date.now());
    }
    return this._remainingMs;
  }

  getRemainingSec() {
    return Math.ceil(this.getRemainingMs() / 1000);
  }

  getProgressPct() {
    if (this._totalMs <= 0) return 0;
    const elapsed = this._totalMs - this.getRemainingMs();
    return Math.max(0, Math.min(100, Math.round((elapsed / this._totalMs) * 100)));
  }

  _tick(force) {
    const remMs = this.getRemainingMs();
    if (remMs <= 0) {
      this._clear();
      this._endAt = null;
      this._remainingMs = 0;
      this.onTick(0, 100);
      this.onComplete();
      return;
    }
    this._emit(force);
  }

  _emit(force) {
    const sec = this.getRemainingSec();
    const pct = this.getProgressPct();
    if (force || sec !== this._lastSec) {
      this._lastSec = sec;
      this.onTick(sec, pct);
    }
  }

  _clear() {
    if (this._timerId !== null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
  }
}

export class WakeLockManager {
  constructor() {
    this._sentinel = null;
    this._wanted = false;
    this._onVisibilityChange = () => {
      if (this._wanted && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        this._request();
      }
    };
  }

  async acquire() {
    this._wanted = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    await this._request();
  }

  async release() {
    this._wanted = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
    if (this._sentinel) {
      try {
        await this._sentinel.release();
      } catch {
        // Ignore release errors
      }
      this._sentinel = null;
    }
  }

  async _request() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      return;
    }
    try {
      this._sentinel = await navigator.wakeLock.request('screen');
      this._sentinel.addEventListener?.('release', () => {
        this._sentinel = null;
      });
    } catch {
      // Wake lock can fail if battery saver or background tab is active
    }
  }
}
