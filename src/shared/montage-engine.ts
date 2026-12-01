import {
  MONTAGE_TARGET_MAX_SECONDS,
  MONTAGE_TARGET_MIN_SECONDS,
  type Clip,
  type CutStyle,
  type Dialogue,
  type MontageCandidate,
  type Pick,
  type Project,
  type Source
} from './types';
import {
  DRAMA_FOCUS_STYLE_PROFILES,
  computeFocusStyleBonus,
  normalizeDramaFocusStyle
} from './analysis-config';
import { SourceLanguageHelper } from './episode-parser';

function makeUUID(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toUpperCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16).toUpperCase();
  });
}

export function clipLength(clip: Pick | Clip): number {
  const startRaw = 'pick' in clip ? clip.pick?.start : clip?.start;
  const endRaw = 'pick' in clip ? clip.pick?.end : clip?.end;
  if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw)) return 0;
  return Math.max(0, endRaw - startRaw);
}

export function projectDuration(clips: Clip[]): number {
  return clips.reduce((sum, c) => sum + clipLength(c), 0);
}

export function candidateDuration(c: MontageCandidate): number {
  return projectDuration(c.clips);
}

export function snapPicksToDialogue(
  picks: Pick[],
  dialogue: Dialogue[],
  lower: number,
  upper: number
): Pick[] {
  const maxExpand = 2.5;
  return picks.map((raw) => {
    const pick = { ...raw };
    const startSeg = dialogue.find(
      (seg) => seg.start < pick.start && pick.start < seg.end - 0.05 && pick.start - seg.start <= maxExpand
    );
    if (startSeg) {
      pick.start = Math.max(lower, startSeg.start);
    }
    for (let i = dialogue.length - 1; i >= 0; i--) {
      const seg = dialogue[i];
      if (seg.start + 0.05 < pick.end && pick.end < seg.end && seg.end - pick.end <= maxExpand) {
        pick.end = Math.min(upper, seg.end);
        break;
      }
    }
    return pick;
  });
}

export function validPicks(picks: Pick[], lower: number, upper: number): Pick[] {
  const result: Pick[] = [];
  const sorted = [...picks].sort((a, b) => a.start - b.start);
  for (const item of sorted) {
    if (
      !(
        item.start >= lower &&
        item.end <= upper + 0.05 &&
        item.end - item.start >= 1.0 &&
        item.reason.trim().length > 0
      )
    ) {
      continue;
    }
    const bounded: Pick = { ...item, end: Math.min(upper, item.end) };
    if (result.length > 0 && bounded.start < result[result.length - 1].end) {
      const last = result[result.length - 1];
      const keepNew = bounded.score > last.score;
      result[result.length - 1] = {
        ...(keepNew ? bounded : last),
        start: last.start,
        end: Math.max(last.end, bounded.end)
      };
    } else {
      result.push(bounded);
    }
  }
  return result;
}

export function sourceEpisodesInCandidate(
  candidate: MontageCandidate,
  sources: Source[]
): number[] {
  const epByID = new Map(sources.map((s) => [s.id, s.episode]));
  const eps = new Set<number>();
  for (const c of candidate.clips) {
    const ep = epByID.get(c.source);
    if (ep != null) eps.add(ep);
  }
  return Array.from(eps).sort((a, b) => a - b);
}

export function formatEpisodeRangeBadge(episodes: number[]): string {
  if (episodes.length === 0) return '';
  const sorted = Array.from(new Set(episodes.filter((n) => Number.isFinite(n)))).sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  const fmt = (n: number) => `EP${String(n).padStart(2, '0')}`;
  if (sorted.length === 1) return `仅 ${fmt(sorted[0])}`;
  if (sorted.length <= 4) return sorted.map(fmt).join('·');
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (last - first + 1 === sorted.length) {
    return `${fmt(first)}–${fmt(last)}`;
  }
  return `${sorted.slice(0, 3).map(fmt).join('·')} 等${sorted.length}集`;
}

