import type {
  EffectsEvent,
  EffectsSFXSlot,
  EffectsSoundPack,
  EffectsTemplateConfig
} from './types';

export const EFFECTS_SFX_SAMPLE_RATE = 48000;

export function soundPackKey(pack: EffectsSoundPack): string {
  switch (pack) {
    case '清脆金币收银风':
      return 'coin';
    case '真机系统通知风':
      return 'toast';
    case '高燃爆奖街机风':
      return 'arcade';
    default:
      return 'coin';
  }
}

export function sfxSlotFileKey(slot: EffectsSFXSlot): string {
  switch (slot) {
    case '领奖弹窗':
      return 'reward_pop';
    case '金币纸币飞入':
      return 'coin_cash';
    case '提现点击':
      return 'withdraw_tap';
    case '到账提示音':
      return 'arrival_chime';
    default:
      return 'arrival_chime';
  }
}

export function sfxSlotDuration(slot: EffectsSFXSlot): number {
  switch (slot) {
    case '领奖弹窗':
      return 0.42;
    case '金币纸币飞入':
      return 0.78;
    case '提现点击':
      return 0.16;
    case '到账提示音':
      return 0.72;
    default:
      return 0.72;
  }
}

export function scheduledSFXEvents(
  events: EffectsEvent[],
  config: EffectsTemplateConfig
): Array<{ slot: EffectsSFXSlot; startTime: number }> {
  const result: Array<{ slot: EffectsSFXSlot; startTime: number }> = [];
  const sorted = events.filter((e) => e.enabled).sort((a, b) => a.timestamp - b.timestamp);

  for (const ev of sorted) {
    if (ev.kind === '领奖飞币') {
      if (config.toggles.rewardPopup) {
        result.push({ slot: '领奖弹窗', startTime: ev.timestamp });
      }
      if (config.toggles.coinParticles || config.toggles.balanceBar) {
        result.push({ slot: '金币纸币飞入', startTime: ev.timestamp + 0.12 });
      }
    } else {
      if (config.toggles.withdrawAction) {
        result.push({ slot: '提现点击', startTime: ev.timestamp });
      }
      if (config.toggles.arrivalBanner) {
        result.push({ slot: '到账提示音', startTime: ev.timestamp + 0.4 });
      }
    }
  }
  return result.sort((a, b) => a.startTime - b.startTime);
}

