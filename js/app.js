/**
 * Main Application Controller: binds audio engine, Fourier analyzer, piano comparison,
 * and interactive Canvas views.
 */
import {
  computeMagnitudeSpectrum,
  decomposeSliceDFT,
  resampleSlice,
  synthesizeFromComponents,
  detectPitchYIN,
  midiToNoteName,
  midiToFreq,
} from './fourier.js';
import { synthesizePianoNote } from './piano-synth.js';
import {
  generateBuiltinSong,
  buildUploadedSongData,
  buildSongFromAudioBuffer,
  loadRealVocalSample,
} from './samples.js';
import { AudioEngine } from './audio-engine.js';
import {
  drawMacroWaveform,
  drawMicroWaveform,
  drawFourierSpectrum,
  drawFourierSynthesis,
  drawEpicycles,
  drawPianoRollContour,
  drawPianoVsOriginal,
} from './visualizers.js';

const HARMONIC_COLORS = [
  '#fbbf24',
  '#34d399',
  '#a78bfa',
  '#f472b6',
  '#fb7185',
  '#60a5fa',
  '#2dd4bf',
  '#facc15',
];

const engine = new AudioEngine();

const state = {
  song: null,
  sliceStartSec: 0.62,
  sliceDurMs: 32,
  fourierN: 5,
  sortMode: 'energy', // 'energy' | 'freq'
  manualPianoMidi: null, // null => auto match detected pitch
  epicyclePlaying: true,
  epicyclePhase: 0,
  fourierAnimTimer: null,
  isDraggingMacro: false,
  // Cached slice analysis
  analysis: null,
};

// DOM Elements
const el = {
  songPicker: document.getElementById('song-picker'),
  btnMicRecord: document.getElementById('btn-mic-record'),
  audioUpload: document.getElementById('audio-upload'),
  btnPlay: document.getElementById('btn-play-toggle'),
  modeSwitch: document.getElementById('mode-switch'),
  timeReadout: document.getElementById('time-readout'),
  songDesc: document.getElementById('song-desc'),
  quickJumps: document.getElementById('quick-jumps'),

  canvasMacro: document.getElementById('canvas-macro'),
  canvasMicro: document.getElementById('canvas-micro'),
  sliceDurSlider: document.getElementById('slice-dur-slider'),
  sliceMsLabel: document.getElementById('slice-ms-label'),
  metricTime: document.getElementById('metric-time'),
  metricF0: document.getElementById('metric-f0'),
  metricPeriod: document.getElementById('metric-period'),
  metricNote: document.getElementById('metric-note'),
  metricCents: document.getElementById('metric-cents'),

  fourierNSlider: document.getElementById('fourier-n-slider'),
  fourierNVal: document.getElementById('fourier-n-val'),
  fourierMaxVal: document.getElementById('fourier-max-val'),
  fitScore: document.getElementById('fit-score'),
  btnAnimateFourier: document.getElementById('btn-animate-fourier'),
  btnSortMode: document.getElementById('btn-sort-mode'),
  btnAuditionOrig: document.getElementById('btn-audition-orig'),
  btnAuditionRecon: document.getElementById('btn-audition-recon'),
  canvasSpectrum: document.getElementById('canvas-spectrum'),
  canvasSynthesis: document.getElementById('canvas-synthesis'),
  canvasEpicycle: document.getElementById('canvas-epicycle'),
  btnToggleEpicycle: document.getElementById('btn-toggle-epicycle'),
  harmonicList: document.getElementById('harmonic-list'),
  formulaCards: document.getElementById('formula-cards'),

  canvasPianoRoll: document.getElementById('canvas-pianoroll'),
  canvasCompare: document.getElementById('canvas-compare'),
  compareBadge: document.getElementById('compare-badge'),
  virtualPiano: document.getElementById('virtual-piano'),
  btnAutoMatchKey: document.getElementById('btn-auto-match-key'),
};

const songCache = new Map();

async function loadSong(songId) {
  engine.stopAll();
  stopFourierAnimation();
  updatePlayButton();

  if (songId === 'twinkle-real-vocal') {
    if (!songCache.has(songId)) {
      el.songDesc.textContent = '正在加载并解析《小星星》真实人声清唱音频...';
      try {
        const realSong = await loadRealVocalSample();
        songCache.set(songId, realSong);
      } catch (err) {
        console.warn('Real vocal load failed, falling back to ode-to-joy:', err);
        songId = 'ode-to-joy';
      }
    }
    state.song = songCache.get(songId) || generateBuiltinSong('ode-to-joy', 44100);
  } else {
    if (!songCache.has(songId)) {
      songCache.set(songId, generateBuiltinSong(songId, 44100));
    }
    state.song = songCache.get(songId);
  }

  state.manualPianoMidi = null;
  // Pick a clear pitched note near the start
  const firstEvent = state.song.melodyEvents[1] || state.song.melodyEvents[0];
  const firstVoiced = state.song.contour?.find((f) => f.midi && f.rms > 0.04);
  state.sliceStartSec = firstEvent
    ? firstEvent.start + Math.min(0.14, firstEvent.duration * 0.4)
    : firstVoiced
      ? firstVoiced.time
      : 0.4;

  el.songDesc.textContent = state.song.description;
  renderQuickJumps();
  recomputeSliceAnalysis();
  renderAll();
}