export function candidateExportTitle(candidate: MontageCandidate, sources: Source[]): string {
  const trimmed = candidate.title.trim();
  const base = trimmed || '候选方案';
  if (/(?:第\s*\d+\s*集|ep\s*\d+)/i.test(base)) {
    return base;
  }
  const eps = sourceEpisodesInCandidate(candidate, sources);
  if (eps.length === 0) return base;
  const fmt = (n: number) => `EP${String(n).padStart(2, '0')}`;
  let prefix = '';
  if (eps.length === 1) {
    prefix = fmt(eps[0]);
  } else if (eps.length <= 4) {
    prefix = eps.map(fmt).join('-');
  } else if (eps[eps.length - 1] - eps[0] + 1 === eps.length) {
    prefix = `${fmt(eps[0])}-${fmt(eps[eps.length - 1])}`;
  } else {
    prefix = `${fmt(eps[0])}等${eps.length}集`;
  }
  return `${prefix}-${base}`;
}

export function activeAnalyzedSources(
  project: { sources: Source[] },
  allowedSourceIDs?: Set<string> | null
): Source[] {
  return project.sources
    .filter((src) => {
      if (allowedSourceIDs && !allowedSourceIDs.has(src.id)) return false;
      return (src.highlights?.length ?? 0) > 0;
    })
    .sort((a, b) => {
      if (a.episode !== b.episode) return a.episode - b.episode;
      return SourceLanguageHelper.sourceDisplayName(a).localeCompare(
        SourceLanguageHelper.sourceDisplayName(b),
        undefined,
        { numeric: true, sensitivity: 'base' }
      );
    });
}

function cloneClipFresh(c: Clip): Clip {
  return {
    ...c,
    id: makeUUID(),
    pick: { ...c.pick }
  };
}

function normalizeSeed(seed: number): number {
  return Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) : 0;
}

export function clampTargetSeconds(target: number): number {
  if (!Number.isFinite(target) || target <= 0) return 30;
  return Math.min(MONTAGE_TARGET_MAX_SECONDS, Math.max(MONTAGE_TARGET_MIN_SECONDS, target));
}

export function parseCustomTargetSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(/[sS秒]+$/, '').trim();
  if (!cleaned) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  if (value < MONTAGE_TARGET_MIN_SECONDS || value > MONTAGE_TARGET_MAX_SECONDS) return null;
  return value;
}

function normalizeTargetSeconds(target: number): number {
  return Number.isFinite(target) && target > 0 ? Math.max(MONTAGE_TARGET_MIN_SECONDS, target) : 30;
}

function pickShortestFallback(pool: Clip[], seed: number, rankByID: Map<string, number>): Clip {
  const byShortest = [...pool].sort((a, b) => {
    const diff = clipLength(a) - clipLength(b);
    if (Math.abs(diff) > 0.05) return diff;
    return (rankByID.get(a.id) ?? 0) - (rankByID.get(b.id) ?? 0);
  });
  const minLen = clipLength(byShortest[0]);
  const nearShortest = byShortest.filter(
    (c) => clipLength(c) <= Math.max(minLen + 3, minLen * 1.35)
  );
  return nearShortest[seed % nearShortest.length];
}

function packBalancedClips(pool: Clip[], limit: number, seed: number): Clip[] {
  if (pool.length === 0) return [];
  const safeSeed = normalizeSeed(seed);
  const safeLimit = normalizeTargetSeconds(limit);
  const rankByID = new Map(pool.map((c, idx) => [c.id, idx]));

  const distinctSources: string[] = [];
  const seenSrc = new Set<string>();
  for (const c of pool) {
    if (!seenSrc.has(c.source)) {
      seenSrc.add(c.source);
      distinctSources.push(c.source);
    }
  }

  let selected: Clip[] = [];
  const usedIDs = new Set<string>();
  let total = 0;

  if (distinctSources.length >= 2) {
    const reps: Clip[] = [];
    distinctSources.forEach((srcID, groupIdx) => {
      const group = pool.filter((c) => c.source === srcID);
      if (group.length > 0) {
        const pickIdx = safeSeed > 0 ? (safeSeed + groupIdx) % group.length : 0;
        reps.push(group[pickIdx]);
      }
    });
    reps.sort((a, b) => (rankByID.get(a.id) ?? 0) - (rankByID.get(b.id) ?? 0));
    for (const c of reps) {
      const len = clipLength(c);
      if (total + len <= safeLimit + 0.05) {
        selected.push(c);
        usedIDs.add(c.id);
        total += len;
      }
    }
  } else if (safeSeed > 0 && pool.length > 1) {
    const shift = safeSeed % pool.length;
    const rotated = [...pool.slice(shift), ...pool.slice(0, shift)];
    for (const c of rotated) {
      const len = clipLength(c);
      if (total + len <= safeLimit + 0.05) {
        selected.push(c);
        usedIDs.add(c.id);
        total += len;
      }
    }
    if (selected.length === 0) {
      return [cloneClipFresh(pickShortestFallback(pool, safeSeed, rankByID))];
    }
    return selected.map(cloneClipFresh);
  }

  for (const c of pool) {
    if (usedIDs.has(c.id)) continue;
    const len = clipLength(c);
    if (total + len <= safeLimit + 0.05) {
      selected.push(c);
      usedIDs.add(c.id);
      total += len;
    }
  }

  if (selected.length === 0) {
    selected = [pickShortestFallback(pool, safeSeed, rankByID)];
  }
  return selected.map(cloneClipFresh);
}