export function synthesizeSFXFrames(
  pack: EffectsSoundPack,
  slot: EffectsSFXSlot
): Array<{ left: number; right: number }> {
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const duration = sfxSlotDuration(slot);
  const totalFrames = Math.max(1, Math.round(duration * sr));
  const left = new Float64Array(totalFrames);
  const right = new Float64Array(totalFrames);

  function addTone(params: {
    freq: number;
    start: number;
    len: number;
    amp: number;
    pan?: number;
    attack?: number;
    decay?: number;
    overtone2?: number;
    overtone3?: number;
    glideTo?: number | null;
  }) {
    const pan = params.pan ?? 0;
    const attack = params.attack ?? 0.006;
    const decay = params.decay ?? 4.5;
    const ov2 = params.overtone2 ?? 0.25;
    const ov3 = params.overtone3 ?? 0.08;
    const glideTo = params.glideTo ?? null;

    const sIdx = Math.max(0, Math.floor(params.start * sr));
    const eIdx = Math.min(totalFrames, Math.floor((params.start + params.len) * sr));
    if (eIdx <= sIdx) return;

    const leftGain = Math.sqrt(Math.max(0, Math.min(1, 0.5 * (1 - pan))));
    const rightGain = Math.sqrt(Math.max(0, Math.min(1, 0.5 * (1 + pan))));

    let phase = 0;
    for (let i = sIdx; i < eIdx; i++) {
      const localT = (i - sIdx) / sr;
      const progress = localT / Math.max(0.001, params.len);
      const instantFreq =
        glideTo != null ? params.freq + (glideTo - params.freq) * progress : params.freq;
      phase += (2 * Math.PI * instantFreq) / sr;
      const envAttack = Math.min(1.0, localT / Math.max(0.001, attack));
      const envDecay = Math.exp(-decay * localT) * (1.0 - Math.pow(progress, 6));
      const wave =
        Math.sin(phase) + ov2 * Math.sin(2 * phase) + ov3 * Math.sin(3 * phase);
      const sample = wave * envAttack * envDecay * params.amp;
      left[i] += sample * leftGain;
      right[i] += sample * rightGain;
    }
  }

  function addFilteredNoiseBurst(params: {
    start: number;
    len: number;
    amp: number;
    pan?: number;
    seed?: bigint;
  }) {
    const pan = params.pan ?? 0;
    let rng = (params.seed ?? 12345n) & 0xffffffffffffffffn;
    const sIdx = Math.max(0, Math.floor(params.start * sr));
    const eIdx = Math.min(totalFrames, Math.floor((params.start + params.len) * sr));
    if (eIdx <= sIdx) return;

    const leftGain = Math.sqrt(Math.max(0, Math.min(1, 0.5 * (1 - pan))));
    const rightGain = Math.sqrt(Math.max(0, Math.min(1, 0.5 * (1 + pan))));
    let prev = 0;
    let hpPrev = 0;

    for (let i = sIdx; i < eIdx; i++) {
      const localT = (i - sIdx) / sr;
      rng = (rng * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
      const signedHi = BigInt.asIntN(32, rng >> 32n);
      const white = Number(signedHi) / 2147483647.0;
      const hp = 0.88 * (hpPrev + white - prev);
      prev = white;
      hpPrev = hp;
      const env =
        Math.sin(Math.PI * Math.min(1.0, localT / Math.max(0.001, params.len))) *
        Math.exp(-4.0 * localT);
      const sample = hp * env * params.amp;
      left[i] += sample * leftGain;
      right[i] += sample * rightGain;
    }
  }

  if (pack === '清脆金币收银风') {
    if (slot === '领奖弹窗') {
      addTone({ freq: 880, start: 0.0, len: 0.18, amp: 0.36, pan: -0.15, decay: 9.0, glideTo: 1046.5 });
      addTone({ freq: 1318.5, start: 0.08, len: 0.3, amp: 0.42, pan: 0.15, decay: 7.5 });
      addTone({ freq: 1760.0, start: 0.14, len: 0.26, amp: 0.25, pan: 0.0, decay: 9.5 });
    } else if (slot === '金币纸币飞入') {
      const coinNotes: Array<[number, number, number]> = [
        [0.0, 2093.0, -0.35],
        [0.07, 2637.0, 0.3],
        [0.14, 2349.3, -0.2],
        [0.21, 3135.9, 0.35],
        [0.29, 2793.8, -0.15],
        [0.37, 3520.0, 0.2],
        [0.46, 3951.0, 0.0]
      ];
      for (const [t, f, pan] of coinNotes) {
        addTone({ freq: f, start: t, len: 0.22, amp: 0.28, pan, attack: 0.002, decay: 14.0, overtone2: 0.18, overtone3: 0.12 });
      }
      addFilteredNoiseBurst({ start: 0.04, len: 0.28, amp: 0.18, pan: -0.1, seed: 9101n });
      addFilteredNoiseBurst({ start: 0.28, len: 0.32, amp: 0.15, pan: 0.15, seed: 9202n });
    } else if (slot === '提现点击') {
      addTone({ freq: 520, start: 0.0, len: 0.09, amp: 0.42, pan: 0.0, attack: 0.002, decay: 24.0, overtone2: 0.3, overtone3: 0.0, glideTo: 920 });
      addFilteredNoiseBurst({ start: 0.0, len: 0.04, amp: 0.22, pan: 0.0, seed: 4412n });
    } else {
      addTone({ freq: 1567.98, start: 0.0, len: 0.2, amp: 0.34, pan: -0.2, attack: 0.003, decay: 11.0 });
      addTone({ freq: 2093.0, start: 0.09, len: 0.58, amp: 0.46, pan: 0.1, attack: 0.002, decay: 5.5, overtone2: 0.22, overtone3: 0.14 });
      addTone({ freq: 2637.02, start: 0.09, len: 0.58, amp: 0.3, pan: -0.1, attack: 0.002, decay: 6.0, overtone2: 0.14, overtone3: 0.08 });
      addTone({ freq: 3135.96, start: 0.13, len: 0.5, amp: 0.2, pan: 0.25, attack: 0.003, decay: 7.5 });
    }
  } else if (pack === '真机系统通知风') {
    if (slot === '领奖弹窗') {
      addTone({ freq: 698.46, start: 0.0, len: 0.24, amp: 0.38, pan: -0.1, attack: 0.008, decay: 9.0, overtone2: 0.08, overtone3: 0.0 });
      addTone({ freq: 1046.5, start: 0.07, len: 0.32, amp: 0.4, pan: 0.1, attack: 0.008, decay: 7.5, overtone2: 0.08, overtone3: 0.0 });
    } else if (slot === '金币纸币飞入') {
      for (let idx = 0; idx < 8; idx++) {
        const t = idx * 0.068;
        const f = 1480.0 + idx * 165.0;
        const pan = idx % 2 === 0 ? -0.28 : 0.28;
        addTone({ freq: f, start: t, len: 0.16, amp: 0.26, pan, attack: 0.003, decay: 16.0, overtone2: 0.12, overtone3: 0.04 });
      }
      addFilteredNoiseBurst({ start: 0.06, len: 0.24, amp: 0.14, pan: 0.0, seed: 7711n });
    } else if (slot === '提现点击') {
      addTone({ freq: 420, start: 0.0, len: 0.08, amp: 0.4, pan: 0.0, attack: 0.002, decay: 28.0, overtone2: 0.15, overtone3: 0.0, glideTo: 660 });
    } else {
      addTone({ freq: 1046.5, start: 0.0, len: 0.22, amp: 0.34, pan: -0.22, attack: 0.006, decay: 9.0, overtone2: 0.1, overtone3: 0.02 });
      addTone({ freq: 1318.51, start: 0.11, len: 0.26, amp: 0.36, pan: 0.0, attack: 0.006, decay: 8.5, overtone2: 0.1, overtone3: 0.02 });
      addTone({ freq: 1567.98, start: 0.22, len: 0.46, amp: 0.42, pan: 0.22, attack: 0.006, decay: 5.5, overtone2: 0.12, overtone3: 0.03 });
    }
  } else {
    // 高燃爆奖街机风
    if (slot === '领奖弹窗') {
      addTone({ freq: 523.25, start: 0.0, len: 0.12, amp: 0.36, pan: -0.2, attack: 0.003, decay: 12.0, overtone2: 0.35, overtone3: 0.15 });
      addTone({ freq: 659.25, start: 0.07, len: 0.12, amp: 0.38, pan: 0.0, attack: 0.003, decay: 12.0, overtone2: 0.35, overtone3: 0.15 });
      addTone({ freq: 1046.5, start: 0.14, len: 0.26, amp: 0.44, pan: 0.2, attack: 0.003, decay: 8.0, overtone2: 0.3, overtone3: 0.12 });
    } else if (slot === '金币纸币飞入') {
      for (let idx = 0; idx < 10; idx++) {
        const t = idx * 0.055;
        const f = 1975.5 + ((idx * 3) % 5) * 320.0;
        const pan = ((idx % 3) - 1) * 0.35;
        addTone({ freq: f, start: t, len: 0.18, amp: 0.27, pan, attack: 0.002, decay: 13.0, overtone2: 0.22, overtone3: 0.12 });
      }
      addFilteredNoiseBurst({ start: 0.02, len: 0.38, amp: 0.2, pan: 0.0, seed: 3322n });
    } else if (slot === '提现点击') {
      addTone({ freq: 600, start: 0.0, len: 0.1, amp: 0.45, pan: 0.0, attack: 0.002, decay: 20.0, overtone2: 0.35, overtone3: 0.1, glideTo: 1180 });
    } else {
      const chord: Array<[number, number, number]> = [
        [0.0, 1046.5, -0.3],
        [0.06, 1318.51, -0.1],
        [0.12, 1567.98, 0.1],
        [0.18, 2093.0, 0.3],
        [0.24, 2637.02, 0.0]
      ];
      for (const [t, f, pan] of chord) {
        addTone({ freq: f, start: t, len: 0.45, amp: 0.34, pan, attack: 0.003, decay: 6.2, overtone2: 0.2, overtone3: 0.1 });
      }
    }
  }

  const fadeTail = Math.floor(0.015 * sr);
  const out: Array<{ left: number; right: number }> = new Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    const tailScale =
      i >= totalFrames - fadeTail
        ? (totalFrames - i) / Math.max(1, fadeTail)
        : 1.0;
    out[i] = {
      left: Math.tanh(left[i] * 0.95) * tailScale,
      right: Math.tanh(right[i] * 0.95) * tailScale
    };
  }
  return out;
}

export function encodeStereoPCM16WAV(
  samples: Array<{ left: number; right: number }>,
  sampleRate = EFFECTS_SFX_SAMPLE_RATE
): Buffer {
  const safeRate = Number.isFinite(sampleRate)
    ? Math.max(8000, Math.min(384000, Math.round(sampleRate)))
    : EFFECTS_SFX_SAMPLE_RATE;
  const channels = 2;
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = safeRate * blockAlign;
  const dataSize = samples.length * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(safeRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const rawL = samples[i]?.left;
    const rawR = samples[i]?.right;
    const l = Math.max(-1, Math.min(1, Number.isFinite(rawL) ? rawL : 0));
    const r = Math.max(-1, Math.min(1, Number.isFinite(rawR) ? rawR : 0));
    buf.writeInt16LE(Math.round(l * 32767), offset);
    buf.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  return buf;
}

export function synthesizeBuiltinSFX(
  pack: EffectsSoundPack,
  slot: EffectsSFXSlot
): Buffer {
  return encodeStereoPCM16WAV(synthesizeSFXFrames(pack, slot));
}