function renderQuickJumps() {
  const events = state.song.melodyEvents || [];
  el.quickJumps.innerHTML = '';
  const sampleCount = Math.min(6, events.length);
  if (sampleCount === 0) return;

  const step = Math.max(1, Math.floor(events.length / sampleCount));
  for (let i = 0; i < events.length && el.quickJumps.children.length < 6; i += step) {
    const ev = events[i];
    const btn = document.createElement('button');
    btn.className = 'jump-btn';
    btn.textContent = `${midiToNoteName(ev.midi)} (${ev.start.toFixed(1)}s)`;
    btn.addEventListener('click', () => {
      state.sliceStartSec = Math.min(
        state.song.duration - state.sliceDurMs / 1000,
        ev.start + Math.min(0.12, ev.duration * 0.35)
      );
      state.manualPianoMidi = null;
      recomputeSliceAnalysis();
      renderAll();
    });
    el.quickJumps.appendChild(btn);
  }
}

function recomputeSliceAnalysis() {
  const song = state.song;
  if (!song) return;

  const sr = song.sampleRate;
  const sliceDurSec = state.sliceDurMs / 1000;
  state.sliceStartSec = Math.max(0, Math.min(song.duration - sliceDurSec - 0.01, state.sliceStartSec));

  const startSample = Math.floor(state.sliceStartSec * sr);
  const rawLen = Math.max(64, Math.floor(sliceDurSec * sr));
  const rawSlice = song.original.subarray(startSample, Math.min(song.original.length, startSample + rawLen));

  let rawRms = 0;
  for (let i = 0; i < rawSlice.length; i++) rawRms += rawSlice[i] * rawSlice[i];
  rawRms = Math.sqrt(rawRms / rawSlice.length);

  // Wider 65ms window centered at slice for accurate YIN pitch & smooth 4096-pt FFT
  const wideHalf = Math.floor(0.032 * sr);
  const centerIdx = startSample + Math.floor(rawLen / 2);
  const wideStart = Math.max(0, centerIdx - wideHalf);
  const wideEnd = Math.min(song.original.length, centerIdx + wideHalf);
  const wideSlice = song.original.subarray(wideStart, wideEnd);

  // Run YIN strictly on the visible slice when >= 28ms so noisy onsets aren't polluted by adjacent vowels
  const pitchWindow = rawSlice.length >= Math.floor(0.028 * sr) ? rawSlice : wideSlice;
  const pitch = rawRms >= 0.018 ? detectPitchYIN(pitchWindow, sr, 75, 1050) : null;
  const origSpectrum = computeMagnitudeSpectrum(wideSlice, sr, 4096, 3000);

  // Exact DFT decomposition on 240-point resampled slice for crisp Fourier series synthesis
  const M = 240;
  const resampledOrig = resampleSlice(song.original, startSample, rawLen, M);
  const dft = decomposeSliceDFT(resampledOrig, M / sliceDurSec);

  const sortedComponents = [...dft.components];
  if (state.sortMode === 'energy') {
    sortedComponents.sort((a, b) => b.energy - a.energy);
  } else {
    sortedComponents.sort((a, b) => a.freq - b.freq);
  }

  const maxComponents = Math.min(36, Math.max(8, sortedComponents.length));
  el.fourierNSlider.max = String(maxComponents);
  el.fourierMaxVal.textContent = String(maxComponents);
  if (state.fourierN > maxComponents) {
    state.fourierN = maxComponents;
    el.fourierNSlider.value = String(maxComponents);
  }
  el.fourierNVal.textContent = String(state.fourierN);

  const reconSlice = synthesizeFromComponents(dft.dc, sortedComponents, state.fourierN, M);
  const fitStats = computeFitStats(resampledOrig, reconSlice);
  const fitPct = fitStats.pct;

  // Build matching Piano Key slice & spectrum for Stage 3 comparison
  const targetMidi = state.manualPianoMidi ?? (pitch ? pitch.nearestMidi : 64);
  const pianoNoteAudio = synthesizePianoNote(targetMidi, sr, 0.24, 0.84);
  // Take steady-state + early attack around 25ms in so it shows rich piano harmonics clearly
  const pOffset = Math.floor(0.022 * sr);
  const pianoRawSlice = pianoNoteAudio.subarray(pOffset, pOffset + rawLen);
  const pianoResampled = resampleSlice(pianoNoteAudio, pOffset, rawLen, M);
  const pianoSpectrum = computeMagnitudeSpectrum(
    pianoNoteAudio.subarray(pOffset, Math.min(pianoNoteAudio.length, pOffset + Math.floor(0.065 * sr))),
    sr,
    4096,
    3000
  );

  state.analysis = {
    rawSlice,
    rawLen,
    rawRms,
    sliceDurSec,
    resampledOrig,
    dft,
    sortedComponents,
    reconSlice,
    fitStats,
    fitPct,
    pitch,
    origSpectrum,
    targetMidi,
    pianoRawSlice,
    pianoResampled,
    pianoSpectrum,
  };

  updateReadouts();
  highlightVirtualPiano(targetMidi);
}