function clipSignature(clips: Clip[]): string {
  return clips.map((c) => `${c.source}:${c.pick.start.toFixed(2)}:${c.pick.end.toFixed(2)}`).join('|');
}

function sortChronological(clips: Clip[], episodeByID: Map<string, number>): Clip[] {
  return [...clips].sort((a, b) => {
    const ea = episodeByID.get(a.source) ?? 0;
    const eb = episodeByID.get(b.source) ?? 0;
    if (ea !== eb) return ea - eb;
    return a.pick.start - b.pick.start;
  });
}

function buildStyleVariantCandidates(
  project: Project,
  active: Source[],
  seed: number,
  singleEpisodePrefix?: string
): MontageCandidate[] {
  const safeSeed = normalizeSeed(seed);
  const episodeByID = new Map(active.map((s) => [s.id, s.episode]));
  const allClips = active.flatMap((s) => s.highlights ?? []);
  if (allClips.length === 0) return [];

  const nonResolution = allClips.filter((c) => c.pick.role !== 'resolution');
  const teaserPool = nonResolution.length > 0 ? nonResolution : allClips;
  const target = normalizeTargetSeconds(project.target);
  const focusStyle = normalizeDramaFocusStyle(project.focusStyle);
  const focusProfile = DRAMA_FOCUS_STYLE_PROFILES[focusStyle];
  const seenSignatures = new Set<string>();
  const candidates: MontageCandidate[] = [];
  const prefix = singleEpisodePrefix ?? '';

  // Variant 1: 投流悬念留钩版 (incorporates focusStyle bonus while preserving hook->cliffhanger arc)
  const ranked1 = [...teaserPool].sort((a, b) => {
    const sa =
      a.pick.score +
      (a.pick.role === 'hook' || a.pick.role === 'cliffhanger' ? 6 : 0) +
      Math.round(computeFocusStyleBonus(a.pick, focusStyle) * 0.6);
    const sb =
      b.pick.score +
      (b.pick.role === 'hook' || b.pick.role === 'cliffhanger' ? 6 : 0) +
      Math.round(computeFocusStyleBonus(b.pick, focusStyle) * 0.6);
    if (sa !== sb) return sb - sa;
    return a.pick.start - b.pick.start;
  });
  const v1Clips = sortChronological(packBalancedClips(ranked1, target, safeSeed), episodeByID);
  if (v1Clips.length > 1) {
    const openers = v1Clips
      .map((c, idx) => ({ c, idx }))
      .filter(({ c }) => c.pick.role === 'hook' || c.pick.role === 'climax');
    const chosenOpener =
      openers.length > 0
        ? openers[safeSeed % openers.length].idx
        : v1Clips.reduce((best, cur, idx, arr) => (cur.pick.score > arr[best].pick.score ? idx : best), 0);
    if (chosenOpener !== 0) {
      const [item] = v1Clips.splice(chosenOpener, 1);
      v1Clips.unshift(item);
    }
  }
  if (v1Clips.length > 2) {
    const cliffIdx = v1Clips
      .map((c, idx) => ({ c, idx }))
      .filter(({ c, idx }) => idx > 0 && c.pick.role === 'cliffhanger')
      .sort((a, b) => b.c.pick.score - a.c.pick.score)[0]?.idx;
    if (cliffIdx != null && cliffIdx !== v1Clips.length - 1) {
      const [item] = v1Clips.splice(cliffIdx, 1);
      v1Clips.push(item);
    }
  }
  if (v1Clips.length > 0) {
    seenSignatures.add(clipSignature(v1Clips));
    candidates.push({
      id: makeUUID(),
      title: `${prefix}投流悬念留钩版`,
      subtitle: prefix ? '本集强钩子开场 · 悬念卡点收尾不剧透' : '前3秒强钩子开场 · 悬念卡点收尾不剧透',
      badge: safeSeed > 0 ? '新生成' : '投流推荐',
      style: '混剪',
      score: Math.round(v1Clips.reduce((s, c) => s + c.pick.score, 0) / v1Clips.length),
      clips: v1Clips,
      createdAt: Date.now()
    });
  }

  // Variant 2: Style-Focused Peak Cut (adapts ranking & label to selected focusStyle)
  const ranked2 = [...teaserPool].sort((a, b) => {
    const styleA = computeFocusStyleBonus(a.pick, focusStyle);
    const styleB = computeFocusStyleBonus(b.pick, focusStyle);
    const scoreA = a.pick.score + styleA + (a.pick.role === 'climax' || a.pick.role === 'hook' ? 4 : 0);
    const scoreB = b.pick.score + styleB + (b.pick.role === 'climax' || b.pick.role === 'hook' ? 4 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.pick.start - b.pick.start;
  });
  const v2Clips = sortChronological(packBalancedClips(ranked2, target, safeSeed + 1), episodeByID);
  if (v2Clips.length > 1) {
    const firstSig = v1Clips[0] ? `${v1Clips[0].source}:${v1Clips[0].pick.start}` : '';
    const altIdx = v2Clips.findIndex((c) => `${c.source}:${c.pick.start}` !== firstSig);
    if (altIdx > 0) {
      const [item] = v2Clips.splice(altIdx, 1);
      v2Clips.unshift(item);
    }
  }
  const sig2 = clipSignature(v2Clips);
  if (v2Clips.length > 0 && !seenSignatures.has(sig2)) {
    seenSignatures.add(sig2);
    const v2Title =
      focusStyle === '均衡综合' ? '爽点打脸高燃版' : focusProfile.directorPlans[1].name;
    const v2Subtitle =
      focusStyle === '均衡综合'
        ? '直奔高能反转与情绪爆发片段'
        : `围绕「${focusStyle}」优先呈现核心爆点片段`;
    candidates.push({
      id: makeUUID(),
      title: `${prefix}${v2Title}`,
      subtitle: v2Subtitle,
      badge: focusStyle === '均衡综合' ? '高燃爽感' : focusProfile.badge,
      style: '混剪',
      score: Math.round(v2Clips.reduce((s, c) => s + c.pick.score, 0) / v2Clips.length),
      clips: v2Clips,
      createdAt: Date.now()
    });
  }

  // Variant 3: 高密度快节奏版
  const ranked3 = [...teaserPool].sort((a, b) => {
    const da = (a.pick.score + computeFocusStyleBonus(a.pick, focusStyle) * 0.5) / Math.max(2.5, clipLength(a));
    const db = (b.pick.score + computeFocusStyleBonus(b.pick, focusStyle) * 0.5) / Math.max(2.5, clipLength(b));
    return db - da;
  });
  const compactLimit = Math.max(Math.min(target, 12.0), target * 0.78);
  const v3Clips = packBalancedClips(ranked3, compactLimit, safeSeed + 2);
  const sig3 = clipSignature(v3Clips);
  if (v3Clips.length > 0 && !seenSignatures.has(sig3)) {
    seenSignatures.add(sig3);
    candidates.push({
      id: makeUUID(),
      title: `${prefix}高密度快节奏版`,
      subtitle: '压缩铺垫、高能连击适合短频快投流',
      badge: '快节奏',
      style: '混剪',
      score: Math.round(v3Clips.reduce((s, c) => s + c.pick.score, 0) / v3Clips.length),
      clips: v3Clips,
      createdAt: Date.now()
    });
  }

  // Variant 4: 顺剪 · 剧情原序版
  const chrono = buildChronologicalCandidate(project, active, singleEpisodePrefix, seed);
  if (chrono) {
    candidates.push(chrono);
  }

  return candidates;
}

export function buildChronologicalCandidate(
  project: Project,
  active: Source[],
  singleEpisodePrefix?: string,
  seed = 0
): MontageCandidate | null {
  const episodeByID = new Map(active.map((s) => [s.id, s.episode]));
  const allClips = active.flatMap((s) => s.highlights ?? []);
  if (allClips.length === 0) return null;

  const ranked = [...allClips].sort((a, b) => {
    if (a.pick.score !== b.pick.score) return b.pick.score - a.pick.score;
    const ea = episodeByID.get(a.source) ?? 0;
    const eb = episodeByID.get(b.source) ?? 0;
    if (ea !== eb) return ea - eb;
    return a.pick.start - b.pick.start;
  });

  // Forward seed to packBalancedClips so "秒换一批" in single-episode chronological mode rotates selections (BUG-029)
  const packed = sortChronological(
    packBalancedClips(ranked, normalizeTargetSeconds(project.target), seed),
    episodeByID
  );
  if (packed.length === 0) return null;

  return {
    id: makeUUID(),
    title: singleEpisodePrefix ? `${singleEpisodePrefix}顺剪原序版` : '顺剪 · 剧情原序版',
    subtitle: singleEpisodePrefix ? '按本集原片时间顺序顺畅推进' : '按原剧集数和时间顺序顺畅推进',
    badge: '顺剪',
    style: '顺剪',
    score: Math.round(packed.reduce((s, c) => s + c.pick.score, 0) / packed.length),
    clips: packed,
    createdAt: Date.now()
  };
}

function buildOneCandidatePerEpisode(project: Project, active: Source[], seed: number): MontageCandidate[] {
  const preferChrono = (project.preferredCutStyle ?? '顺剪') === '顺剪';
  const result: MontageCandidate[] = [];
  active.forEach((src, epIdx) => {
    const prefix = `第${src.episode}集 · `;
    if (preferChrono) {
      const chrono = buildChronologicalCandidate(project, [src], prefix, seed + epIdx);
      if (chrono) {
        result.push({ ...chrono, title: `${prefix}顺剪独立版`, badge: '单集顺剪' });
      }
      return;
    }
    const variants = buildStyleVariantCandidates(project, [src], seed + epIdx, prefix);
    const chosen = variants.find((v) => v.style === '混剪') ?? variants[0];
    if (chosen) {
      result.push({
        ...chosen,
        title: `${prefix}投流独立版`,
        subtitle: `仅取第 ${src.episode} 集高光，独立编排成片`,
        badge: '单集独立'
      });
    }
  });
  return result;
}

export function buildMontageCandidates(
  project: Project,
  seed: number,
  allowedSourceIDs?: Set<string> | null
): MontageCandidate[] {
  const active = activeAnalyzedSources(project, allowedSourceIDs);
  if (active.length === 0) return [];
  if (project.candidateScope === '单集独立') {
    if (active.length === 1) {
      return buildStyleVariantCandidates(project, active, seed, `第${active[0].episode}集 · `);
    }
    return buildOneCandidatePerEpisode(project, active, seed);
  }
  return buildStyleVariantCandidates(project, active, seed);
}

export function applyCandidateToProject(project: Project, candidate: MontageCandidate): void {
  project.activeCandidateID = candidate.id;
  project.preferredCutStyle = candidate.style;
  project.clips = candidate.clips.map(cloneClipFresh);
  project.updatedAt = Date.now();
}

export function assembleProjectCandidates(
  project: Project,
  allowedSourceIDs?: Set<string> | null
): void {
  const candidates = buildMontageCandidates(project, project.variationCounter, allowedSourceIDs);
  if (project.clips.length > 0) {
    project.versions.push({
      id: makeUUID(),
      date: Date.now(),
      clips: structuredClone(project.clips)
    });
  }
  project.montageCandidates = candidates;
  const activeSources = activeAnalyzedSources(project, allowedSourceIDs);
  project.lastCandidateSourceIDs = activeSources.map((s) => s.id);
  const cutStyle: CutStyle = project.preferredCutStyle ?? '顺剪';
  const multiSingle = project.candidateScope === '单集独立' && activeSources.length >= 2;
  const chosen = multiSingle
    ? candidates[0]
    : candidates.find((c) => c.style === cutStyle) ?? candidates[0];
  if (chosen) {
    applyCandidateToProject(project, chosen);
  } else {
    project.activeCandidateID = null;
    project.clips = [];
    project.updatedAt = Date.now();
  }
}
