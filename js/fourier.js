/**
 * Fourier Transform, Harmonic Decomposition, and Pitch Detection utilities.
 * All math runs in-browser with zero external dependencies.
 */

/**
 * In-place Radix-2 Cooley-Tukey FFT.
 * @param {Float64Array} real - length must be power of 2
 * @param {Float64Array} imag - length must be power of 2
 */
export function fft(real, imag) {
  const n = real.length;
  if (n <= 1) return;

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      let tmpR = real[i];
      real[i] = real[j];
      real[j] = tmpR;
      let tmpI = imag[i];
      imag[i] = imag[j];
      imag[j] = tmpI;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // Butterfly stages
  for (let size = 2; size <= n; size <<= 1) {
    const halfSize = size >> 1;
    const angleStep = (-2 * Math.PI) / size;
    const wStepR = Math.cos(angleStep);
    const wStepI = Math.sin(angleStep);

    for (let start = 0; start < n; start += size) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < halfSize; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + halfSize;

        const tR = wR * real[oddIdx] - wI * imag[oddIdx];
        const tI = wR * imag[oddIdx] + wI * real[oddIdx];

        real[oddIdx] = real[evenIdx] - tR;
        imag[oddIdx] = imag[evenIdx] - tI;
        real[evenIdx] += tR;
        imag[evenIdx] += tI;

        const nextWR = wR * wStepR - wI * wStepI;
        wI = wR * wStepI + wI * wStepR;
        wR = nextWR;
      }
    }
  }
}

/**
 * Compute Hann-windowed magnitude spectrum via FFT.
 * Returns frequency bins up to maxFreqHz.
 */
export function computeMagnitudeSpectrum(samples, sampleRate, fftSize = 4096, maxFreqHz = 3600) {
  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);

  const copyLen = Math.min(samples.length, fftSize);
  const offset = Math.max(0, Math.floor((samples.length - copyLen) / 2));

  // Coherent gain of Hann window is 0.5
  for (let i = 0; i < copyLen; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (copyLen - 1 || 1)));
    real[i] = samples[offset + i] * hann;
  }

  fft(real, imag);

  const binHz = sampleRate / fftSize;
  const maxBin = Math.min(fftSize >> 1, Math.ceil(maxFreqHz / binHz));
  const bins = new Array(maxBin);
  const norm = 2 / (copyLen * 0.5 || 1);

  let peakMag = 0;
  let peakFreq = 0;

  for (let k = 0; k < maxBin; k++) {
    const mag = Math.hypot(real[k], imag[k]) * norm;
    const freq = k * binHz;
    bins[k] = { freq, mag, bin: k };
    if (k > 1 && mag > peakMag) {
      peakMag = mag;
      peakFreq = freq;
    }
  }

  return { bins, binHz, peakMag, peakFreq };
}

/**
 * Exact Real-valued DFT on an arbitrary window of M samples.
 * Returns DC offset and cosine components { k, freq, amp, phase, energy }
 * so that sum of components reconstructs the exact original slice.
 */
/**
 * Exact O(M log M) arbitrary-length Real DFT via Bluestein's FFT convolution.
 * Computes exact frequencies up to Nyquist (sampleRate / 2) with zero downsampling.
 */
export function decomposeSliceDFT(slice, sampleRate) {
  const M = slice.length;
  if (M < 4) return { dc: 0, components: [], M, durationSec: 0, fftSize: 0 };

  const half = Math.floor(M / 2);
  let dc = 0;
  for (let n = 0; n < M; n++) dc += slice[n];
  dc /= M;

  // Next power of 2 >= 2*M - 1 for linear convolution via Radix-2 FFT
  let fftSize = 1;
  while (fftSize < 2 * M - 1) fftSize <<= 1;

  const aR = new Float64Array(fftSize);
  const aI = new Float64Array(fftSize);
  const bR = new Float64Array(fftSize);
  const bI = new Float64Array(fftSize);

  const cosTable = new Float64Array(M);
  const sinTable = new Float64Array(M);

  for (let n = 0; n < M; n++) {
    const ang = (Math.PI * n * n) / M;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    cosTable[n] = c;
    sinTable[n] = s;

    aR[n] = slice[n] * c;
    aI[n] = -slice[n] * s;
    bR[n] = c;
    bI[n] = s;
    if (n > 0) {
      bR[fftSize - n] = c;
      bI[fftSize - n] = s;
    }
  }

  fft(aR, aI);
  fft(bR, bI);

  const cR = new Float64Array(fftSize);
  const cI = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    cR[i] = aR[i] * bR[i] - aI[i] * bI[i];
    // Conjugate directly so forward fft() performs inverse FFT
    cI[i] = -(aR[i] * bI[i] + aI[i] * bR[i]);
  }
  fft(cR, cI);

  const components = [];
  const durationSec = M / sampleRate;

  for (let k = 1; k <= half; k++) {
    const convR = cR[k] / fftSize;
    const convI = -cI[k] / fftSize;
    const c = cosTable[k];
    const s = sinTable[k];

    const re = convR * c + convI * s;
    const im = convI * c - convR * s;

    // For Nyquist bin when M is even, scale by 1/M instead of 2/M
    const scale = M % 2 === 0 && k === half ? 1 / M : 2 / M;
    const a = re * scale;
    const b = -im * scale; // x(n) = dc + sum [ a cos(w n) + b sin(w n) ]
    const amp = Math.hypot(a, b);
    const phase = Math.atan2(-b, a); // amp * cos(w n + phase)
    const freq = k / durationSec;

    if (amp > 1e-5) {
      components.push({
        k,
        freq,
        amp,
        phase,
        a,
        b,
        energy: amp * amp,
      });
    }
  }

  return { dc, components, M, durationSec, fftSize };
}