function computeFitStats(orig, recon) {
  let errSum = 0;
  let origSum = 0;
  for (let i = 0; i < orig.length; i++) {
    const d = orig[i] - recon[i];
    errSum += d * d;
    origSum += orig[i] * orig[i];
  }
  if (origSum < 1e-8) return { pct: '0.0000', errSum, origSum };
  const r2 = Math.max(0, 1 - errSum / origSum);
  return { pct: (r2 * 100).toFixed(4), errSum, origSum };
}

function updateReadouts() {
  const { pitch, fitPct, sortedComponents, targetMidi } = state.analysis;

  el.sliceMsLabel.textContent = String(state.sliceDurMs);
  el.metricTime.textContent = `${state.sliceStartSec.toFixed(2)} s`;

  if (pitch) {
    el.metricF0.textContent = `${pitch.freq.toFixed(1)} Hz`;
    el.metricPeriod.textContent = `周期 T₀ = ${(1000 / pitch.freq).toFixed(2)} ms`;
    el.metricNote.textContent = `${pitch.noteName} (${pitch.nearestFreq.toFixed(1)} Hz)`;
    const sign = pitch.cents > 0 ? '+' : '';
    el.metricCents.textContent = `音高偏差：${sign}${pitch.cents} cents（音分）`;
  } else if (state.analysis.rawRms < 0.018) {
    el.metricF0.textContent = '弱信号 / 静音停顿';
    el.metricPeriod.textContent = '当前切片几乎无声，无周期波形';
    el.metricNote.textContent = '--';
    el.metricCents.textContent = '音高偏差：--';
  } else {
    el.metricF0.textContent = '非周期 / 瞬态起音';
    el.metricPeriod.textContent = '清辅音摩擦或音头过渡，尚未形成稳定周期';
    el.metricNote.textContent = '--';
    el.metricCents.textContent = '音高偏差：--';
  }

  el.fitScore.textContent = `${fitPct}%`;

  const matchLabel = state.manualPianoMidi ? '手动选择' : '自动匹配';
  const targetFreq = midiToFreq(targetMidi);
  el.compareBadge.textContent = `${matchLabel}：${midiToNoteName(targetMidi)} (${targetFreq.toFixed(1)} Hz)`;

  // Render Harmonic list table
  const maxAmp = Math.max(0.01, ...sortedComponents.slice(0, 14).map((c) => c.amp));
  el.harmonicList.innerHTML = '';
  const listCount = Math.min(14, sortedComponents.length);
  const f0 = pitch ? pitch.freq : null;

  for (let i = 0; i < listCount; i++) {
    const c = sortedComponents[i];
    const row = document.createElement('div');
    row.className = 'harmonic-row' + (i >= state.fourierN ? ' inactive' : '');
    const color = HARMONIC_COLORS[i % HARMONIC_COLORS.length];
    const pct = Math.min(100, Math.round((c.amp / maxAmp) * 100));
    const ratio = f0 ? (c.freq / f0).toFixed(1) + '×f₀' : `k=${c.k}`;
    const phaseSign = c.phase >= 0 ? '+' : '';

    row.innerHTML = `
      <span class="mono" style="color:${color}">#${i + 1}</span>
      <span class="mono">${c.freq.toFixed(1)}Hz</span>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${color}"></div></div>
      <span class="mono" style="color:#cbd5e1">A=${c.amp.toFixed(3)} φ=${phaseSign}${c.phase.toFixed(2)}</span>
      <span class="mono" style="color:#94a3b8;text-align:right">${ratio}</span>
    `;
    el.harmonicList.appendChild(row);
  }

  renderFormulaCards();
}

