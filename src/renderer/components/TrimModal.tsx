import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Scissors, X } from 'lucide-react';
import type { Clip, Source } from '@shared/types';
import { NARRATIVE_ROLE_LABELS } from '@shared/types';
import { clock, roleColor, toMediaURL } from '@shared/theme';
import { SourceLanguageHelper } from '@shared/episode-parser';
import { useStudioStore, getCurrentProject, runStudioAction } from '../store/useStudioStore';
import { getPalette } from '@shared/theme';
import { resolveIsDark } from '@shared/theme';

export const TrimModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const trimTarget = useStudioStore((s) => s.trimTarget);
  const setTrimTarget = useStudioStore((s) => s.setTrimTarget);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);

  const project = getCurrentProject(snapshot);
  const source: Source | undefined = useMemo(() => {
    if (!project || !trimTarget) return undefined;
    return project.sources.find((s) => s.id === trimTarget.sourceID);
  }, [project, trimTarget]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(1);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoomLocal, setZoomLocal] = useState(true);
  const [reason, setReason] = useState('手动精修片段');
  const [submitting, setSubmitting] = useState(false);

  const duration = Math.max(0.5, source?.duration ?? 10);
  const isDark = resolveIsDark(snapshot?.displaySettings.appearance ?? '黑夜模式', systemPrefersDark);
  const palette = getPalette(isDark);

  const startRef = useRef(start);
  const endRef = useRef(end);
  const playheadRef = useRef(playhead);
  const durationRef = useRef(duration);
  startRef.current = start;
  endRef.current = end;
  playheadRef.current = playhead;
  durationRef.current = duration;

  const existingClip: Clip | undefined = useMemo(() => {
    if (!project || !trimTarget || trimTarget.kind !== 'timelineClip') return undefined;
    return project.clips.find((c) => c.id === trimTarget.clipID);
  }, [project, trimTarget]);

  const sourcePickClip: Clip | undefined = useMemo(() => {
    if (!source || !trimTarget || trimTarget.kind !== 'pickEdit') return undefined;
    return source.highlights?.[trimTarget.pickIndex];
  }, [source, trimTarget]);

  const targetIdentityKey = useMemo(() => {
    if (!trimTarget) return '';
    if (trimTarget.kind === 'timelineClip') return `clip:${trimTarget.clipID}`;
    if (trimTarget.kind === 'pickEdit') return `pick:${trimTarget.sourceID}:${trimTarget.pickIndex}`;
    return `append:${trimTarget.sourceID}:${trimTarget.start}:${trimTarget.end}:${trimTarget.initialPlayhead ?? ''}`;
  }, [trimTarget]);

  useEffect(() => {
    if (!trimTarget || !targetIdentityKey) return;
    const s = Math.max(0, Math.min(duration - 0.5, trimTarget.start));
    const e = Math.max(s + 0.5, Math.min(duration, trimTarget.end));
    setStart(s);
    setEnd(e);
    setPlayhead(trimTarget.kind === 'appendFromSource' ? (trimTarget.initialPlayhead ?? s) : s);
    setIsPlaying(false);
    setSubmitting(false);
    setReason(existingClip?.pick.reason ?? sourcePickClip?.pick.reason ?? '手动精修片段');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetIdentityKey]);

  const seekTo = (t: number) => {
    const clamped = Math.max(0, Math.min(durationRef.current, t));
    setPlayhead(clamped);
    if (videoRef.current) {
      try {
        videoRef.current.currentTime = clamped;
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !trimTarget) return;
    if (isPlaying) {
      if (v.currentTime < startRef.current || v.currentTime >= endRef.current - 0.04) {
        v.currentTime = startRef.current;
      }
      void v.play().catch(() => undefined);
    } else {
      v.pause();
    }
  }, [isPlaying, targetIdentityKey]);

  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (!v) return;
      const t = v.currentTime;
      setPlayhead(t);
      if (t >= endRef.current - 0.04) {
        v.pause();
        v.currentTime = startRef.current;
        setPlayhead(startRef.current);
        setIsPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying]);

  // Keyboard shortcuts while TrimModal is open
  useEffect(() => {
    if (!targetIdentityKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const isRangeInput =
        tag === 'INPUT' && ((el as HTMLInputElement).type || '').toLowerCase() === 'range';
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && !isRangeInput)) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        setTrimTarget(null);
      } else if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const step = e.shiftKey ? 0.5 : 0.1;
        seekTo(playheadRef.current - step);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 0.5 : 0.1;
        seekTo(playheadRef.current + step);
      } else if (e.key === '[') {
        e.preventDefault();
        setStart(Math.max(0, Math.min(endRef.current - 0.4, Number(playheadRef.current.toFixed(2)))));
      } else if (e.key === ']') {
        e.preventDefault();
        setEnd(
          Math.min(
            durationRef.current,
            Math.max(startRef.current + 0.4, Number(playheadRef.current.toFixed(2)))
          )
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [targetIdentityKey, setTrimTarget]);

  if (!trimTarget || !source || !project) return null;

  const viewMin = zoomLocal ? Math.max(0, (start + end) * 0.5 - 30) : 0;
  const viewMax = zoomLocal ? Math.min(duration, Math.max(viewMin + 10, (start + end) * 0.5 + 30)) : duration;
  const viewSpan = Math.max(0.5, viewMax - viewMin);

  const nearbyDialogues = source.segments.filter(
    (seg) => seg.end >= start - 12 && seg.start <= end + 12
  );

  const nudgeStart = (delta: number) => {
    const next = Math.max(0, Math.min(end - 0.4, Number((start + delta).toFixed(2))));
    setStart(next);
    seekTo(next);
  };

  const nudgeEnd = (delta: number) => {
    const next = Math.min(duration, Math.max(start + 0.4, Number((end + delta).toFixed(2))));
    setEnd(next);
    seekTo(Math.max(next - 0.5, start));
  };

  const handleSave = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const cleanStart = Number(Math.max(0, start).toFixed(2));
      const cleanEnd = Number(Math.min(duration, Math.max(cleanStart + 0.4, end)).toFixed(2));
      let snap = null;
      if (trimTarget.kind === 'timelineClip' && existingClip) {
        const updated: Clip = {
          ...existingClip,
          pick: {
            ...existingClip.pick,
            start: cleanStart,
            end: cleanEnd,
            reason: reason.trim() || existingClip.pick.reason
          }
        };
        snap = await runStudioAction(() => window.dramacut.replaceTimelineClip(existingClip.id, updated));
      } else {
        const newClip: Clip = {
          id: crypto.randomUUID().toUpperCase(),
          source: source.id,
          audio: source.audio ?? null,
          pick: {
            start: cleanStart,
            end: cleanEnd,
            kind: sourcePickClip?.pick.kind ?? '手动精修',
            reason: reason.trim() || sourcePickClip?.pick.reason || '手动入出点片段',
            score: sourcePickClip?.pick.score ?? 88,
            role: sourcePickClip?.pick.role ?? 'climax'
          }
        };
        snap = await runStudioAction(() =>
          window.dramacut.appendClipsToTimeline([newClip], '精修并加入时间线')
        );
      }
      if (snap) setTrimTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dc-modal-backdrop" onClick={() => setTrimTarget(null)}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 840, height: 590 }}
      >
        {/* Header */}
        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Scissors size={15} color="var(--accent)" />
            <strong style={{ fontSize: 13.5 }}>
              片段入出点精修 · EP{String(source.episode).padStart(2, '0')} ·{' '}
              {SourceLanguageHelper.sourceDisplayName(source)}
            </strong>
            <span className="dc-badge" style={{ background: 'var(--card-secondary)', color: 'var(--text-secondary)' }}>
              片长 {(end - start).toFixed(1)}s
            </span>
          </div>
          <button onClick={() => setTrimTarget(null)} style={{ color: 'var(--text-secondary)' }}>
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          {/* Left: Video + Scrub & Step Controls */}
          <div
            style={{
              width: 490,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              borderRight: '1px solid var(--border)'
            }}
          >
            <div
              style={{
                flex: 1,
                minHeight: 0,
                background: '#05070B',
                borderRadius: 8,
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative'
              }}
            >
              <video
                ref={videoRef}
                src={toMediaURL(source.path)}
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  e.currentTarget.currentTime = playhead;
                }}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
              <div
                style={{
                  position: 'absolute',
                  bottom: 8,
                  left: 10,
                  padding: '2px 8px',
                  borderRadius: 6,
                  background: 'rgba(0,0,0,0.68)',
                  color: '#fff',
                  fontSize: 11
                }}
                className="mono"
              >
                {clock(playhead)} / {clock(duration)}
              </div>
            </div>

            {/* Zoom + Transport */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  onClick={() => setIsPlaying((p) => !p)}
                >
                  {isPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
                  {isPlaying ? '暂停 (Space)' : '试看选中区间 (Space)'}
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => setZoomLocal((z) => !z)}
                >
                  {zoomLocal ? '局部精修 (±30s)' : '全片总览'}
                </button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                快捷键: ←/→ ±0.1s · [ 设起点 · ] 设终点
              </div>
            </div>

            {/* Range Visualizer + Playhead Slider */}
            <div style={{ position: 'relative', height: 28, background: 'var(--card)', borderRadius: 6, padding: '4px 6px' }}>
              <div
                style={{
                  position: 'absolute',
                  top: 4,
                  bottom: 4,
                  left: `${Math.max(0, Math.min(100, ((start - viewMin) / viewSpan) * 100))}%`,
                  width: `${Math.max(1, Math.min(100, ((end - start) / viewSpan) * 100))}%`,
                  background: 'color-mix(in srgb, var(--accent) 30%, transparent)',
                  borderLeft: '2px solid var(--accent)',
                  borderRight: '2px solid var(--accent)',
                  borderRadius: 3
                }}
              />
              <input
                type="range"
                min={viewMin}
                max={viewMax}
                step={0.05}
                value={Math.max(viewMin, Math.min(viewMax, playhead))}
                onChange={(e) => seekTo(Number(e.target.value))}
                style={{
                  position: 'relative',
                  zIndex: 2,
                  width: '100%',
                  height: '100%',
                  opacity: 0.9,
                  cursor: 'pointer'
                }}
                className="dc-slider"
              />
            </div>

            {/* Start / End Fine Steppers */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div style={{ padding: 8, borderRadius: 7, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>起点 (In)</span>
                  <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)' }}>
                    {clock(start)}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeStart(-0.5)}>-0.5s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeStart(-0.1)}>-0.1s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeStart(0.1)}>+0.1s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeStart(0.5)}>+0.5s</button>
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ marginLeft: 'auto', color: 'var(--accent)' }}
                    onClick={() => setStart(Math.max(0, Math.min(end - 0.4, Number(playhead.toFixed(2)))))}
                  >
                    设当前为起点
                  </button>
                </div>
              </div>

              <div style={{ padding: 8, borderRadius: 7, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>终点 (Out)</span>
                  <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)' }}>
                    {clock(end)}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeEnd(-0.5)}>-0.5s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeEnd(-0.1)}>-0.1s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeEnd(0.1)}>+0.1s</button>
                  <button className="dc-btn dc-btn-xs" onClick={() => nudgeEnd(0.5)}>+0.5s</button>
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ marginLeft: 'auto', color: 'var(--accent)' }}
                    onClick={() => setEnd(Math.min(duration, Math.max(start + 0.4, Number(playhead.toFixed(2)))))}
                  >
                    设当前为终点
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Nearby Dialogues & Note */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', padding: 14, gap: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>
              附近台词辅助对齐（{nearbyDialogues.length} 句）
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {nearbyDialogues.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12 }}>
                  当前区间附近暂无台词记录
                </div>
              ) : (
                nearbyDialogues.map((seg, i) => {
                  const inSelected = seg.end >= start && seg.start <= end;
                  const transText = project.showTranslation
                    ? seg.translations[project.translationTarget]
                    : undefined;
                  return (
                    <div
                      key={`${seg.start}-${i}`}
                      onClick={() => seekTo(seg.start)}
                      style={{
                        padding: '7px 9px',
                        borderRadius: 7,
                        background: inSelected
                          ? 'color-mix(in srgb, var(--accent) 12%, transparent)'
                          : 'var(--card)',
                        border: inSelected
                          ? '1px solid color-mix(in srgb, var(--accent) 45%, transparent)'
                          : '1px solid var(--border)',
                        cursor: 'pointer'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          {clock(seg.start)} – {clock(seg.end)}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              const ns = Math.max(0, Math.min(end - 0.4, seg.start));
                              setStart(ns);
                              seekTo(ns);
                            }}
                          >
                            [ 设起点
                          </button>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              const ne = Math.min(duration, Math.max(start + 0.4, seg.end));
                              setEnd(ne);
                            }}
                          >
                            设终点 ]
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 12 }}>{seg.text}</div>
                      {transText && (
                        <div style={{ fontSize: 11, color: 'var(--accent)', marginTop: 2 }}>{transText}</div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {(existingClip ?? sourcePickClip) && (() => {
              const infoClip = (existingClip ?? sourcePickClip)!;
              return (
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: 'var(--card-secondary)',
                    fontSize: 11,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <span
                    className="dc-badge"
                    style={{
                      background: roleColor(infoClip.pick.role, palette),
                      color: '#fff'
                    }}
                  >
                    {NARRATIVE_ROLE_LABELS[infoClip.pick.role]}
                  </span>
                  <span className="truncate">{infoClip.pick.reason}</span>
                </div>
              );
            })()}

            <input
              className="dc-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="片段备注 / 看点说明…"
            />
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8
          }}
        >
          <button className="dc-btn" disabled={submitting} onClick={() => setTrimTarget(null)}>
            取消
          </button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting}
            onClick={() => void handleSave()}
          >
            {submitting
              ? '保存中…'
              : trimTarget.kind === 'timelineClip'
                ? '保存精修区间'
                : '追加到初剪时间线'}
          </button>
        </div>
      </div>
    </div>
  );
};