/**
 * Resample a slice to targetLength via linear interpolation so DFT runs fast (~1ms)
 * while retaining full waveform shape up to Nyquist.
 */
export function resampleSlice(samples, startIdx, length, targetLength = 256) {
  const out = new Float32Array(targetLength);
  if (length <= 1) return out;
  for (let i = 0; i < targetLength; i++) {
    const pos = startIdx + (i / (targetLength - 1)) * (length - 1);
    const idx0 = Math.max(0, Math.min(samples.length - 1, Math.floor(pos)));
    const idx1 = Math.min(samples.length - 1, idx0 + 1);
    const frac = pos - idx0;
    out[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
  }
  return out;
}

/**
 * Reconstruct waveform from top N DFT components.
 */
export function synthesizeFromComponents(dc, components, count, M) {
  const out = new Float32Array(M);
  out.fill(dc);
  const limit = Math.min(count, components.length);
  for (let i = 0; i < limit; i++) {
    const c = components[i];
    const omega = (2 * Math.PI * c.k) / M;
    for (let n = 0; n < M; n++) {
      out[n] += c.amp * Math.cos(omega * n + c.phase);
    }
  }
  return out;
}

/**
 * Simplified YIN pitch detection on a short audio window.
 * Returns { freq, confidence, midi, noteName, nearestFreq, cents } or null if unvoiced.
 */
export function detectPitchYIN(samples, sampleRate, minFreq = 75, maxFreq = 1100) {
  const len = samples.length;
  const maxLag = Math.min(Math.floor(len / 2), Math.floor(sampleRate / minFreq));
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));
  if (maxLag <= minLag + 2) return null;

  // Check RMS energy first
  let rms = 0;
  for (let i = 0; i < len; i++) rms += samples[i] * samples[i];
  rms = Math.sqrt(rms / len);
  if (rms < 0.014) return null;

  const d = new Float32Array(maxLag + 1);
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;

  const windowSize = len - maxLag;
  let runningSum = 0;

  for (let tau = 1; tau <= maxLag; tau++) {
    let diff = 0;
    for (let j = 0; j < windowSize; j++) {
      const delta = samples[j] - samples[j + tau];
      diff += delta * delta;
    }
    d[tau] = diff;
    runningSum += diff;
    cmnd[tau] = runningSum > 0 ? (diff * tau) / runningSum : 1;
  }

  // Absolute threshold search
  const threshold = 0.14;
  let bestTau = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= maxLag && cmnd[tau + 1] < cmnd[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  // Fallback to global minimum only if clearly periodic
  if (bestTau === -1) {
    let minVal = Infinity;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        bestTau = tau;
      }
    }
    if (minVal > 0.20 || bestTau === -1) return null;
  }

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > 1 && bestTau < maxLag) {
    const s0 = cmnd[bestTau - 1];
    const s1 = cmnd[bestTau];
    const s2 = cmnd[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-8) {
      refinedTau += (s2 - s0) / denom;
    }
  }

  // Find the cleanest local two-cycle region inside `samples` and snap to a positive crest
  const tauInt = Math.max(2, Math.round(refinedTau));
  let anchorSample = 0;
  let bestLocalErr = Infinity;
  let maxSlicePeak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxSlicePeak) maxSlicePeak = a;
  }

  const maxStart = len - Math.floor(1.85 * tauInt);
  if (maxStart > 0) {
    const stepScan = Math.max(1, Math.floor(tauInt / 8));
    let bestRegionStart = 0;
    for (let s = 0; s <= maxStart; s += stepScan) {
      let diffE = 0;
      let sigE = 0;
      let localPeak = 0;
      const cmpLen = Math.min(tauInt, len - s - tauInt);
      for (let j = 0; j < cmpLen; j++) {
        const a = samples[s + j];
        const b = samples[s + j + tauInt];
        const dVal = a - b;
        diffE += dVal * dVal;
        sigE += a * a + b * b;
        if (Math.abs(a) > localPeak) localPeak = Math.abs(a);
      }
      if (localPeak < maxSlicePeak * 0.35 || sigE < 1e-8) continue;
      const errRatio = diffE / sigE;
      if (errRatio < bestLocalErr) {
        bestLocalErr = errRatio;
        bestRegionStart = s;
      }
    }

    // Require at least one genuinely repeating pair of cycles inside the visible slice
    if (bestLocalErr > 0.22) return null;

    // Snap anchorSample to the highest crest within the first cycle of bestRegionStart
    let crestIdx = bestRegionStart;
    let crestVal = -Infinity;
    const searchEnd = Math.min(len - tauInt - 1, bestRegionStart + tauInt);
    for (let i = bestRegionStart; i < searchEnd; i++) {
      if (samples[i] > crestVal) {
        crestVal = samples[i];
        crestIdx = i;
      }
    }
    anchorSample = crestIdx;
  }

  const freq = sampleRate / refinedTau;
  if (freq < minFreq || freq > maxFreq) return null;

  const info = freqToNoteInfo(freq);
  return {
    freq,
    tau: refinedTau,
    confidence: Math.max(0, 1 - cmnd[bestTau]),
    anchorSample,
    ...info,
  };
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi) {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export function freqToNoteInfo(freq) {
  const exactMidi = 69 + 12 * Math.log2(freq / 440);
  const nearestMidi = Math.round(exactMidi);
  const nearestFreq = midiToFreq(nearestMidi);
  const cents = Math.round(1200 * Math.log2(freq / nearestFreq));
  return {
    exactMidi,
    nearestMidi,
    noteName: midiToNoteName(nearestMidi),
    nearestFreq,
    cents,
  };
}