function renderFormulaCards() {
  if (!el.formulaCards || !state.analysis || !state.song) return;
  const {
    rawLen,
    rawRms,
    sliceDurSec,
    dft,
    sortedComponents,
    fitStats,
    pitch,
    origSpectrum,
    targetMidi,
  } = state.analysis;

  const sr = state.song.sampleRate;
  const dtUs = (1e6 / sr).toFixed(2);
  const deltaF = 1 / sliceDurSec;
  const c1 = sortedComponents[0];
  const c2 = sortedComponents[1];
  const c3 = sortedComponents[2];
  const targetFreq = midiToFreq(targetMidi);
  const targetName = midiToNoteName(targetMidi);

  const topFormulaTerms = [c1, c2, c3]
    .filter(Boolean)
    .map((c) => {
      const sign = c.phase >= 0 ? '+' : '-';
      return `${c.amp.toFixed(3)}·cos(2π·${c.freq.toFixed(1)}t ${sign} ${Math.abs(c.phase).toFixed(2)})`;
    })
    .join(' + ');

  const pitchFormulaLive = pitch
    ? `当前实测：f₀ = ${sr} / ${pitch.tau.toFixed(2)} = ${pitch.freq.toFixed(2)} Hz；T₀ = 1000 / ${pitch.freq.toFixed(2)} = ${(1000 / pitch.freq).toFixed(2)} ms`
    : '当前切片为静音或非周期辅音（无稳定周期 τ，故暂不计算 f₀）';

  const midiFormulaLive = pitch
    ? `当前实测：m = 69 + 12·log₂(${pitch.freq.toFixed(1)}/440) = ${pitch.exactMidi.toFixed(2)} → 最近键 ${pitch.noteName}(#${pitch.nearestMidi}, ${pitch.nearestFreq.toFixed(1)}Hz)，偏差 ${pitch.cents >= 0 ? '+' : ''}${pitch.cents} cents`
    : `对比琴键 ${targetName}（MIDI #${targetMidi}）：f_key = 440 × 2^((${targetMidi}-69)/12) = ${targetFreq.toFixed(2)} Hz`;

  const dftLive1 = c1
    ? `最强分量 k=${c1.k}：fₖ = ${c1.k}×${deltaF.toFixed(2)} = ${c1.freq.toFixed(2)} Hz；投影得 a=${c1.a.toFixed(4)}, b=${c1.b.toFixed(4)} → A=√(a²+b²)=${c1.amp.toFixed(4)}，φ=${c1.phase.toFixed(2)} rad`
    : '暂无有效分量';

  const pianoB = 0.00014 * Math.pow(Math.max(0.4, Math.min(2.5, targetFreq / 261.63)), 0.7);
  const f3Piano = 3 * targetFreq * Math.sqrt(1 + pianoB * 9);

  const cards = [
    {
      title: '1. 数字采样与切片点数',
      unit: 'Hz / ms / samples / 无量纲',
      eq: 'N_raw = ⌊(ΔT_ms / 1000) · fₛ⌋ ,   RMS = √( (1/N) Σ x[n]² )',
      units: 'fₛ 为采样率 (Hz)；Δt = 1/fₛ 为采样间隔 (μs)；x[n] ∈ [-1, 1] 为归一化声压振幅（无量纲）。',
      live: `当前代入：fₛ=${sr} Hz (Δt=${dtUs} μs)，ΔT=${state.sliceDurMs} ms → N_raw=${rawLen} samples；当前切片 RMS=${rawRms.toFixed(4)}`,
    },
    {
      title: '2. 怎么选取傅里叶频率 fₖ？（网格化）',
      unit: 'Δf (Hz) · s',
      eq: 'Δf = 1 / ΔT_sec ,   fₖ = k · Δf   (k = 1, 2, …, M/2)',
      units: 'ΔT_sec 为窗口时长 (s)；频率不是乱选，而是以窗口倒数为步长等距排列；M=240 为重采样点数。',
      live: `当前代入：ΔT=${sliceDurSec.toFixed(3)} s → 基准步长 Δf = 1/${sliceDurSec.toFixed(3)} = ${deltaF.toFixed(2)} Hz；可选频率为 ${deltaF.toFixed(1)}, ${(2 * deltaF).toFixed(1)}, ${(3 * deltaF).toFixed(1)} … Hz`,
    },
    {
      title: '3. 怎么计算每个 fₖ 的振幅 Aₖ 与相位 φₖ？',
      unit: 'Aₖ 无量纲 · φₖ 弧度 (rad)',
      eq: 'aₖ=(2/M)Σx[n]cos(2πkn/M), bₖ=(2/M)Σx[n]sin(2πkn/M) → Aₖ=√(aₖ²+bₖ²), φₖ=atan2(-bₖ,aₖ)',
      units: '把切片和标准 cos/sin 波做正交点乘投影，互不干扰地“筛”出每个频率的成分；φₖ 决定波峰左右起点（单位 rad，2π≈6.283 rad）。',
      live: dftLive1,
    },
    {
      title: '4. 当前切片的傅里叶展开实式（前 3 项）',
      unit: 't (s) · Hz · rad',
      eq: 'x_N(t) = c₀ + Σᵢ₌₁ᴺ Aᵢ · cos(2π fᵢ t + φᵢ)',
      units: 'c₀ 为直流偏置（均值）；按能量排序后依次叠加前 N 项即可拼出原波形。',
      live: `x(t) ≈ ${dft.dc.toFixed(4)} + ${topFormulaTerms || '0'} + …（当前保留 N=${state.fourierN} 项）`,
    },
    {
      title: '5. YIN 基频与周期换算',
      unit: 'samples · Hz · ms',
      eq: 'f₀ = fₛ / τ_best ,   T₀ = (1000 / f₀) ms',
      units: 'τ_best 为 YIN 差分最小时滞（单位：采样点数 samples，经抛物线插值可带小数）；f₀ 为基频 (Hz)；T₀ 为单周期时长 (ms)。',
      live: pitchFormulaLive,
    },
    {
      title: '6. 十二平均律（频率 ↔ 琴键 ↔ 音分）',
      unit: 'semitones · Hz · cents',
      eq: 'm = 69 + 12·log₂(f₀/440) ,  f_key = 440·2^((m_key-69)/12) ,  cents = 1200·log₂(f₀/f_key)',
      units: 'A4=69 号键=440 Hz；1 个半音=100 cents（音分），人耳通常能分辨约 ±5~10 cents 的音准差异。',
      live: midiFormulaLive,
    },
    {
      title: '7. 4096 点 FFT 频谱分辨率与加窗',
      unit: 'Hz/bin · bins',
      eq: 'Δf_FFT = fₛ / N_FFT ,   w[n] = 0.5 · (1 - cos(2πn / (L-1)))',
      units: '频谱图使用 L≈2866 点汉宁窗 w[n] 补零到 N_FFT=4096 点，用于抑制截断毛刺并细化频率刻度。',
      live: `当前代入：Δf_FFT = ${sr} / 4096 = ${origSpectrum.binHz.toFixed(2)} Hz/bin；频谱主峰位于 ${origSpectrum.peakFreq.toFixed(1)} Hz（幅值 ${origSpectrum.peakMag.toFixed(3)}）`,
    },
    {
      title: '8. 波形拟合度 R² 与钢琴弦物理建模',
      unit: '% · 能量无量纲 · s',
      eq: 'R² = (1 - Σ(x-x_N)² / Σx²) × 100% ,   f_piano,k = k·f₀·√(1 + B·k²)',
      units: 'R² 衡量剩余误差能量占总能量比例；钢琴高次泛音因钢弦刚度 B 略微偏高（非谐波性），使音色比纯正弦更清亮真实。',
      live: `拟合代入：R² = (1 - ${fitStats.errSum.toFixed(4)}/${fitStats.origSum.toFixed(4)})×100% = ${fitStats.pct}%；${targetName} 键第3泛音 f₃=${f3Piano.toFixed(1)} Hz (B=${pianoB.toFixed(5)})`,
    },
  ];

  el.formulaCards.innerHTML = '';
  for (const card of cards) {
    const div = document.createElement('div');
    div.className = 'formula-card';
    div.innerHTML = `
      <div class="formula-title">
        <span>${card.title}</span>
        <span class="formula-unit-pill">${card.unit}</span>
      </div>
      <div class="formula-eq">${card.eq}</div>
      <div class="formula-units">${card.units}</div>
      <div class="formula-live">${card.live}</div>
    `;
    el.formulaCards.appendChild(div);
  }
}

