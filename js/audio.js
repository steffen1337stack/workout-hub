/* ==========================================================================
   WorkoutHub — Web Audio API Feedback & Haptic Vibration (Zero Dependencies)
   ========================================================================== */

export class AudioFeedback {
  constructor(initialEnabled = true) {
    this.enabled = Boolean(initialEnabled);
    this._ctx = null;
    this._noiseBuffer = null;
    this._whistleUrl = './audio/whistle.m4a';
    this._whistleRawBytes = null;
    this._whistleFetchPromise = null;
    this._whistleBuffer = null;
    this._whistleDecodePromise = null;
  }

  /**
   * Pre-fetch the real whistle audio file early so playback has zero latency (even offline).
   */
  preloadWhistle(url = this._whistleUrl) {
    this._whistleUrl = url;
    if (typeof fetch !== 'function') return Promise.resolve(null);
    if (this._whistleRawBytes) return Promise.resolve(this._whistleRawBytes);
    if (!this._whistleFetchPromise) {
      this._whistleFetchPromise = fetch(url)
        .then((res) => (res && res.ok ? res.arrayBuffer() : null))
        .then((buf) => {
          if (buf && buf.byteLength > 0) {
            this._whistleRawBytes = buf;
          }
          return this._whistleRawBytes;
        })
        .catch(() => null);
    }
    return this._whistleFetchPromise;
  }

  /**
   * Automatically trim leading/trailing silence & rustling around the loudest whistle blast
   * and normalize peak loudness with smooth fade-in / fade-out.
   */
  _trimAndNormalizeWhistle(ctx, rawBuffer) {
    if (!rawBuffer || rawBuffer.length === 0) return rawBuffer;
    const sr = rawBuffer.sampleRate;
    const len = rawBuffer.length;
    const ch0 = rawBuffer.getChannelData(0);

    const winSize = Math.max(1, Math.floor(sr * 0.025));
    const hop = Math.max(1, Math.floor(sr * 0.01));
    const rmsList = [];
    let maxRms = 0;
    let peakWinIdx = 0;

    for (let pos = 0; pos + winSize <= len; pos += hop) {
      let sumSq = 0;
      for (let i = 0; i < winSize; i += 1) {
        const s = ch0[pos + i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / winSize);
      const idx = rmsList.length;
      rmsList.push(rms);
      if (rms > maxRms) {
        maxRms = rms;
        peakWinIdx = idx;
      }
    }

    if (maxRms < 0.002 || rmsList.length === 0) {
      return rawBuffer;
    }

    // Walk backward from peak to find whistle onset (tolerate tiny 40ms dips)
    const startThresh = maxRms * 0.08;
    let startWin = peakWinIdx;
    let quietCount = 0;
    for (let i = peakWinIdx; i >= 0; i -= 1) {
      if (rmsList[i] >= startThresh) {
        startWin = i;
        quietCount = 0;
      } else {
        quietCount += 1;
        if (quietCount >= 4) break;
      }
    }

    // Walk forward from peak to find whistle end (tolerate tiny 70ms trill dips)
    const endThresh = maxRms * 0.05;
    let endWin = peakWinIdx;
    quietCount = 0;
    for (let i = peakWinIdx; i < rmsList.length; i += 1) {
      if (rmsList[i] >= endThresh) {
        endWin = i;
        quietCount = 0;
      } else {
        quietCount += 1;
        if (quietCount >= 7) break;
      }
    }

    const startSample = Math.max(0, startWin * hop - Math.floor(sr * 0.025));
    const endSample = Math.min(len, endWin * hop + winSize + Math.floor(sr * 0.08));
    const outLen = Math.max(1, endSample - startSample);

    // Find peak amplitude in trimmed region for clean normalization
    let peakAmp = 0;
    const numCh = rawBuffer.numberOfChannels;
    for (let c = 0; c < numCh; c += 1) {
      const src = rawBuffer.getChannelData(c);
      for (let i = startSample; i < endSample; i += 1) {
        const a = Math.abs(src[i]);
        if (a > peakAmp) peakAmp = a;
      }
    }
    const normGain = peakAmp > 0.01 ? Math.min(3.2, 0.94 / peakAmp) : 1;

    const fadeInSamples = Math.min(Math.floor(sr * 0.012), Math.floor(outLen * 0.15));
    const fadeOutSamples = Math.min(Math.floor(sr * 0.038), Math.floor(outLen * 0.25));

    const trimmed = ctx.createBuffer(numCh, outLen, sr);
    for (let c = 0; c < numCh; c += 1) {
      const src = rawBuffer.getChannelData(c);
      const dst = trimmed.getChannelData(c);
      for (let i = 0; i < outLen; i += 1) {
        let env = 1;
        if (i < fadeInSamples) {
          env = i / Math.max(1, fadeInSamples);
        } else if (i > outLen - fadeOutSamples) {
          env = (outLen - i) / Math.max(1, fadeOutSamples);
        }
        const val = src[startSample + i] * normGain * env;
        dst[i] = Math.max(-0.98, Math.min(0.98, val));
      }
    }
    return trimmed;
  }

  _ensureWhistleDecoded(ctx) {
    if (this._whistleBuffer) return Promise.resolve(this._whistleBuffer);
    if (!ctx) return Promise.resolve(null);
    if (!this._whistleDecodePromise) {
      this._whistleDecodePromise = this.preloadWhistle()
        .then((rawBytes) => {
          if (!rawBytes) return null;
          // Slice copy so decodeAudioData never detaches our cached ArrayBuffer
          return ctx.decodeAudioData(rawBytes.slice(0));
        })
        .then((decoded) => {
          if (!decoded) return null;
          this._whistleBuffer = this._trimAndNormalizeWhistle(ctx, decoded);
          return this._whistleBuffer;
        })
        .catch(() => null);
    }
    return this._whistleDecodePromise;
  }

  unlock() {
    if (!this.enabled) return;
    const ctx = this._getContext();
    if (ctx) {
      this._ensureWhistleDecoded(ctx);
    }
  }

  _getNoiseBuffer(ctx) {
    if (this._noiseBuffer && this._noiseBuffer.sampleRate === ctx.sampleRate) {
      return this._noiseBuffer;
    }
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.8));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this._noiseBuffer = buffer;
    return buffer;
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

