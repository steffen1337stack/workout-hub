/* ==========================================================================
   WorkoutHub — Web Audio API Feedback & Haptic Vibration (Zero Dependencies)
   ========================================================================== */

export class AudioFeedback {
  constructor(initialEnabled = true) {
    this.enabled = Boolean(initialEnabled);
    this._ctx = null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  isEnabled() {
    return this.enabled;
  }

  _getContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._ctx) {
      this._ctx = new AudioCtx();
    }
    if (this._ctx.state === 'suspended') {
      this._ctx.resume().catch(() => {});
    }
    return this._ctx;
  }

  _playTone(freq, durationSec, { type = 'sine', gain = 0.14, delaySec = 0 } = {}) {
    if (!this.enabled) return;
    const ctx = this._getContext();
    if (!ctx) return;

    try {
      const startTime = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      gainNode.gain.setValueAtTime(0.0001, startTime);
      gainNode.gain.exponentialRampToValueAtTime(gain, startTime + 0.015);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(startTime + durationSec + 0.02);
    } catch {
      // Ignore audio errors on restricted environments
    }
  }

  vibrate(pattern) {
    if (!this.enabled) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore vibration failures
      }
    }
  }

  playStart() {
    this._playTone(587.33, 0.11, { type: 'triangle', gain: 0.14, delaySec: 0 });
    this._playTone(880, 0.18, { type: 'triangle', gain: 0.16, delaySec: 0.11 });
    this.vibrate(40);
  }

  /** High energetic GO! signal when Prep or Rest finishes and Work begins */
  playGo() {
    this._playTone(783.99, 0.1, { type: 'triangle', gain: 0.16, delaySec: 0 });
    this._playTone(1046.5, 0.24, { type: 'triangle', gain: 0.19, delaySec: 0.11 });
    this.vibrate([70, 40, 120]);
  }

  /** Distinct descending tone when Work finishes and Rest begins */
  playRestStart() {
    this._playTone(659.25, 0.12, { type: 'sine', gain: 0.14, delaySec: 0 });
    this._playTone(440, 0.22, { type: 'sine', gain: 0.14, delaySec: 0.12 });
    this.vibrate([50, 40, 50]);
  }

  playSetDone() {
    this._playTone(659.25, 0.09, { type: 'sine', gain: 0.11, delaySec: 0 });
    this._playTone(987.77, 0.12, { type: 'sine', gain: 0.12, delaySec: 0.08 });
    this.vibrate(25);
  }

  playTick() {
    this._playTone(523.25, 0.08, { type: 'sine', gain: 0.12, delaySec: 0 });
    this.vibrate(18);
  }

  playRestEnd() {
    this.playGo();
  }

  playComplete() {
    this._playTone(523.25, 0.12, { type: 'triangle', gain: 0.15, delaySec: 0 });
    this._playTone(659.25, 0.12, { type: 'triangle', gain: 0.15, delaySec: 0.12 });
    this._playTone(783.99, 0.14, { type: 'triangle', gain: 0.16, delaySec: 0.24 });
    this._playTone(1046.5, 0.34, { type: 'triangle', gain: 0.18, delaySec: 0.38 });
    this.vibrate([80, 60, 80, 60, 180]);
  }
}
