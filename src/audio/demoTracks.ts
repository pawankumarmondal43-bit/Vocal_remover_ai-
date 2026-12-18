export interface DemoTrackSpec {
  id: string;
  name: string;
  durationSec: number;
  bpm: number;
  key: string;
  genre: string;
  baseFreq: number;
  chordRoots: number[];
  vocalNotes: number[];
}

export const DEMO_TRACKS: DemoTrackSpec[] = [
  {
    id: 'demo-midnight-synth',
    name: 'Midnight_Pulse_120BPM.wav',
    durationSec: 12,
    bpm: 120,
    key: 'A Minor',
    genre: 'Synth Pop',
    baseFreq: 110, // A2
    chordRoots: [220, 174.61, 261.63, 196.0], // Am, F, C, G
    vocalNotes: [440, 523.25, 587.33, 523.25, 659.25, 587.33, 493.88, 440],
  },
  {
    id: 'demo-acoustic-soul',
    name: 'Velvet_Acoustic_Session.wav',
    durationSec: 12,
    bpm: 96,
    key: 'D Minor',
    genre: 'Neo-Soul',
    baseFreq: 73.42, // D2
    chordRoots: [146.83, 116.54, 130.81, 164.81], // Dm, Bb, C, Em
    vocalNotes: [293.66, 349.23, 440, 392, 349.23, 329.63, 293.66, 349.23],
  },
  {
    id: 'demo-funk-groove',
    name: 'Studio_Funk_Groove_116.wav',
    durationSec: 12,
    bpm: 116,
    key: 'E Minor',
    genre: 'Nu-Funk',
    baseFreq: 82.41, // E2
    chordRoots: [164.81, 196.0, 220.0, 146.83], // Em, G, A, D
    vocalNotes: [329.63, 392, 493.88, 587.33, 493.88, 440, 392, 329.63],
  },
];

/**
 * Deterministic PRNG so synthesized hi-hats/snares are reproducible and pleasant.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a realistic multi-instrument stereo audio track in memory:
 * - Centered formant-rich vocal melody (vibrato + harmonic overtones in 300Hz-3.2kHz)
 * - Punchy drums (kick sweep + crisp noise snare + 16th hi-hats)
 * - Deep harmonic bassline (65Hz-170Hz)
 * - Wide stereo keyboard/pad & guitar chords (panned L/R with stereo chorus detune)
 *
 * This lets users test real vocal/BGM/drums/bass/keys separation in 1 click.
 */
