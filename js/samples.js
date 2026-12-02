/**
 * Built-in recognizable musical sample clips + pitch contour analyzer.
 * Each clip synthesizes an authentic, harmonic-rich melody (no external URLs/CORS issues)
 * paired with matching Piano Melody & Piano Chord tracks for Stage 3 comparison.
 */
import { midiToFreq, detectPitchYIN } from './fourier.js';
import { renderPianoEvents, quantizeContourToPianoEvents } from './piano-synth.js';

export const BUILTIN_SONGS = [
  {
    id: 'ode-to-joy',
    title: '《欢乐颂》人声哼唱片段',
    subtitle: 'Ode to Joy · 温暖共振峰 + 自然颤音与轻微音准飘移',
    description:
      '模拟真人哼唱/弦乐拉奏这段经典旋律：包含丰富的泛音与共振峰，同时带有约 ±15 音分的自然音准起伏，非常适合观察波形、拆解傅里叶泛音，并看钢琴如何用离散琴键精确模拟它的调子。',
    bpm: 112,
    timbre: 'vocal',
    // [midi, beats, centsOffset]
    melody: [
      [64, 1, 0],     // E4
      [64, 1, -14],   // E4 (slightly flat)
      [65, 1, +10],   // F4
      [67, 1, 0],     // G4
      [67, 1, -8],    // G4
      [65, 1, 0],     // F4
      [64, 1, +15],   // E4 (slightly sharp)
      [62, 1, -12],   // D4
      [60, 1, 0],     // C4
      [60, 1, -6],    // C4
      [62, 1, +8],    // D4
      [64, 1, 0],     // E4
      [64, 1.5, -10], // E4.
      [62, 0.5, 0],   // D4
      [62, 2, 0],     // D4 -
    ],
    // [midis[], startBeat, durationBeats]
    chords: [
      [[48, 55, 60], 0, 2],    // C
      [[43, 50, 55], 2, 2],    // G
      [[48, 55, 60], 4, 2],    // C
      [[43, 50, 55], 6, 2],    // G
      [[48, 55, 60], 8, 2],    // C
      [[45, 52, 57], 10, 2],   // Am
      [[41, 48, 53], 12, 1.5], // F
      [[43, 50, 55], 13.5, 2.5], // G
    ],
  },
  {
    id: 'jasmine-flower',
    title: '《茉莉花》竹笛旋律片段',
    subtitle: 'Jasmine Flower · 清亮奇次泛音与吹奏起音滑音',
    description:
      '中国经典五声音阶旋律。竹笛波形富含第 1、3、5 阶奇次泛音并带有轻微气声与滑音（上滑至目标音高），在傅里叶频谱上特征鲜明；钢琴虽没有滑音，却能通过十二平均律琴键把调子稳稳复现出来。',
    bpm: 96,
    timbre: 'flute',
    melody: [
      [64, 1, 0],     // E4
      [64, 0.5, -10], // E4
      [67, 0.5, 0],   // G4
      [69, 1, +8],    // A4
      [72, 1, 0],     // C5
      [72, 0.5, 0],   // C5
      [69, 0.5, -12], // A4
      [67, 1.5, 0],   // G4.
      [67, 0.5, 0],   // G4
      [69, 1, +6],    // A4
      [67, 2, 0],     // G4 -
    ],
    chords: [
      [[48, 55, 60], 0, 2],  // C
      [[45, 52, 57], 2, 2],  // Am
      [[41, 48, 53], 4, 1],  // F
      [[48, 55, 60], 5, 1],  // C
      [[43, 50, 55], 6, 4],  // G
    ],
  },
  {
    id: 'canon-missing-f0',
    title: '《卡农》缺失基频对比片段',
    subtitle: 'Canon in D · 模拟手机小喇叭/削弱基频信号',
    description:
      '物理声学奇观演示！这段旋律人为将基频 f0 削弱到只剩 12%，只保留 2f0、3f0、4f0、5f0 等高次泛音。你会发现虽然基频几乎消失，人耳依然能听出《卡农》的调子——而钢琴的厚实基频与和弦能瞬间把它“补全”并精准模拟！',
    bpm: 92,
    timbre: 'missing_f0',
    melody: [
      [66, 1.5, 0], // F#4
      [64, 1.5, 0], // E4
      [62, 1.5, 0], // D4
      [61, 1.5, 0], // C#4
      [59, 1.5, 0], // B3
      [57, 1.5, 0], // A3
      [59, 1.5, 0], // B3
      [61, 1.5, 0], // C#4
    ],
    chords: [
      [[50, 57, 62], 0, 1.5],   // D
      [[45, 52, 57], 1.5, 1.5], // A
      [[47, 54, 59], 3, 1.5],   // Bm
      [[42, 49, 54], 4.5, 1.5], // F#m
      [[43, 50, 55], 6, 1.5],   // G
      [[50, 57, 62], 7.5, 1.5], // D
      [[43, 50, 55], 9, 1.5],   // G
      [[45, 52, 57], 10.5, 1.5], // A
    ],
  },
];

