/**
 * HiDPI Canvas 2D visualizers for waveforms, FFT spectra, Fourier expansion,
 * rotating epicycles, piano-roll pitch quantization, and Piano vs Original comparison.
 */

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(200, Math.floor(rect.width));
  const h = Math.max(100, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawGrid(ctx, w, h, cols = 8, rows = 4) {
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  for (let i = 1; i < cols; i++) {
    const x = Math.round((w * i) / cols) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let j = 1; j < rows; j++) {
    const y = Math.round((h * j) / rows) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 1. Macro Waveform Timeline with selectable time-slice lens & playhead.
 */
export function drawMacroWaveform(canvas, song, sliceStartSec, sliceDurSec, playheadSec, mode = 'original') {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  drawGrid(ctx, w, h, 10, 4);

  const samples = song.original;
  const piano = song.pianoFull;
  const midY = h * 0.5;
  const ampScale = h * 0.42;

  // Center zero line
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();

  // Draw optional piano overlay when piano mode active
  if (mode !== 'original') {
    ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
    const step = Math.max(1, Math.floor(piano.length / w));
    for (let x = 0; x < w; x++) {
      const start = Math.floor((x / w) * piano.length);
      const end = Math.min(piano.length, start + step);
      let min = 0;
      let max = 0;
      for (let i = start; i < end; i++) {
        if (piano[i] < min) min = piano[i];
        if (piano[i] > max) max = piano[i];
      }
      const yTop = midY - max * ampScale;
      const yBot = midY - min * ampScale;
      ctx.fillRect(x, yTop, 1.5, Math.max(1, yBot - yTop));
    }
  }

  // Draw original song waveform
  const origAlpha = mode === 'piano-melody' || mode === 'piano-full' ? 0.35 : 0.9;
  ctx.fillStyle = `rgba(56, 189, 248, ${origAlpha})`;
  const step = Math.max(1, Math.floor(samples.length / w));
  for (let x = 0; x < w; x++) {
    const start = Math.floor((x / w) * samples.length);
    const end = Math.min(samples.length, start + step);
    let min = 0;
    let max = 0;
    for (let i = start; i < end; i++) {
      if (samples[i] < min) min = samples[i];
      if (samples[i] > max) max = samples[i];
    }
    const yTop = midY - max * ampScale;
    const yBot = midY - min * ampScale;
    ctx.fillRect(x, yTop, 1.5, Math.max(1.5, yBot - yTop));
  }

  // Draw selectable Time-Slice Lens
  const xStart = (sliceStartSec / song.duration) * w;
  const xWidth = Math.max(10, (sliceDurSec / song.duration) * w);
  ctx.fillStyle = 'rgba(167, 139, 250, 0.20)';
  ctx.fillRect(xStart, 2, xWidth, h - 4);
  ctx.strokeStyle = '#a78bfa';
  ctx.lineWidth = 2;
  ctx.strokeRect(xStart, 2, xWidth, h - 4);

  // Lens badge
  ctx.fillStyle = '#a78bfa';
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Consolas, monospace';
  const label = `分析切片 ${sliceStartSec.toFixed(2)}s`;
  const labelX = Math.min(w - 115, Math.max(6, xStart + xWidth + 6));
  ctx.fillText(label, labelX, 16);

  // Draw playhead
  if (playheadSec >= 0 && playheadSec <= song.duration) {
    const px = (playheadSec / song.duration) * w;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();

    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(px, 6, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Time axis labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '11px ui-monospace, Consolas, monospace';
  const ticks = 6;
  for (let i = 0; i <= ticks; i++) {
    const t = (song.duration * i) / ticks;
    const tx = (w * i) / ticks;
    ctx.fillText(`${t.toFixed(1)}s`, Math.min(w - 28, tx + 3), h - 6);
  }
}

/**
 * 2. Micro Oscilloscope view of the selected ~30ms slice.
 */
export function drawMicroWaveform(canvas, sliceSamples, sampleRate, detectedPitch) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  drawGrid(ctx, w, h, 8, 4);

  const midY = h * 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();

  if (!sliceSamples || sliceSamples.length < 2) return;

  let peak = 0;
  for (let i = 0; i < sliceSamples.length; i++) {
    const a = Math.abs(sliceSamples[i]);
    if (a > peak) peak = a;
  }
  const scale = (h * 0.4) / Math.max(0.15, peak);

  // Area fill under curve
  ctx.beginPath();
  for (let i = 0; i < sliceSamples.length; i++) {
    const x = (i / (sliceSamples.length - 1)) * w;
    const y = midY - sliceSamples[i] * scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  ctx.lineTo(w, midY);
  ctx.lineTo(0, midY);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
  grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.03)');
  grad.addColorStop(1, 'rgba(56, 189, 248, 0.22)');
  ctx.fillStyle = grad;
  ctx.fill();

  // Annotate one fundamental period T0 anchored to actual repeating crests
  const sliceDurMs = (sliceSamples.length / sampleRate) * 1000;
  if (detectedPitch && detectedPitch.freq > 0) {
    const periodMs = 1000 / detectedPitch.freq;
    const periodPx = (periodMs / sliceDurMs) * w;
    const anchorIdx = detectedPitch.anchorSample ?? Math.floor(sliceSamples.length * 0.12);
    const x0 = Math.max(8, Math.min(w - periodPx - 8, (anchorIdx / (sliceSamples.length - 1)) * w));
    const x1 = x0 + periodPx;
    if (periodPx > 18 && x1 <= w - 4) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x0, 28);
      ctx.lineTo(x0, h - 18);
      ctx.moveTo(x1, 28);
      ctx.lineTo(x1, h - 18);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x0, 18);
      ctx.lineTo(x0, 28);
      ctx.moveTo(x0, 23);
      ctx.lineTo(x1, 23);
      ctx.moveTo(x1, 18);
      ctx.lineTo(x1, 28);
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.font = '600 11px ui-monospace, Consolas, monospace';
      const labelX = Math.min(w - 150, Math.max(6, x0));
      ctx.fillText(`1个周期 T₀ = ${periodMs.toFixed(2)} ms`, labelX, 13);
    }
  }

  // Bottom time scale
  ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
  ctx.font = '11px ui-monospace, Consolas, monospace';
  ctx.fillText('0 ms', 6, h - 6);
  ctx.fillText(`${(sliceDurMs / 2).toFixed(1)} ms`, w * 0.5 - 18, h - 6);
  ctx.fillText(`${sliceDurMs.toFixed(1)} ms`, w - 52, h - 6);
}

/**
 * 3. FFT Magnitude Spectrum with harmonic comb markers (1f0, 2f0, 3f0...)
 *    and active N Fourier component highlights.
 */
export function drawFourierSpectrum(
  canvas,
  spectrumData,
  detectedPitch,
  maxFreqHz = 2800,
  activeComponents = []
) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  drawGrid(ctx, w, h, 7, 4);

  const padB = 22;
  const padT = 22;
  const plotH = h - padB - padT;
  const { bins, binHz, peakMag } = spectrumData;
  const normPeak = Math.max(0.01, peakMag);

  // Harmonic guide lines if f0 detected
  if (detectedPitch && detectedPitch.freq > 50) {
    const f0 = detectedPitch.freq;
    ctx.save();
    for (let k = 1; k <= 8; k++) {
      const fh = k * f0;
      if (fh > maxFreqHz) break;
      const x = (fh / maxFreqHz) * w;
      ctx.strokeStyle = k === 1 ? 'rgba(251, 191, 36, 0.55)' : 'rgba(167, 139, 250, 0.25)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, h - padB);
      ctx.stroke();

      ctx.fillStyle = k === 1 ? '#fbbf24' : 'rgba(196, 181, 253, 0.85)';
      ctx.font = '600 10px ui-monospace, Consolas, monospace';
      ctx.fillText(k === 1 ? 'f₀' : `${k}f₀`, x + 3, padT + 10);
    }
    ctx.restore();
  }

  // Spectrum curve & fill
  ctx.beginPath();
  ctx.moveTo(0, h - padB);
  for (let i = 0; i < bins.length; i++) {
    const { freq, mag } = bins[i];
    if (freq > maxFreqHz) break;
    const x = (freq / maxFreqHz) * w;
    const y = h - padB - Math.min(1, mag / normPeak) * plotH;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h - padB);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
  grad.addColorStop(0, 'rgba(56, 189, 248, 0.48)');
  grad.addColorStop(1, 'rgba(56, 189, 248, 0.04)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < bins.length; i++) {
    const { freq, mag } = bins[i];
    if (freq > maxFreqHz) break;
    const x = (freq / maxFreqHz) * w;
    const y = h - padB - Math.min(1, mag / normPeak) * plotH;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Highlight currently selected top-N Fourier frequencies on the spectrum
  if (activeComponents && activeComponents.length > 0 && bins.length > 0) {
    const stepHz = binHz || 10;
    for (let idx = 0; idx < activeComponents.length; idx++) {
      const comp = activeComponents[idx];
      if (comp.freq > maxFreqHz) continue;
      const centerBin = Math.round(comp.freq / stepHz);
      let localMag = 0;
      for (let b = Math.max(0, centerBin - 2); b <= Math.min(bins.length - 1, centerBin + 2); b++) {
        if (bins[b].mag > localMag) localMag = bins[b].mag;
      }
      const x = (comp.freq / maxFreqHz) * w;
      const y = h - padB - Math.min(1, localMag / normPeak) * plotH;

      ctx.strokeStyle = idx === activeComponents.length - 1 ? '#fbbf24' : 'rgba(52, 211, 153, 0.72)';
      ctx.lineWidth = idx === activeComponents.length - 1 ? 2.2 : 1.4;
      ctx.beginPath();
      ctx.moveTo(x, h - padB);
      ctx.lineTo(x, y);
      ctx.stroke();

      ctx.fillStyle = idx === activeComponents.length - 1 ? '#fbbf24' : '#34d399';
      ctx.beginPath();
      ctx.arc(x, y, idx === activeComponents.length - 1 ? 4.5 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Axis frequency labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
  ctx.font = '11px ui-monospace, Consolas, monospace';
  for (let f = 0; f < maxFreqHz; f += 400) {
    const x = (f / maxFreqHz) * w;
    ctx.fillText(`${f}`, x + 2, h - 6);
  }
  ctx.fillText(`${maxFreqHz} Hz`, w - 52, h - 6);
}

/**
 * 4. Fourier Series Partial Sum Overlay + Individual Stacked Sine Waves.
 */
const HARMONIC_PALETTE = [
  '#fbbf24',
  '#34d399',
  '#a78bfa',
  '#f472b6',
  '#fb7185',
  '#60a5fa',
  '#2dd4bf',
  '#facc15',
];

export function drawFourierSynthesis(
  canvas,
  originalSlice,
  reconSlice,
  components,
  activeCount,
  showIndividual = true
) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const M = originalSlice.length;
  if (M < 4) return;

  // Layout: top 64% is overlay comparison; bottom 36% shows individual sine waves
  const splitY = showIndividual ? h * 0.62 : h;
  const topMidY = splitY * 0.5;
  drawGrid(ctx, w, splitY, 8, 2);

  let peak = 0;
  for (let i = 0; i < M; i++) {
    peak = Math.max(peak, Math.abs(originalSlice[i]), Math.abs(reconSlice[i]));
  }
  const scale = (splitY * 0.39) / Math.max(0.15, peak);

  // Zero line
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.beginPath();
  ctx.moveTo(0, topMidY);
  ctx.lineTo(w, topMidY);
  ctx.stroke();

  // Original wave (dashed cyan reference)
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let i = 0; i < M; i++) {
    const x = (i / (M - 1)) * w;
    const y = topMidY - originalSlice[i] * scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  // Fourier partial sum reconstruction (glowing emerald/violet)
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  for (let i = 0; i < M; i++) {
    const x = (i / (M - 1)) * w;
    const y = topMidY - reconSlice[i] * scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Top labels
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(56, 189, 248, 0.9)';
  ctx.fillText('--- 原声波形', 10, 16);
  ctx.fillStyle = '#34d399';
  ctx.fillText(`━━ 前 ${activeCount} 阶正弦波叠加拟合`, 105, 16);

  // Bottom strip: draw up to 6 active individual sine components
  if (showIndividual) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.beginPath();
    ctx.moveTo(0, splitY);
    ctx.lineTo(w, splitY);
    ctx.stroke();

    const botH = h - splitY;
    const botMidY = splitY + botH * 0.52;
    const shown = Math.min(6, activeCount, components.length);
    const maxCompAmp = components[0] ? components[0].amp : 0.2;
    const compScale = (botH * 0.36) / Math.max(0.05, maxCompAmp);

    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('拆解出的独立纯正弦波分量（叠加即得上方绿线）：', 10, splitY + 15);

    for (let cIdx = 0; cIdx < shown; cIdx++) {
      const c = components[cIdx];
      const color = HARMONIC_PALETTE[cIdx % HARMONIC_PALETTE.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = cIdx === 0 ? 2 : 1.3;
      ctx.globalAlpha = Math.max(0.45, 1 - cIdx * 0.1);
      ctx.beginPath();
      const omega = (2 * Math.PI * c.k) / M;
      for (let i = 0; i < M; i++) {
        const x = (i / (M - 1)) * w;
        const val = c.amp * Math.cos(omega * i + c.phase);
        const y = botMidY - val * compScale;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

/**
 * 5. Rotating Epicycles (Phasor Circles) Fourier Visualization.
 */
export function drawEpicycles(canvas, dc, components, activeCount, originalSlice, phaseNorm) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const M = originalSlice.length;
  if (M < 4 || components.length === 0) return;

  const limit = Math.min(activeCount, components.length, 24);
  const centerX = w * 0.27;
  const centerY = h * 0.5;

  // Compute safe radius scale so the sum of radii fits cleanly
  let totalAmp = 0;
  for (let i = 0; i < limit; i++) totalAmp += components[i].amp;
  const scale = (Math.min(w * 0.22, h * 0.42)) / Math.max(0.15, totalAmp);

  const nCurrent = phaseNorm * M;
  let x = centerX;
  let y = centerY - dc * scale;

  // Draw chain of rotating circles
  for (let i = 0; i < limit; i++) {
    const c = components[i];
    const r = c.amp * scale;
    const angle = (2 * Math.PI * c.k * nCurrent) / M + c.phase;
    // Notice our wave is y = cos(angle) vertically: let real=cos, imag=sin so y projection is cos(angle)
    const nextX = x + r * Math.sin(angle);
    const nextY = y - r * Math.cos(angle);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1, r), 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = HARMONIC_PALETTE[i % HARMONIC_PALETTE.length];
    ctx.lineWidth = i < 3 ? 2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(nextX, nextY);
    ctx.stroke();

    x = nextX;
    y = nextY;
  }

  // Final tip dot
  ctx.fillStyle = '#34d399';
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Horizontal projection to wave plot on right
  const waveLeft = w * 0.54;
  const waveW = w - waveLeft - 14;

  ctx.strokeStyle = 'rgba(52, 211, 153, 0.5)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(waveLeft, y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target original waveform shifted so phaseNorm sits at waveLeft
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let px = 0; px < waveW; px += 2) {
    const tShift = ((nCurrent - (px / waveW) * M) % M + M) % M;
    const idx = Math.floor(tShift);
    const wy = centerY - originalSlice[idx] * scale;
    if (px === 0) ctx.moveTo(waveLeft + px, wy);
    else ctx.lineTo(waveLeft + px, wy);
  }
  ctx.stroke();

  // Traced Fourier curve
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  for (let px = 0; px < waveW; px += 2) {
    const tShift = nCurrent - (px / waveW) * M;
    let sum = dc;
    for (let i = 0; i < limit; i++) {
      const c = components[i];
      sum += c.amp * Math.cos((2 * Math.PI * c.k * tShift) / M + c.phase);
    }
    const wy = centerY - sum * scale;
    if (px === 0) ctx.moveTo(waveLeft + px, wy);
    else ctx.lineTo(waveLeft + px, wy);
  }
  ctx.stroke();

  ctx.fillStyle = 'rgba(226, 232, 240, 0.8)';
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillText('旋转矢量圆叠加 (Epicycles)', 12, 18);
  ctx.fillText('实时投影出的合成波形', waveLeft, 18);
}

/**
 * 6. Piano Roll Pitch Contour vs Discrete 12-TET Piano Keys.
 */
export function drawPianoRollContour(canvas, song, sliceStartSec, playheadSec) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  // Compute dynamic MIDI range around the song's actual melody notes
  let low = 84;
  let high = 48;
  for (const ev of song.melodyEvents || []) {
    if (ev.midi < low) low = ev.midi;
    if (ev.midi > high) high = ev.midi;
  }
  if (low > high) {
    low = 48;
    high = 76;
  }
  const minMidi = Math.max(36, Math.min(48, low - 4));
  const maxMidi = Math.min(88, Math.max(minMidi + 20, high + 4));
  const range = maxMidi - minMidi + 1;
  const laneH = h / range;
  const padL = 38;
  const plotW = w - padL;

  const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);

  // Draw horizontal piano lanes
  for (let m = minMidi; m <= maxMidi; m++) {
    const row = maxMidi - m;
    const y = row * laneH;
    ctx.fillStyle = isBlack(m) ? 'rgba(15, 23, 42, 0.72)' : 'rgba(30, 41, 59, 0.42)';
    ctx.fillRect(padL, y, plotW, laneH);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w, y);
    ctx.stroke();

    if (m % 12 === 0) {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.7)';
      ctx.font = '600 10px ui-monospace, Consolas, monospace';
      ctx.fillText(`C${Math.floor(m / 12) - 1}`, 6, y + laneH * 0.78);
    }
  }

  const midiToY = (m) => (maxMidi - m + 0.5) * laneH;

  // Draw piano chord accompaniment blocks faintly
  for (const ch of song.chordEvents || []) {
    if (ch.midi < minMidi || ch.midi > maxMidi) continue;
    const x = padL + (ch.start / song.duration) * plotW;
    const bw = Math.max(3, (ch.duration / song.duration) * plotW);
    const y = (maxMidi - ch.midi) * laneH + 1;
    ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
    ctx.fillRect(x, y, bw, Math.max(3, laneH - 2));
  }

  // Draw quantized piano melody blocks (Amber)
  for (const ev of song.melodyEvents || []) {
    if (ev.midi < minMidi || ev.midi > maxMidi) continue;
    const x = padL + (ev.start / song.duration) * plotW;
    const bw = Math.max(4, (ev.duration / song.duration) * plotW);
    const y = (maxMidi - ev.midi) * laneH + 1;
    ctx.fillStyle = 'rgba(245, 158, 11, 0.52)';
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, bw, Math.max(4, laneH - 2));
    ctx.strokeRect(x, y, bw, Math.max(4, laneH - 2));
  }

  // Draw continuous pitch contour f0(t) from original song (Cyan)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  let penDown = false;
  for (const fr of song.contour || []) {
    if (!fr.exactMidi || fr.exactMidi < minMidi - 1 || fr.exactMidi > maxMidi + 1) {
      penDown = false;
      continue;
    }
    const x = padL + (fr.time / song.duration) * plotW;
    const y = midiToY(fr.exactMidi);
    if (!penDown) {
      ctx.moveTo(x, y);
      penDown = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();

  // Slice marker & playhead
  const sx = padL + (sliceStartSec / song.duration) * plotW;
  ctx.strokeStyle = 'rgba(167, 139, 250, 0.75)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(sx, 0);
  ctx.lineTo(sx, h);
  ctx.stroke();
  ctx.setLineDash([]);

  if (playheadSec >= 0 && playheadSec <= song.duration) {
    const px = padL + (playheadSec / song.duration) * plotW;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
  }
}

/**
 * 7. Side-by-side Waveform + Harmonic Spectrum comparison: Original Slice vs Matching Piano Key.
 */
export function drawPianoVsOriginal(
  canvas,
  origSlice,
  pianoSlice,
  origBins,
  pianoBins,
  f0Freq,
  maxFreqHz = 2600
) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const halfW = w * 0.48;
  const rightX = w * 0.52;
  const rightW = w - rightX;

  // --- Left: Time-domain Waveform Overlay ---
  drawGrid(ctx, halfW, h, 4, 4);
  const midY = h * 0.52;
  let maxAmp = 0.1;
  for (let i = 0; i < origSlice.length; i++) maxAmp = Math.max(maxAmp, Math.abs(origSlice[i]));
  for (let i = 0; i < pianoSlice.length; i++) maxAmp = Math.max(maxAmp, Math.abs(pianoSlice[i]));
  const yScale = (h * 0.36) / maxAmp;

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(halfW, midY);
  ctx.stroke();

  // Original wave (Cyan)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < origSlice.length; i++) {
    const x = (i / (origSlice.length - 1)) * halfW;
    const y = midY - origSlice[i] * yScale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Piano key wave (Amber)
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < pianoSlice.length; i++) {
    const x = (i / (pianoSlice.length - 1)) * halfW;
    const y = midY - pianoSlice[i] * yScale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText('1) 时域波形完全不同（音色不同）', 8, 16);
  ctx.fillStyle = '#38bdf8';
  ctx.fillText('━━ 原曲波形', 8, h - 8);
  ctx.fillStyle = '#f59e0b';
  ctx.fillText('━━ 同音高钢琴波形', 92, h - 8);

  // --- Right: Aligned Harmonic Spectrum ---
  ctx.save();
  ctx.translate(rightX, 0);
  drawGrid(ctx, rightW, h, 5, 4);

  const padB = 22;
  const padT = 26;
  const plotH = h - padB - padT;

  let origPeak = 0.01;
  let pianoPeak = 0.01;
  for (const b of origBins) if (b.freq <= maxFreqHz && b.mag > origPeak) origPeak = b.mag;
  for (const b of pianoBins) if (b.freq <= maxFreqHz && b.mag > pianoPeak) pianoPeak = b.mag;

  // Vertical harmonic ladder lines at k * f0
  if (f0Freq > 50) {
    for (let k = 1; k <= 7; k++) {
      const fh = k * f0Freq;
      if (fh > maxFreqHz) break;
      const hx = (fh / maxFreqHz) * rightW;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, h - padB);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(226, 232, 240, 0.7)';
      ctx.font = '10px ui-monospace, Consolas, monospace';
      ctx.fillText(`${k}f₀`, hx + 2, padT + 9);
    }
  }

  // Draw Original spectrum (Cyan)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < origBins.length; i++) {
    const b = origBins[i];
    if (b.freq > maxFreqHz) break;
    const x = (b.freq / maxFreqHz) * rightW;
    const y = h - padB - (b.mag / origPeak) * plotH;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Draw Piano spectrum (Amber)
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < pianoBins.length; i++) {
    const b = pianoBins[i];
    if (b.freq > maxFreqHz) break;
    const x = (b.freq / maxFreqHz) * rightW;
    const y = h - padB - (b.mag / pianoPeak) * plotH;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillText('2) 傅里叶泛音却精准对齐在同一套频率刻度上（调子相同）', 4, 16);

  ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
  ctx.font = '10px ui-monospace, Consolas, monospace';
  for (let f = 0; f <= maxFreqHz; f += 500) {
    const x = (f / maxFreqHz) * rightW;
    ctx.fillText(`${f}Hz`, Math.min(rightW - 34, x), h - 6);
  }

  ctx.restore();
}