export function synthesizeDemoTrack(
  spec: DemoTrackSpec,
  sampleRate = 44100
): { left: Float32Array; right: Float32Array; sampleRate: number; duration: number } {
  const numSamples = Math.floor(spec.durationSec * sampleRate);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  const beatDur = 60 / spec.bpm;
  const rand = mulberry32(spec.bpm * 1009 + Math.round(spec.baseFreq));

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = t / beatDur;
    const barIdx = Math.floor(beatPos / 4) % spec.chordRoots.length;
    const beatInBar = beatPos % 4;
    const beatFrac = beatPos - Math.floor(beatPos);
    const sixteenthFrac = (beatPos * 4) % 1;

    // 1. BASS (Warm low harmonic foundation, centered)
    const bassFreq = spec.chordRoots[barIdx] * 0.5;
    const bassEnv = Math.exp(-beatFrac * 3.2) * (0.65 + 0.35 * Math.sin(Math.PI * Math.min(1, beatFrac * 8)));
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.75 +
        Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.25) *
      bassEnv *
      0.28;

    // 2. DRUMS (Transient kick on 1 & 3, snare on 2 & 4, crisp hi-hat on 8ths/16ths)
    let drumL = 0;
    let drumR = 0;

    // Kick drum (pitch drop from 140Hz -> 48Hz on beats 0 and 2)
    if (Math.floor(beatInBar) === 0 || Math.floor(beatInBar) === 2) {
      if (beatFrac < 0.22) {
        const kickEnv = Math.exp(-beatFrac * 24);
        const kickPhase = 2 * Math.PI * (48 * beatFrac + 92 * (1 - Math.exp(-beatFrac * 35)) / 35);
        const kick = Math.sin(kickPhase * beatDur * 6) * kickEnv * 0.36;
        drumL += kick;
        drumR += kick;
      }
    }

    // Snare drum (beats 1 and 3: 190Hz body + sharp broadband noise burst)
    if (Math.floor(beatInBar) === 1 || Math.floor(beatInBar) === 3) {
      if (beatFrac < 0.16) {
        const snareEnv = Math.exp(-beatFrac * 34);
        const noise = (rand() * 2 - 1) * snareEnv * 0.26;
        const body = Math.sin(2 * Math.PI * 195 * t) * Math.exp(-beatFrac * 45) * 0.14;
        drumL += noise * 0.92 + body;
        drumR += noise * 1.08 + body;
      }
    }

    // Hi-hat (crisp short 16th tick, slightly panned)
    if (sixteenthFrac < 0.08) {
      const hhEnv = Math.exp(-sixteenthFrac * 70);
      const hh = (rand() * 2 - 1) * hhEnv * 0.085;
      drumL += hh * 0.7;
      drumR += hh * 1.2;
    }

    // 3. WIDE STEREO INSTRUMENTS / BGM (Detuned chord pad + stereo arpeggio)
    const root = spec.chordRoots[barIdx];
    const third = root * 1.1892; // minor 3rd
    const fifth = root * 1.4983; // perfect 5th
    const seventh = root * 1.7818; // minor 7th

    const padEnv = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.25 * t);
    // Stereo widening: slightly different phase/voicing L vs R so Side channel is rich
    const chordL =
      (Math.sin(2 * Math.PI * root * t) * 0.32 +
        Math.sin(2 * Math.PI * third * 1.003 * t + 0.7) * 0.28 +
        Math.sin(2 * Math.PI * fifth * 2 * t + 1.4) * 0.22 +
        Math.sin(2 * Math.PI * seventh * 0.997 * t) * 0.18) *
      padEnv *
      0.18;

    const chordR =
      (Math.sin(2 * Math.PI * root * 0.998 * t + 1.5) * 0.26 +
        Math.sin(2 * Math.PI * third * 2 * t + 2.3) * 0.28 +
        Math.sin(2 * Math.PI * fifth * 1.004 * t + 0.4) * 0.26 +
        Math.sin(2 * Math.PI * seventh * 2 * t + 1.9) * 0.2) *
      padEnv *
      0.18;

    // Stereo electric guitar/pluck arp
    const arpIdx = Math.floor(beatPos * 2) % 4;
    const arpFreq = [root * 2, third * 2, fifth * 2, seventh * 2][arpIdx];
    const arpFrac = (beatPos * 2) % 1;
    const arpEnv = Math.exp(-arpFrac * 7.5);
    const arpSig =
      (Math.sin(2 * Math.PI * arpFreq * t) + 0.35 * Math.sin(2 * Math.PI * arpFreq * 2 * t)) *
      arpEnv *
      0.09;
    const arpPanL = arpIdx % 2 === 0 ? 1.35 : 0.35;
    const arpPanR = arpIdx % 2 === 0 ? 0.35 : 1.35;

    // 4. CENTERED LEAD VOCAL (Rich vocal formant harmonics + natural vibrato, with 2-beat intro & natural phrase gaps)
    const vocalStep = Math.floor(beatPos * 0.5) % spec.vocalNotes.length;
    const vocalFrac = (beatPos * 0.5) % 1;
    const vFreq = spec.vocalNotes[vocalStep];
    const inVocalSection = beatPos >= 2 && beatPos < spec.durationSec / beatDur - 1.5;
    // Vibrato 5.4 Hz, breathing gaps between phrases so VAD & stem waveforms show distinct vocal vs instrumental sections
    const vibrato = 1 + 0.011 * Math.sin(2 * Math.PI * 5.4 * t);
    const vAttack = Math.min(1, vocalFrac * 12);
    const vRelease = vocalFrac > 0.74 ? Math.max(0, (0.86 - vocalFrac) / 0.12) : 1;
    const vEnv = inVocalSection ? vAttack * vRelease : 0;
    const vf = vFreq * vibrato;
    const vocal =
      (Math.sin(2 * Math.PI * vf * t) * 0.52 +
        Math.sin(2 * Math.PI * vf * 2 * t) * 0.28 +
        Math.sin(2 * Math.PI * vf * 3 * t) * 0.14 +
        Math.sin(2 * Math.PI * vf * 4 * t) * 0.06) *
      vEnv *
      0.27;

    // Mix bus with gentle headroom
    const outL = bass + drumL + chordL + arpSig * arpPanL + vocal;
    const outR = bass + drumR + chordR + arpSig * arpPanR + vocal;

    // Fade in/out 40ms to avoid clicks
    const fadeSamples = Math.floor(0.04 * sampleRate);
    let fade = 1;
    if (i < fadeSamples) fade = i / fadeSamples;
    else if (i > numSamples - fadeSamples) fade = (numSamples - i) / fadeSamples;

    left[i] = Math.max(-0.98, Math.min(0.98, outL * fade));
    right[i] = Math.max(-0.98, Math.min(0.98, outR * fade));
  }

  return { left, right, sampleRate, duration: spec.durationSec };
}