/**
 * Synthesize one of the built-in songs and its paired piano simulation tracks.
 */
export function generateBuiltinSong(songId, sampleRate = 44100) {
  const spec = BUILTIN_SONGS.find((s) => s.id === songId) || BUILTIN_SONGS[0];
  const secPerBeat = 60 / spec.bpm;

  let totalBeats = 0;
  for (const [, beats] of spec.melody) totalBeats += beats;
  const totalDuration = totalBeats * secPerBeat + 0.35;
  const totalSamples = Math.ceil(totalDuration * sampleRate);

  const original = new Float32Array(totalSamples);
  const melodyEvents = [];
  const chordEvents = [];

  let cursorBeat = 0;
  for (const [midi, beats, centsOffset] of spec.melody) {
    const startSec = cursorBeat * secPerBeat;
    const durSec = beats * secPerBeat;
    melodyEvents.push({
      midi,
      start: startSec,
      duration: durSec * 0.94,
      velocity: 0.8,
    });

    renderExpressiveNote(original, sampleRate, {
      midi,
      startSec,
      durSec,
      centsOffset: centsOffset || 0,
      timbre: spec.timbre,
    });

    cursorBeat += beats;
  }

  for (const [midis, startBeat, durBeats] of spec.chords) {
    const startSec = startBeat * secPerBeat;
    const durSec = durBeats * secPerBeat;
    midis.forEach((m, idx) => {
      chordEvents.push({
        midi: m,
        start: startSec + idx * 0.015, // subtle natural arpeggio
        duration: durSec * 0.96,
        velocity: idx === 0 ? 0.44 : 0.34,
      });
    });
  }

  // Normalize original track smoothly
  normalizeBuffer(original, 0.78);

  const pianoMelody = renderPianoEvents(melodyEvents, sampleRate, totalDuration);
  const pianoFull = renderPianoEvents([...melodyEvents, ...chordEvents], sampleRate, totalDuration);

  const contour = analyzePitchContour(original, sampleRate);

  return {
    id: spec.id,
    title: spec.title,
    subtitle: spec.subtitle,
    description: spec.description,
    sampleRate,
    duration: totalDuration,
    original,
    pianoMelody,
    pianoFull,
    melodyEvents,
    chordEvents,
    contour,
    isUploaded: false,
  };
}

/**
 * Render an expressive single melody note into buffer (vocal formant / bamboo flute / missing-f0).
 */