function renderAll() {
  if (!state.song || !state.analysis) return;
  const playhead = engine.isPlaying ? engine.getCurrentTime() : -1;
  const sliceDurSec = state.sliceDurMs / 1000;
  const a = state.analysis;

  drawMacroWaveform(
    el.canvasMacro,
    state.song,
    state.sliceStartSec,
    sliceDurSec,
    playhead,
    engine.playbackMode
  );
  drawMicroWaveform(el.canvasMicro, a.rawSlice, state.song.sampleRate, a.pitch);
  drawFourierSpectrum(
    el.canvasSpectrum,
    a.origSpectrum,
    a.pitch,
    2800,
    a.sortedComponents.slice(0, state.fourierN)
  );
  drawFourierSynthesis(
    el.canvasSynthesis,
    a.resampledOrig,
    a.reconSlice,
    a.sortedComponents,
    state.fourierN,
    true
  );
  drawEpicycles(
    el.canvasEpicycle,
    a.dft.dc,
    a.sortedComponents,
    state.fourierN,
    a.resampledOrig,
    state.epicyclePhase
  );
  drawPianoRollContour(el.canvasPianoRoll, state.song, state.sliceStartSec, playhead);
  drawPianoVsOriginal(
    el.canvasCompare,
    a.resampledOrig,
    a.pianoResampled,
    a.origSpectrum.bins,
    a.pianoSpectrum.bins,
    a.pitch ? a.pitch.freq : midiToFreq(a.targetMidi),
    2600
  );

  const cur = engine.isPlaying ? playhead : state.sliceStartSec;
  el.timeReadout.textContent = `${cur.toFixed(2)}s / ${state.song.duration.toFixed(2)}s`;
}