  /**
   * Spielt den echten, automatisch zugeschnittenen Trillerpfeifen-Sound (`audio/whistle.m4a`)
   * für den Start der ersten Übung ab (mit sofortigem Web-Audio-Fallback, falls nicht geladen).
   */
  playWhistle({ delaySec = 0 } = {}) {
    if (!this.enabled) return;
    const ctx = this._getContext();
    if (!ctx) return;

    const playBuffer = (buffer) => {
      try {
        const startTime = ctx.currentTime + delaySec;
        const src = ctx.createBufferSource();
        src.buffer = buffer;

        const gainNode = ctx.createGain();
        gainNode.gain.setValueAtTime(0.95, startTime);

        src.connect(gainNode);
        gainNode.connect(ctx.destination);
        src.start(startTime);
        this.vibrate([120, 40, 220]);
      } catch {
        this._playSynthWhistle({ delaySec });
      }
    };

    if (this._whistleBuffer) {
      playBuffer(this._whistleBuffer);
      return;
    }

    // If still decoding (e.g. instant start with 0s prep), wait briefly then play real sample
    let settled = false;
    const fallbackTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      this._playSynthWhistle({ delaySec: 0 });
    }, 450);

    this._ensureWhistleDecoded(ctx).then((buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      if (buffer) {
        playBuffer(buffer);
      } else {
        this._playSynthWhistle({ delaySec: 0 });
      }
    });
  }

  /**
   * Fallback-Synthese (Tabata Kurz-Pfiff), falls die Audio-Datei nicht dekodiert werden kann.
   */
  _playSynthWhistle({ durationSec = 0.36, delaySec = 0 } = {}) {
    if (!this.enabled) return;
    const ctx = this._getContext();
    if (!ctx) return;

    try {
      const t0 = ctx.currentTime + delaySec;
      const tEnd = t0 + durationSec;
      const tAttack = t0 + 0.03;
      const tReleaseStart = Math.max(tAttack + 0.02, tEnd - 0.065);

      // Master envelope (Peak 0.36)
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, t0);
      masterGain.gain.exponentialRampToValueAtTime(0.36, t0 + 0.02);
      masterGain.gain.setValueAtTime(0.34, tReleaseStart);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, tEnd);
      masterGain.connect(ctx.destination);

      // Amplitude-modulated bus for the rolling pea ("Triller")
      const trillGain = ctx.createGain();
      trillGain.gain.setValueAtTime(0.76, t0);
      trillGain.connect(masterGain);

      // Fast 42 Hz Pea-Trill LFO (40 -> 44 -> 40 Hz)
      const trillLfo = ctx.createOscillator();
      trillLfo.type = 'sine';
      trillLfo.frequency.setValueAtTime(40, t0);
      trillLfo.frequency.linearRampToValueAtTime(44, t0 + durationSec * 0.45);
      trillLfo.frequency.linearRampToValueAtTime(40, tEnd);

      const fmDepth = ctx.createGain();
      fmDepth.gain.setValueAtTime(140, t0);
      trillLfo.connect(fmDepth);

      const amDepth = ctx.createGain();
      amDepth.gain.setValueAtTime(0.24, t0);
      trillLfo.connect(amDepth);
      amDepth.connect(trillGain.gain);

      // Main whistle carrier (2850 -> 3180 Hz Attack 0.03s -> 3160 Hz -> 3020 Hz Release)
      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(2850, t0);
      carrier.frequency.exponentialRampToValueAtTime(3180, tAttack);
      carrier.frequency.setValueAtTime(3160, tReleaseStart);
      carrier.frequency.exponentialRampToValueAtTime(3020, tEnd);
      fmDepth.connect(carrier.frequency);

      const carrierGain = ctx.createGain();
      carrierGain.gain.setValueAtTime(0.88, t0);
      carrier.connect(carrierGain);
      carrierGain.connect(trillGain);

      // 2nd harmonic (2x carrier frequency, Gain 0.12)
      const harmonic = ctx.createOscillator();
      harmonic.type = 'sine';
      harmonic.frequency.setValueAtTime(5700, t0);
      harmonic.frequency.exponentialRampToValueAtTime(6360, tAttack);
      harmonic.frequency.setValueAtTime(6320, tReleaseStart);
      harmonic.frequency.exponentialRampToValueAtTime(6040, tEnd);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.12, t0);
      harmonic.connect(harmonicGain);
      harmonicGain.connect(trillGain);

      // Breathy air-stream noise through narrow bandpass filter (3300 Hz, Q=4.2, Gain 0.20)
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this._getNoiseBuffer(ctx);

      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.setValueAtTime(3300, t0);
      noiseFilter.Q.setValueAtTime(4.2, t0);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.2, t0);

      noiseSrc.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(trillGain);

      trillLfo.start(t0);
      carrier.start(t0);
      harmonic.start(t0);
      noiseSrc.start(t0);

      const stopAt = tEnd + 0.03;
      trillLfo.stop(stopAt);
      carrier.stop(stopAt);
      harmonic.stop(stopAt);
      noiseSrc.stop(stopAt);

      this.vibrate([90, 30, 140]);
    } catch {
      // Fallback to energetic GO tone if advanced audio nodes fail
      this.playGo();
    }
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