function renderExpressiveNote(buffer, sampleRate, { midi, startSec, durSec, centsOffset, timbre }) {
  const startIdx = Math.floor(startSec * sampleRate);
  const noteSamples = Math.floor(durSec * sampleRate);
  const baseFreq = midiToFreq(midi) * Math.pow(2, centsOffset / 1200);

  let phase = 0;
  let noiseSeed = (midi * 17 + startIdx) % 99991;
  const rand = () => {
    noiseSeed = (noiseSeed * 48271) % 2147483647;
    return noiseSeed / 2147483647 - 0.5;
  };

  for (let i = 0; i < noteSamples; i++) {
    const idx = startIdx + i;
    if (idx >= buffer.length) break;

    const t = i / sampleRate;
    const normT = i / noteSamples;

    // Smooth ADSR envelope
    const attack = Math.min(1, t / (timbre === 'flute' ? 0.055 : 0.035));
    const release = Math.min(1, (durSec - t) / 0.06);
    const env = Math.max(0, attack * release);

    // Expressive vibrato + slight pitch scoop
    const vibDepth = timbre === 'missing_f0' ? 0.002 : 0.0075;
    const vibRamp = Math.min(1, t / 0.18);
    const vibrato = 1 + vibDepth * vibRamp * Math.sin(2 * Math.PI * 5.2 * t);
    const scoop = timbre === 'flute' ? 1 - 0.035 * Math.exp(-t / 0.045) : 1;

    const instFreq = baseFreq * vibrato * scoop;
    phase += (2 * Math.PI * instFreq) / sampleRate;

    let val = 0;
    if (timbre === 'vocal') {
      // Rich harmonic series shaped by warm vocal vowel formants (~650Hz, ~1250Hz)
      for (let k = 1; k <= 12; k++) {
        const f = k * instFreq;
        const formant1 = Math.exp(-Math.pow((f - 650) / 360, 2));
        const formant2 = 0.55 * Math.exp(-Math.pow((f - 1300) / 420, 2));
        const baseSlope = 1 / Math.pow(k, 0.95);
        const amp = baseSlope * (0.45 + 0.85 * formant1 + formant2);
        val += amp * Math.sin(k * phase + 0.18 * k);
      }
      val *= 0.28;
    } else if (timbre === 'flute') {
      // Bamboo flute: strong fundamental + odd harmonics (3, 5) + gentle breath noise
      const h1 = 1.0 * Math.sin(phase);
      const h2 = 0.22 * Math.sin(2 * phase + 0.4);
      const h3 = 0.42 * Math.sin(3 * phase + 0.2);
      const h4 = 0.08 * Math.sin(4 * phase);
      const h5 = 0.16 * Math.sin(5 * phase + 0.6);
      const breath = rand() * 0.08 * (1 + 1.2 * Math.exp(-t / 0.08));
      val = 0.42 * (h1 + h2 + h3 + h4 + h5) + breath;
    } else {
      // Missing fundamental demo: f0 attenuated to 12%, upper harmonics strong!
      const h1 = 0.12 * Math.sin(phase);
      const h2 = 0.85 * Math.sin(2 * phase + 0.2);
      const h3 = 0.92 * Math.sin(3 * phase + 0.5);
      const h4 = 0.62 * Math.sin(4 * phase + 0.1);
      const h5 = 0.45 * Math.sin(5 * phase + 0.8);
      const h6 = 0.25 * Math.sin(6 * phase);
      val = 0.24 * (h1 + h2 + h3 + h4 + h5 + h6);
    }

    buffer[idx] += val * env;
  }
}

/**
 * Load the bundled real CC0 human singing recording ("Twinkle, Twinkle, Little Star" a cappella),
 * trim leading silence, take the first ~11.5s verse, and build matching piano simulation tracks.
 */
export async function loadRealVocalSample() {
  const resp = await fetch('./assets/twinkle-vocal.ogg');
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const arrBuf = await resp.arrayBuffer();
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const decoderCtx = new OfflineCtx(1, 1, 44100);
  const audioBuffer = await decoderCtx.decodeAudioData(arrBuf);

  return buildSongFromAudioBuffer(audioBuffer, {
    id: 'twinkle-real-vocal',
    title: '《小星星》真人清唱片段（CC0 真实人声）',
    subtitle: '真实清唱人声 · 包含咬字辅音、元音共振峰与自然音高起伏',
    description:
      '这是真实人类无伴奏清唱的《小星星》第一段（CC0 公共领域录音）。你可以听到清晰的呼吸、咬字辅音、真声带振动与微小的自然音准漂移——然后通过傅里叶展开听它如何从正弦波还原，再用钢琴精准模拟出它的调子。',
    maxDurationSec: 11.5,
    trimLeadingSilence: true,
    isUploaded: false,
  });
}

/**
 * Build full song analysis object from any decoded WebAudio AudioBuffer
 * (used for bundled real vocal, live microphone recording, and uploaded songs).
 */