// Build interactive Virtual Piano Keyboard (C2 = 36 to E5 = 76)
function buildVirtualPiano() {
  const startMidi = 36;
  const endMidi = 76;
  const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);

  el.virtualPiano.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'piano-octave-wrap';

  let whiteIndex = 0;
  for (let m = startMidi; m <= endMidi; m++) {
    const black = isBlack(m);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.midi = String(m);
    btn.title = `${midiToNoteName(m)} (${midiToFreq(m).toFixed(1)} Hz)`;

    if (!black) {
      btn.className = 'key-white';
      btn.textContent = m % 12 === 0 ? midiToNoteName(m) : midiToNoteName(m).replace(/\d/, '');
      wrap.appendChild(btn);
      whiteIndex++;
    } else {
      btn.className = 'key-black';
      // Position over border between previous white key and next white key
      btn.style.left = `${whiteIndex * 42 - 13}px`;
      wrap.appendChild(btn);
    }

    btn.addEventListener('click', () => {
      state.manualPianoMidi = m;
      engine.playPianoKey(m, 1.05);
      recomputeSliceAnalysis();
      renderAll();
      btn.classList.add('active-play');
      setTimeout(() => btn.classList.remove('active-play'), 240);
    });
  }

  el.virtualPiano.appendChild(wrap);
}

function highlightVirtualPiano(matchMidi, playingMidis = []) {
  const keys = el.virtualPiano.querySelectorAll('[data-midi]');
  const playSet = new Set(playingMidis);
  keys.forEach((k) => {
    const m = Number(k.dataset.midi);
    k.classList.toggle('active-match', m === matchMidi);
    k.classList.toggle('active-play', playSet.has(m));
  });
}

function updatePlayButton() {
  el.btnPlay.textContent = engine.isPlaying ? '⏸ 暂停' : '▶ 播放';
}

function stopFourierAnimation() {
  if (state.fourierAnimTimer) {
    clearInterval(state.fourierAnimTimer);
    state.fourierAnimTimer = null;
    el.btnAnimateFourier.textContent = '▶ 演示逐阶展开';
  }
}

// Animation Loop (Epicycles + Live Playback Playhead)
let lastFrameTime = performance.now();
function tick(now) {
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  let needsRedraw = false;

  if (state.epicyclePlaying && state.analysis) {
    state.epicyclePhase = (state.epicyclePhase + dt * 0.28) % 1;
    drawEpicycles(
      el.canvasEpicycle,
      state.analysis.dft.dc,
      state.analysis.sortedComponents,
      state.fourierN,
      state.analysis.resampledOrig,
      state.epicyclePhase
    );
  }

  if (engine.isPlaying && state.song) {
    const t = engine.getCurrentTime();
    const sliceDurSec = state.sliceDurMs / 1000;
    drawMacroWaveform(el.canvasMacro, state.song, state.sliceStartSec, sliceDurSec, t, engine.playbackMode);
    drawPianoRollContour(el.canvasPianoRoll, state.song, state.sliceStartSec, t);
    el.timeReadout.textContent = `${t.toFixed(2)}s / ${state.song.duration.toFixed(2)}s`;

    // Highlight currently sounding piano notes during playback
    const activeMidis = [];
    for (const ev of state.song.melodyEvents || []) {
      if (t >= ev.start && t <= ev.start + ev.duration) activeMidis.push(ev.midi);
    }
    highlightVirtualPiano(state.analysis?.targetMidi, activeMidis);
  }

  if (needsRedraw) renderAll();
  requestAnimationFrame(tick);
}

