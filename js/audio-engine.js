/**
 * Web Audio playback engine for full tracks, layered mixes, and Fourier slice synthesis audition.
 */
import { playLivePianoKey } from './piano-synth.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.activeSource = null;
    this.activeGain = null;
    this.isPlaying = false;
    this.playbackMode = 'original'; // 'original' | 'piano-melody' | 'piano-full' | 'layered'
    this.startOffset = 0;
    this.startedAtCtxTime = 0;
    this.duration = 0;
    this.onEnded = null;

    this.sliceSource = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    return this.ctx;
  }

  stopAll() {
    this.stopTrack();
    this.stopSlice();
  }

  stopTrack() {
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch (_) {}
      this.activeSource = null;
    }
    this.isPlaying = false;
  }

  stopSlice() {
    if (this.sliceSource) {
      try {
        this.sliceSource.stop();
        this.sliceSource.disconnect();
      } catch (_) {}
      this.sliceSource = null;
    }
  }

  buildMixFloat32(song, mode) {
    const len = song.original.length;
    const out = new Float32Array(len);

    if (mode === 'original') {
      out.set(song.original);
    } else if (mode === 'piano-melody') {
      out.set(song.pianoMelody);
    } else if (mode === 'piano-full') {
      out.set(song.pianoFull);
    } else if (mode === 'layered') {
      for (let i = 0; i < len; i++) {
        out[i] = Math.tanh(song.original[i] * 0.72 + song.pianoFull[i] * 0.65);
      }
    }
    return out;
  }

  playTrack(song, mode = this.playbackMode, offsetSec = 0) {
    const ctx = this.ensureContext();
    this.stopAll();

    this.playbackMode = mode;
    this.duration = song.duration;

    const mix = this.buildMixFloat32(song, mode);
    const buffer = ctx.createBuffer(1, mix.length, song.sampleRate);
    buffer.copyToChannel(mix, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gain = ctx.createGain();
    gain.gain.value = 0.85;

    source.connect(gain);
    gain.connect(ctx.destination);

    const safeOffset = Math.max(0, Math.min(song.duration - 0.05, offsetSec));
    this.startOffset = safeOffset;
    this.startedAtCtxTime = ctx.currentTime;
    this.isPlaying = true;
    this.activeSource = source;
    this.activeGain = gain;

    source.onended = () => {
      if (this.activeSource === source) {
        this.isPlaying = false;
        this.activeSource = null;
        if (this.onEnded) this.onEnded();
      }
    };

    source.start(0, safeOffset);
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.startOffset;
    const elapsed = this.ctx.currentTime - this.startedAtCtxTime;
    return Math.min(this.duration, this.startOffset + elapsed);
  }

  /**
   * Audition a short periodic slice by crossfade-looping it smoothly for ~1.4 seconds
   * so the user hears the exact timbre of Original vs N-harmonic Fourier reconstruction!
   */
  auditionSlice(sliceSamples, sampleRate, playSec = 1.35) {
    const ctx = this.ensureContext();
    this.stopAll();

    const len = sliceSamples.length;
    if (len < 16) return;

    // Crossfade edges slightly so loop clicks are minimized
    const loopBuf = ctx.createBuffer(1, len, sampleRate);
    const channel = loopBuf.getChannelData(0);
    const fade = Math.min(18, Math.floor(len * 0.08));
    for (let i = 0; i < len; i++) {
      let s = sliceSamples[i];
      if (i < fade) {
        const w = i / fade;
        s = sliceSamples[i] * w + sliceSamples[len - fade + i] * (1 - w);
      }
      channel[i] = s;
    }

    const src = ctx.createBufferSource();
    src.buffer = loopBuf;
    src.loop = true;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.65, now + 0.04);
    gain.gain.setValueAtTime(0.65, now + playSec - 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + playSec);

    src.connect(gain);
    gain.connect(ctx.destination);

    this.sliceSource = src;
    src.onended = () => {
      if (this.sliceSource === src) this.sliceSource = null;
    };

    src.start(now);
    src.stop(now + playSec);
  }

  playPianoKey(midi, durationSec = 1.1) {
    const ctx = this.ensureContext();
    playLivePianoKey(ctx, midi, durationSec, 0.84);
  }
}