export function buildSongFromAudioBuffer(audioBuffer, meta = {}) {
  const sampleRate = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);

  // Mix down to mono
  let mono = new Float32Array(ch0.length);
  if (audioBuffer.numberOfChannels > 1) {
    const ch1 = audioBuffer.getChannelData(1);
    for (let i = 0; i < ch0.length; i++) {
      mono[i] = 0.5 * (ch0[i] + ch1[i]);
    }
  } else {
    mono.set(ch0);
  }

  // Optional leading silence trim
  let startOffset = 0;
  if (meta.trimLeadingSilence) {
    for (let i = 0; i < mono.length; i++) {
      if (Math.abs(mono[i]) > 0.035) {
        startOffset = Math.max(0, i - Math.floor(0.08 * sampleRate));
        break;
      }
    }
  }

  const maxDurationSec = meta.maxDurationSec ?? 16;
  const maxSamples = Math.min(mono.length - startOffset, Math.floor(maxDurationSec * sampleRate));
  const original = new Float32Array(maxSamples);
  original.set(mono.subarray(startOffset, startOffset + maxSamples));

  normalizeBuffer(original, 0.84);
  const duration = maxSamples / sampleRate;
  const contour = analyzePitchContour(original, sampleRate);
  const { melodyEvents, chordEvents } = quantizeContourToPianoEvents(contour);

  const pianoMelody = renderPianoEvents(melodyEvents, sampleRate, duration);
  const pianoFull = renderPianoEvents([...melodyEvents, ...chordEvents], sampleRate, duration);

  return {
    id: meta.id || 'custom-' + Date.now(),
    title: meta.title || '自定义音频',
    subtitle: meta.subtitle || `${duration.toFixed(1)}s`,
    description:
      meta.description ||
      '系统已完成波形采样、基频轨迹识别，并把连续的人声/旋律音高自动映射为十二平均律钢琴序列，方便你对比原声与钢琴的傅里叶频谱差异。',
    sampleRate,
    duration,
    original,
    pianoMelody,
    pianoFull,
    melodyEvents,
    chordEvents,
    contour,
    isUploaded: meta.isUploaded ?? true,
  };
}

/**
 * Analyze uploaded audio buffer to extract pitch contour and auto-generate piano simulation tracks.
 */
export function buildUploadedSongData(audioBuffer, fileName) {
  const duration = Math.min(18, audioBuffer.duration);
  return buildSongFromAudioBuffer(audioBuffer, {
    id: 'uploaded-' + Date.now(),
    title: `上传音频：${fileName}`,
    subtitle: `自定义歌曲片段 · ${duration.toFixed(1)}s · 自动追踪基频与钢琴模拟`,
    maxDurationSec: 18,
    trimLeadingSilence: false,
    isUploaded: true,
  });
}

/**
 * Scan the buffer in ~45ms hops to build a pitch contour [{ time, step, freq, midi, cents, rms }].
 */
export function analyzePitchContour(samples, sampleRate) {
  const stepSec = 0.045;
  const winSec = 0.065;
  const stepSamples = Math.floor(stepSec * sampleRate);
  const winSamples = Math.floor(winSec * sampleRate);
  const frames = [];

  for (let start = 0; start + winSamples < samples.length; start += stepSamples) {
    const slice = samples.subarray(start, start + winSamples);
    let rms = 0;
    for (let i = 0; i < slice.length; i++) rms += slice[i] * slice[i];
    rms = Math.sqrt(rms / slice.length);

    const pitch = detectPitchYIN(slice, sampleRate, 75, 1050);
    frames.push({
      time: start / sampleRate,
      step: stepSec,
      rms,
      freq: pitch ? pitch.freq : null,
      midi: pitch ? pitch.nearestMidi : null,
      exactMidi: pitch ? pitch.exactMidi : null,
      noteName: pitch ? pitch.noteName : null,
      cents: pitch ? pitch.cents : 0,
    });
  }

  return frames;
}

function normalizeBuffer(buf, targetPeak = 0.8) {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > max) max = a;
  }
  if (max > 1e-6) {
    const g = targetPeak / max;
    for (let i = 0; i < buf.length; i++) buf[i] *= g;
  }
}