// Event Bindings
function bindEvents() {
  // Built-in song switcher
  el.songPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-song]');
    if (!btn) return;
    el.songPicker.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    loadSong(btn.dataset.song);
  });

  // Upload custom audio file
  el.audioUpload.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ctx = engine.ensureContext();
      const arrBuf = await file.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(arrBuf);
      engine.stopAll();
      updatePlayButton();

      el.songPicker.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      e.target.closest('.chip').classList.add('active');

      state.song = buildUploadedSongData(audioBuf, file.name);
      state.manualPianoMidi = null;
      const firstVoiced = state.song.contour.find((f) => f.midi);
      state.sliceStartSec = firstVoiced ? firstVoiced.time : 0.2;

      el.songDesc.textContent = state.song.description;
      renderQuickJumps();
      recomputeSliceAnalysis();
      renderAll();
    } catch (err) {
      alert('无法解码该音频文件，请尝试常见 MP3 / WAV / OGG 格式。');
      console.error(err);
    }
  });

  // Live Microphone Singing Recorder
  let micRecorder = null;
  let micStream = null;
  let micTimer = null;

  const stopMicRecording = () => {
    if (micTimer) {
      clearTimeout(micTimer);
      micTimer = null;
    }
    if (micRecorder && micRecorder.state === 'recording') {
      micRecorder.stop();
    }
    el.btnMicRecord.classList.remove('recording');
    el.btnMicRecord.textContent = '🎤 唱一句（麦克风）';
  };

  el.btnMicRecord.addEventListener('click', async () => {
    if (micRecorder && micRecorder.state === 'recording') {
      stopMicRecording();
      return;
    }
    try {
      engine.stopAll();
      updatePlayButton();
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      micRecorder = new MediaRecorder(micStream);

      micRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      micRecorder.onstop = async () => {
        micStream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: micRecorder.mimeType || 'audio/webm' });
        try {
          const ctx = engine.ensureContext();
          const arrBuf = await blob.arrayBuffer();
          const audioBuf = await ctx.decodeAudioData(arrBuf);

          el.songPicker.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
          el.btnMicRecord.classList.add('active');

          state.song = buildSongFromAudioBuffer(audioBuf, {
            id: 'mic-' + Date.now(),
            title: '🎤 你的实时清唱 / 哼唱录音',
            subtitle: `真人麦克风录音 · ${Math.min(8, audioBuf.duration).toFixed(1)}s`,
            description:
              '这是你刚刚录下的人声！系统已经切出你的声波、展开成傅里叶正弦波，并把你的哼唱音高轨迹映射成钢琴键——立刻点上方播放切换听“钢琴模拟你唱的调子”！',
            maxDurationSec: 8,
            trimLeadingSilence: true,
            isUploaded: true,
          });
          state.manualPianoMidi = null;
          const firstVoiced = state.song.contour.find((f) => f.midi && f.rms > 0.04);
          state.sliceStartSec = firstVoiced ? firstVoiced.time : 0.2;

          el.songDesc.textContent = state.song.description;
          renderQuickJumps();
          recomputeSliceAnalysis();
          renderAll();
        } catch (decodeErr) {
          alert('录音解码失败，请重试或改用本地音频上传。');
          console.error(decodeErr);
        }
      };

      micRecorder.start();
      el.btnMicRecord.classList.add('recording');
      el.btnMicRecord.textContent = '⏹ 正在录音…（再点停止）';
      micTimer = setTimeout(stopMicRecording, 5500);
    } catch (err) {
      alert('无法访问麦克风，请在浏览器地址栏允许麦克风权限。');
      console.error(err);
    }
  });

  // Play/Pause
  el.btnPlay.addEventListener('click', () => {
    if (!state.song) return;
    if (engine.isPlaying) {
      engine.stopTrack();
    } else {
      engine.playTrack(state.song, engine.playbackMode, 0);
    }
    updatePlayButton();
    renderAll();
  });

  engine.onEnded = () => {
    updatePlayButton();
    highlightVirtualPiano(state.analysis?.targetMidi, []);
    renderAll();
  };

  // Mode Switcher
  const setMode = (mode) => {
    engine.playbackMode = mode;
    el.modeSwitch.querySelectorAll('.mode-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    if (engine.isPlaying) {
      const cur = engine.getCurrentTime();
      engine.playTrack(state.song, mode, cur < state.song.duration - 0.1 ? cur : 0);
    }
    renderAll();
  };

  el.modeSwitch.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if (btn) setMode(btn.dataset.mode);
  });

  document.querySelectorAll('.mode-shortcut').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      setMode(mode);
      engine.playTrack(state.song, mode, 0);
      updatePlayButton();
    });
  });

  // Macro waveform drag/click to move Time-Slice Lens
  const updateSliceFromPointer = (clientX, canvas) => {
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    state.sliceStartSec = ratio * state.song.duration;
    state.manualPianoMidi = null;
    recomputeSliceAnalysis();
    renderAll();
  };

  el.canvasMacro.addEventListener('pointerdown', (e) => {
    state.isDraggingMacro = true;
    el.canvasMacro.setPointerCapture(e.pointerId);
    updateSliceFromPointer(e.clientX, el.canvasMacro);
  });
  el.canvasMacro.addEventListener('pointermove', (e) => {
    if (state.isDraggingMacro) updateSliceFromPointer(e.clientX, el.canvasMacro);
  });
  el.canvasMacro.addEventListener('pointerup', () => {
    state.isDraggingMacro = false;
  });

  // Clicking Piano Roll also jumps slice
  el.canvasPianoRoll.addEventListener('click', (e) => {
    const rect = el.canvasPianoRoll.getBoundingClientRect();
    const padL = 38;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / (rect.width - padL)));
    state.sliceStartSec = ratio * state.song.duration;
    state.manualPianoMidi = null;
    recomputeSliceAnalysis();
    renderAll();
  });

  // Slice duration slider
  el.sliceDurSlider.addEventListener('input', (e) => {
    state.sliceDurMs = Number(e.target.value);
    recomputeSliceAnalysis();
    renderAll();
  });

  // Fourier N slider
  el.fourierNSlider.addEventListener('input', (e) => {
    stopFourierAnimation();
    state.fourierN = Number(e.target.value);
    el.fourierNVal.textContent = String(state.fourierN);
    const { dft, sortedComponents, resampledOrig } = state.analysis;
    state.analysis.reconSlice = synthesizeFromComponents(dft.dc, sortedComponents, state.fourierN, resampledOrig.length);
    state.analysis.fitStats = computeFitStats(resampledOrig, state.analysis.reconSlice);
    state.analysis.fitPct = state.analysis.fitStats.pct;
    updateReadouts();
    renderAll();
  });

  // Animate Fourier expansion 1 -> max
  el.btnAnimateFourier.addEventListener('click', () => {
    if (state.fourierAnimTimer) {
      stopFourierAnimation();
      return;
    }
    const maxN = Number(el.fourierNSlider.max);
    state.fourierN = 1;
    el.btnAnimateFourier.textContent = '⏸ 停止动画';

    const applyN = () => {
      el.fourierNSlider.value = String(state.fourierN);
      el.fourierNVal.textContent = String(state.fourierN);
      const { dft, sortedComponents, resampledOrig } = state.analysis;
      state.analysis.reconSlice = synthesizeFromComponents(dft.dc, sortedComponents, state.fourierN, resampledOrig.length);
      state.analysis.fitStats = computeFitStats(resampledOrig, state.analysis.reconSlice);
      state.analysis.fitPct = state.analysis.fitStats.pct;
      updateReadouts();
      renderAll();
    };
    applyN();

    state.fourierAnimTimer = setInterval(() => {
      if (state.fourierN >= maxN) {
        stopFourierAnimation();
        return;
      }
      state.fourierN++;
      applyN();
    }, 230);
  });

  // Sort mode toggle
  el.btnSortMode.addEventListener('click', () => {
    state.sortMode = state.sortMode === 'energy' ? 'freq' : 'energy';
    el.btnSortMode.textContent =
      state.sortMode === 'energy' ? '排序：按能量从主到次' : '排序：按频率从低到高';
    recomputeSliceAnalysis();
    renderAll();
  });

  // Audition original slice vs N-harmonic Fourier reconstruction
  el.btnAuditionOrig.addEventListener('click', () => {
    if (!state.analysis) return;
    engine.auditionSlice(state.analysis.rawSlice, state.song.sampleRate, 1.3);
    updatePlayButton();
  });

  el.btnAuditionRecon.addEventListener('click', () => {
    if (!state.analysis) return;
    // Resample 240-pt reconstruction back to exact original slice sample length so pitch matches!
    const reconAtSR = resampleSlice(
      state.analysis.reconSlice,
      0,
      state.analysis.reconSlice.length,
      state.analysis.rawSlice.length
    );
    engine.auditionSlice(reconAtSR, state.song.sampleRate, 1.3);
    updatePlayButton();
  });

  el.btnToggleEpicycle.addEventListener('click', () => {
    state.epicyclePlaying = !state.epicyclePlaying;
    el.btnToggleEpicycle.textContent = state.epicyclePlaying ? '暂停旋转' : '继续旋转';
  });

  el.btnAutoMatchKey.addEventListener('click', () => {
    state.manualPianoMidi = null;
    recomputeSliceAnalysis();
    renderAll();
  });

  window.addEventListener('resize', () => renderAll());

  // Keep sticky Fourier toolbar positioned cleanly below topbar at any window width
  const topbarEl = document.getElementById('topbar');
  if (topbarEl && typeof ResizeObserver !== 'undefined') {
    const syncTopbarHeight = () => {
      document.documentElement.style.setProperty('--topbar-h', `${topbarEl.offsetHeight}px`);
    };
    syncTopbarHeight();
    new ResizeObserver(syncTopbarHeight).observe(topbarEl);
  }
}

// Init
buildVirtualPiano();
bindEvents();
loadSong('twinkle-real-vocal');
requestAnimationFrame(tick);
