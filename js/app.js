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
  const fitPct = computeFitSimilarity(resampledOrig, reconSlice);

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
    rawRms,
    resampledOrig,
    dft,
    sortedComponents,
    reconSlice,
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

function computeFitSimilarity(orig, recon) {
  let errSum = 0;
  let origSum = 0;
  for (let i = 0; i < orig.length; i++) {
    const d = orig[i] - recon[i];
    errSum += d * d;
    origSum += orig[i] * orig[i];
  }
  if (origSum < 1e-8) return '0.0000';
  const r2 = Math.max(0, 1 - errSum / origSum);
  return (r2 * 100).toFixed(4);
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

    row.innerHTML = `
      <span class="mono" style="color:${color}">#${i + 1}</span>
      <span class="mono">${c.freq.toFixed(0)} Hz</span>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${color}"></div></div>
      <span class="mono" style="color:#94a3b8;text-align:right">${ratio}</span>
    `;
    el.harmonicList.appendChild(row);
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
    state.analysis.fitPct = computeFitSimilarity(resampledOrig, state.analysis.reconSlice);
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
      state.analysis.fitPct = computeFitSimilarity(resampledOrig, state.analysis.reconSlice);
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
