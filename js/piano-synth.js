/**
 * Acoustic-inspired Piano Synthesizer (both offline buffer rendering & live WebAudio key play).
 * Models hammer transient, string inharmonicity, harmonic decay slopes, and subtle unison detune.
 */
import { midiToFreq } from './fourier.js';

/**
 * Synthesize a single piano note into a Float32Array.
 * Used both for offline track rendering and for inspecting a piano key's waveform/spectrum.
 */
export function synthesizePianoNote(midi, sampleRate, durationSec, velocity = 0.8) {
  const len = Math.max(1, Math.floor(durationSec * sampleRate));
  const out = new Float32Array(len);
  const f0 = midiToFreq(midi);

  // Higher piano notes decay faster and have fewer audible harmonics
  const nyquist = sampleRate * 0.45;
  const maxHarmonics = Math.min(14, Math.max(3, Math.floor(nyquist / f0)));
  const pitchFactor = Math.max(0.4, Math.min(2.5, f0 / 261.63));

  // Typical piano string stiffness inharmonicity coefficient B
  const B = 0.00014 * Math.pow(pitchFactor, 0.7);

  // Harmonic amplitude profile (brighter with higher velocity)
  const amps = new Float32Array(maxHarmonics + 1);
  const decays = new Float32Array(maxHarmonics + 1);
  const freqs = new Float32Array(maxHarmonics + 1);

  for (let k = 1; k <= maxHarmonics; k++) {
    const rolloff = Math.pow(k, -(1.05 - 0.25 * velocity));
    // Slight even-harmonic dip characteristic of struck strings at ~1/7 length
    const strikeDip = Math.abs(Math.sin((Math.PI * k) / 7.2)) * 0.65 + 0.35;
    amps[k] = rolloff * strikeDip;
    freqs[k] = k * f0 * Math.sqrt(1 + B * k * k);
    decays[k] = (1.1 + 0.45 * k) * Math.pow(pitchFactor, 0.45);
  }

  // Normalize partial weights
  let sumAmp = 0;
  for (let k = 1; k <= maxHarmonics; k++) sumAmp += amps[k];
  const scale = (0.42 * velocity) / (sumAmp || 1);

  // Two slightly detuned unison strings for natural acoustic chorus
  const detuneRatio = 1.00045;
  const releaseStart = Math.max(0.05, durationSec - 0.08);

  // Deterministic pseudo-random seed for subtle hammer thump
  let seed = (midi * 9301 + 49297) % 233280;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280 - 0.5;
  };

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const attack = 1 - Math.exp(-t / 0.0045);
    const release = t > releaseStart ? Math.max(0, 1 - (t - releaseStart) / 0.08) : 1;

    let sample = 0;
    for (let k = 1; k <= maxHarmonics; k++) {
      const env = Math.exp(-t * decays[k]);
      const phase1 = 2 * Math.PI * freqs[k] * t;
      const phase2 = 2 * Math.PI * freqs[k] * detuneRatio * t + 0.35 * k;
      sample += amps[k] * env * (0.6 * Math.sin(phase1) + 0.4 * Math.sin(phase2));
    }

    // Subtle percussive hammer transient during first 18ms
    let thump = 0;
    if (t < 0.018) {
      const thumpEnv = Math.exp(-t / 0.004) * velocity * 0.14;
      thump = thumpEnv * (Math.sin(2 * Math.PI * (f0 * 0.5 + 110) * t) + 0.35 * rand());
    }

    out[i] = (sample * scale + thump) * attack * release;
  }

  return out;
}

/**
 * Render a list of note events [{ midi, start, duration, velocity }] into a mono Float32Array.
 */
export function renderPianoEvents(events, sampleRate, totalDurationSec) {
  const totalSamples = Math.ceil(totalDurationSec * sampleRate);
  const buffer = new Float32Array(totalSamples);

  for (const ev of events) {
    const startSample = Math.max(0, Math.floor(ev.start * sampleRate));
    // Allow natural sustain tail (+0.18s)
    const noteBuf = synthesizePianoNote(ev.midi, sampleRate, ev.duration + 0.18, ev.velocity ?? 0.78);
    const end = Math.min(totalSamples, startSample + noteBuf.length);
    for (let i = startSample; i < end; i++) {
      buffer[i] += noteBuf[i - startSample];
    }
  }

  // Soft limiter to avoid clipping on dense chords
  for (let i = 0; i < totalSamples; i++) {
    buffer[i] = Math.tanh(buffer[i] * 0.95);
  }
  return buffer;
}

/**
 * Extract piano note events automatically from a sampled pitch contour (used for real vocal & uploaded songs).
 * Uses a 3-frame median filter to reject consonant/octave glitches before grouping into clean piano notes.
 */
export function quantizeContourToPianoEvents(frames, minNoteDuration = 0.14) {
  // Smooth isolated 1-frame pitch spikes via 3-frame median filter
  const smoothed = frames.map((f, idx) => {
    if (!f.midi) return f;
    const prev = frames[idx - 1]?.midi;
    const next = frames[idx + 1]?.midi;
    if (prev && next && Math.abs(f.midi - prev) > 3 && Math.abs(prev - next) <= 2) {
      return { ...f, midi: Math.round((prev + next) / 2) };
    }
    return f;
  });

  const events = [];
  let current = null;

  for (const frame of smoothed) {
    if (!frame.midi) {
      if (current && current.duration >= minNoteDuration) {
        events.push(current);
      }
      current = null;
      continue;
    }

    if (current && current.midi === frame.midi) {
      current.duration = frame.time + frame.step - current.start;
      current.velocity = Math.max(current.velocity, Math.min(0.88, 0.48 + frame.rms * 2.2));
    } else {
      if (current && current.duration >= minNoteDuration) {
        events.push(current);
      }
      current = {
        midi: frame.midi,
        start: frame.time,
        duration: frame.step,
        velocity: Math.min(0.88, 0.52 + frame.rms * 2.2),
      };
    }
  }

  if (current && current.duration >= minNoteDuration) {
    events.push(current);
  }

  // Generate supporting root + fifth + octave harmony from quantized melody events
  const chords = [];
  let lastChordTime = -1;
  for (const ev of events) {
    if (ev.start - lastChordTime >= 0.85 && ev.duration >= 0.2) {
      lastChordTime = ev.start;
      const root = ev.midi - 12;
      chords.push(
        { midi: root, start: ev.start, duration: 0.85, velocity: 0.42 },
        { midi: root + 7, start: ev.start + 0.03, duration: 0.8, velocity: 0.34 },
        { midi: root + 12, start: ev.start + 0.06, duration: 0.78, velocity: 0.30 }
      );
    }
  }

  return { melodyEvents: events, chordEvents: chords };
}

/**
 * Play a live piano note immediately through Web Audio API (when user clicks piano keys).
 */
export function playLivePianoKey(audioCtx, midi, durationSec = 1.1, velocity = 0.82) {
  if (!audioCtx) return;
  const sampleRate = audioCtx.sampleRate;
  const data = synthesizePianoNote(midi, sampleRate, durationSec, velocity);
  const buf = audioCtx.createBuffer(1, data.length, sampleRate);
  buf.copyToChannel(data, 0);

  const src = audioCtx.createBufferSource();
  src.buffer = buf;

  const gain = audioCtx.createGain();
  gain.gain.value = 0.65;

  src.connect(gain);
  gain.connect(audioCtx.destination);
  src.start();
}
