import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Timeline as TimelineEditor, type TimelineState } from '@xzdarcy/react-timeline-editor';
import { ArrowLeft, ArrowRight, Bookmark, Clock3, Copy, Layers3, Magnet, Maximize2, Minus, Music2, Palette, Pause, Play, Plus, Scissors, SkipBack, Sparkles, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import type { TimelineRow } from '@xzdarcy/timeline-engine';
import type { Project } from './core/types';
import { expansionError } from './core/project';
import { CURATED_BLOCK_CATALOG, getBlockDefinition } from './core/catalog';
import { actionLabel, actionTrack, appendAction, duplicateAction, managedDefinition, managedObject, parallelWithNext, removeAction, removeActions, reorderAction, scaleActionsDuration, timelineClips, updateAction } from './authoring';
import { audioClips, checkedEdit, committedClipRange, editAudioClip, frameTime, moveAnimationClip, moveAnimationClips, resizeAnimationClip, splitActionClip, splitAudioClip } from './timeline-model';
import { AudioWaveform } from './AudioWaveform';
import { ActionInspector } from './ActionInspector';
import { TimelineMarkerBar, addMarker, clearMarkers, removeMarker, snapTimeToMarkers, updateMarker } from './TimelineMarkerBar';
import { SmartMarkerModal } from './SmartMarkerModal';
import { canUsePlaybackSpaceShortcut, canUseWorkspaceShortcut } from './studio-shortcuts';
import { classifyActionCategory } from './timeline-category';
import { TimelineOverview } from './TimelineOverview';
import { TimelineSearch } from './TimelineSearch';
import { TimelineShot } from './TimelineShot';
import { buildTimelineEntries, timelineTitle, type TimelineEntry } from './timeline-navigation';
import { timecode } from './timeline-time';
import '@xzdarcy/react-timeline-editor/dist/react-timeline-editor.css';
import './timeline.css';
import './timeline-navigation.css';

interface Props {
  project: Project; selectedId: string | null; time: number; playing?: boolean; canPlay?: boolean;
  onChange(project: Project): void; onSelect(id: string): void; onShowBlocks(id: string): void;
  onSeek(time: number): void; onError(message: string): void; onPlay?(): void;
  onMusicSettings?(): void;
  selectedIds?: string[];
  onSelectIds?(ids: string[]): void;
  initialOccurrence?: string;
  onOccurrenceChange?(key: string | undefined): void;
}
const palette = ['#6ca6ed', '#b295e8', '#72bfa5', '#e4ad63', '#e089aa'];
const rulerStartLeft = 16;
const clipName = (action: TimelineEntry['action']) => action.type === 'sequence' ? timelineTitle(action) : actionLabel(action);
const effects = { animation: { id: 'animation', name: '动画' }, audio: { id: 'audio', name: '配音' }, event: { id: 'event', name: '事件' } };
export { timecode } from './timeline-time';
export function Timeline(props: Props) {
  const overBudget = useMemo(() => expansionError(props.project.actions), [props.project.actions]);
  if (overBudget) return (
    <section className="tl-editor tl-budget-error" aria-label="动画时间轴">
      <strong>时间轴暂不能展开</strong>
      <p role="alert">{overBudget.message}</p>
      <button type="button" onClick={() => props.onShowBlocks(overBudget.blockId)}>定位重复积木</button>
    </section>
  );
  return <TimelineContent key={props.project.id} {...props} />;
}

function TimelineContent({ project, selectedId, selectedIds: propsSelectedIds, initialOccurrence, onOccurrenceChange, time, playing = false, canPlay = false, onChange, onSelect, onSelectIds, onShowBlocks, onSeek, onError, onPlay, onMusicSettings }: Props) {
  const [scale, setScale] = useState(80), [snapping, setSnapping] = useState(true);
  const [adding, setAdding] = useState(false), [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0), [hint, setHint] = useState('');
  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>([]);
  const [box, setBox] = useState<{ active: boolean; startX: number; startY: number; currentX: number; currentY: number } | null>(null);
  const [smartMarkerOpen, setSmartMarkerOpen] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{ trackX: number; x: number } | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [colorMode, setColorMode] = useState<'category' | 'track'>('category');

  const editor = useRef<TimelineState>(null), trackLabels = useRef<HTMLDivElement>(null), surface = useRef<HTMLDivElement>(null);
  const clips = useMemo(() => timelineClips(project.actions), [project.actions]);
  const audio = useMemo(() => audioClips(project), [project]);
  const entries = useMemo(() => buildTimelineEntries(project, audio), [project, audio]);
  const audioById = useMemo(() => new Map(audio.map(clip => [clip.id, clip])), [audio]);
  const entriesByAudio = useMemo(() => new Map(entries.filter(e => e.audioId).map(e => [e.audioId, e])), [entries]);
  const roots = useMemo(() => entries.filter(e => !e.depth), [entries]);
  const [viewWidth, setViewWidth] = useState(600);
  const [mapOpen, setMapOpen] = useState<boolean | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [focusAfterNavigation, setFocusAfterNavigation] = useState<'selection' | 'overview' | null>(null);

  // A selected child can survive returning to the top-level tracks. Never
  // carry that hidden definition into a Shift-click or marquee batch edit.
  const rootIds = useMemo(() => new Set(project.actions.map(a => a.id)), [project.actions]);
  const trackSelection = useCallback((ids: string[]) =>
    ids.length > 1 ? ids.filter(id => rootIds.has(id)) : ids, [rootIds]);
  const selectedIds = useMemo(() => trackSelection(propsSelectedIds ?? (
    internalSelectedIds.length > 0 ? internalSelectedIds : selectedId ? [selectedId] : []
  )), [trackSelection, propsSelectedIds, internalSelectedIds, selectedId]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const handleSelectIds = useCallback((requested: string[]) => {
    const ids = trackSelection(requested);
    // Notify the primary item first: existing parents may reset their selection
    // in onSelect. The complete selection must be the final update.
    onSelect(ids[0] ?? '');
    if (onSelectIds) onSelectIds(ids);
    else setInternalSelectedIds(ids);
  }, [onSelectIds, onSelect, trackSelection]);

  const primarySelectedId = selectedIds[0] ?? selectedId;
  const [occurrence, setOccurrence] = useState<string | undefined>(() => {
    if (initialOccurrence && entries.some(e => e.key === initialOccurrence && e.action.id === primarySelectedId)) return initialOccurrence;
    return entries.slice().reverse().find(e => e.action.id === primarySelectedId && e.start !== null && frameTime(e.start, project.scene.fps) <= time)?.key;
  });
  const selectedEntry = entries.find(e => e.key === occurrence && e.action.id === primarySelectedId)
    ?? entries.find(e => e.action.id === primarySelectedId);
  const sharedOccurrence = selectedEntry?.shared ? selectedEntry.key : undefined;
  useEffect(() => { onOccurrenceChange?.(sharedOccurrence); }, [onOccurrenceChange, sharedOccurrence]);
  const selected = selectedEntry?.action;
  const [focusedId, setFocusedId] = useState<string | null>(() => selectedEntry?.depth ? selectedEntry.rootId : null);
  const selectedRoot = roots.find(e => e.rootId === selectedEntry?.rootId);
  const expandable = selectedRoot && entries.some(e => e.depth && e.rootId === selectedRoot.rootId);
  const shot = focusedId && expandable && (selectedEntry?.depth || selectedRoot.rootId === focusedId) ? selectedRoot : undefined;
  const children = useMemo(() => shot ? entries.filter(e => e.rootId === shot.rootId && e.depth) : [], [entries, shot]);
  const selectedClip = clips.find(c => c.action.id === primarySelectedId);
  const selectedAudio = selectedEntry?.audioId ? audioById.get(selectedEntry.audioId) : undefined;
  const definition = selected && getBlockDefinition(selected.type);
  const visual = clips.filter(c => c.action.type !== 'audio_play');
  const unknown = [...visual.filter(c => c.start === null || c.duration === null).map(c => ({ ...c, id: c.action.id })), ...audio.filter(c => c.start === null).map(c => ({ ...c, track: String(c.action.fields.name) }))];
  const tracks = [...new Set(visual.filter(c => c.start !== null && c.duration !== null).map(c => c.track))];
  const knownEnd = Math.max(0, ...entries.map(e => e.start === null ? 0 : e.start + (e.duration ?? 0)));
  const showMap = mapOpen ?? (knownEnd * 8 > viewWidth - rulerStartLeft);
  const musicEnabled = project.scene.backgroundMusic === 'piano', musicId = 'anyvis:default-piano';
  const tick = scale < 24 ? 5 : scale < 48 ? 2 : 1;
  const minTicks = Math.ceil(Math.min(600, Math.max(10, knownEnd + 3)) / tick);
  const labels = [...tracks.map((name, i) => ({ id: `visual:${i}`, name, colour: palette[i % palette.length], audio: false })), ...audio.map(c => ({ id: c.id, name: String(c.action.fields.name), colour: '#6ec5a6', audio: true })), ...(musicEnabled ? [{ id: musicId, name: '默认钢琴配乐', colour: '#d4b481', audio: true }] : [])];

  const rows: TimelineRow[] = useMemo(() => [
    ...tracks.map((track, i) => ({ id: `visual:${i}`, actions: visual.filter(c => c.track === track && c.start !== null && c.duration !== null).map(c => ({
      id: c.action.id, start: c.start!, end: c.start! + Math.max(1 / project.scene.fps, c.duration!),
      effectId: c.duration === 0 ? 'event' : 'animation', selected: selectedIdSet.has(c.action.id),
      movable: true, flexible: c.duration! > 0 && typeof c.action.fields.duration === 'number' && !getBlockDefinition(c.action.type)?.container, minStart: 0, maxEnd: 600,
    })) })),
    ...audio.map(c => ({ id: c.id, actions: c.start === null ? [] : [{ id: c.id, start: c.start, end: c.start + Math.max(1 / project.scene.fps, c.duration), effectId: 'audio', selected: selectedIdSet.has(c.action.id) && (c.action.id !== primarySelectedId || selectedAudio?.id === c.id), movable: c.editable && c.duration > 0, flexible: c.editable && c.duration > 0, minStart: 0, maxEnd: c.stop ?? 600 }] })),
    ...(musicEnabled ? [{ id: musicId, actions: [{ id: musicId, start: 0, end: Math.max(.1, knownEnd), effectId: 'audio', movable: false, flexible: false }] }] : []),
  ], [project, selectedIdSet, selectedAudio, primarySelectedId, revision]); // Fresh projection also rolls back rejected gestures; library mutates its own copy.

  useEffect(() => { editor.current?.setTime(time); }, [time, revision, scale, shot]);
  useLayoutEffect(() => {
    const node = surface.current?.querySelector<HTMLElement>('.timeline-editor');
    if (!node) return;
    const measure = () => { if (node.clientWidth) setViewWidth(node.clientWidth); };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }
  }, [shot]);

  const resolveId = (id: string) => audioById.get(id)?.action.id || id;
  const selectClip = (id: string, multi = false) => {
    const resolved = resolveId(id);
    const entry = entriesByAudio.get(id);
    if (entry) setOccurrence(entry.key);
    if (!multi) handleSelectIds([resolved]);
    else handleSelectIds(selectedIds.includes(resolved) ? selectedIds.filter(i => i !== resolved) : [...selectedIds, resolved]);
  };
  const mutate = (operation: () => Project): boolean => {
    try { const next = operation(); onChange(next); setHint(''); return true; }
    catch (error) { onError((error as Error).message); return false; }
    finally { setRevision(v => v + 1); }
  };

  const deleteSelectedActions = () => {
    if (selectedIds.length === 0) return;
    const toRemove = [...selectedIds];
    if (mutate(() => removeActions(project, toRemove))) handleSelectIds([]);
  };

  const commit = (id: string, start: number, end: number, mode: 'move' | 'left' | 'right') => {
    const resolved = resolveId(id);
    const isMulti = selectedIds.length > 1 && selectedIds.includes(resolved);
    if (!isMulti) handleSelectIds([resolved]);
    const clip = audioById.get(id);
    const snap = (value: number) => (snapping && project.scene.markers?.length ? snapTimeToMarkers(project.scene.markers, value) : value);
    const { start: nextStart, end: nextEnd } = committedClipRange(start, end, mode, snap);
    if (clip) {
      mutate(() => editAudioClip(project, clip, nextStart, nextEnd, mode));
    } else if (mode === 'move') {
      if (isMulti) {
        mutate(() => moveAnimationClips(project, selectedIds, nextStart, resolved));
      } else {
        mutate(() => moveAnimationClip(project, resolved, nextStart));
      }
    } else {
      mutate(() => resizeAnimationClip(project, resolved, nextEnd - nextStart));
    }
  };

  const seek = (value: number) => onSeek(frameTime(Math.max(0, Math.min(600, value)), project.scene.fps));
  const add = (type: string) => {
    try {
      const fields = getBlockDefinition(type)?.fields || [];
      const track = selected ? actionTrack(selected) : tracks.find(t => !['场景与逻辑', '编排'].includes(t));
      const result = appendAction(project, type, fields.some(f => f.name === 'target') && track && !['场景与逻辑', '编排'].includes(track) ? { target: track } : {});
      onChange(result.project); handleSelectIds([result.action.id]); setAdding(false);
    } catch (error) {
      onError(error instanceof Error ? error.message : '无法添加动画。');
    }
  };
  const options = CURATED_BLOCK_CATALOG.filter(d => !managedDefinition(d) && !['code', 'audio_play'].includes(d.type) && [d.label, d.category, d.type].join(' ').toLowerCase().includes(query.toLowerCase()));
  // The real editor stays at a scale where frame snapping and drag handles
  // are usable. The overview and the shot ruler are read-only projections.
  const [target, setTarget] = useState<{ at: number; row?: number } | null>(null);
  useLayoutEffect(() => {
    if (!target || shot) return;
    const width = surface.current?.querySelector('.timeline-editor')?.clientWidth || viewWidth;
    const maxLeft = minTicks * tick * scale + rulerStartLeft - width;
    const left = Math.max(0, Math.min(maxLeft, target.at * scale - width * .33));
    editor.current?.setScrollLeft(left);
    setScrollLeft(left);
    if (target.row !== undefined) editor.current?.setScrollTop(Math.max(0, target.row * 58 - 10));
    setTarget(null);
  }, [target, shot, scale, viewWidth, tick, minTicks]);
  useLayoutEffect(() => {
    if (!focusAfterNavigation) return;
    const selector = focusAfterNavigation === 'overview' ? '.tl-overview-shot[aria-pressed="true"]' : '.tl-child-row[tabindex="0"]';
    (panel.current?.querySelector<HTMLElement>(selector) ?? surface.current)?.focus({ preventScroll: true });
    setFocusAfterNavigation(null);
  }, [focusAfterNavigation]);
  const returnToOverview = (at = time) => {
    if (shot) setFocusAfterNavigation('overview');
    setFocusedId(null);
    setMapOpen(true);
    setTarget({ at });
  };
  const fit = () => {
    returnToOverview(0);
    setScale(Math.max(8, Math.min(240, (viewWidth - rulerStartLeft - 8) / Math.max(5, knownEnd))));
  };
  const choose = (entry: TimelineEntry) => {
    const container = entry.depth > 0 || entries.some(e => e.rootId === entry.rootId && e.depth);
    setOccurrence(entry.key);
    handleSelectIds([entry.action.id]);
    setFocusedId(container ? entry.rootId : null);
    setHoverInfo(null);
    setHint('');
    setAdding(false);
    if (entry.start !== null) {
      seek(entry.start);
      if (!container) setTarget({ at: entry.start, row: rows.findIndex(r => r.actions.some(a => a.id === (entry.audioId ?? entry.action.id))) });
    }
  };
  const jump = (value: number) => {
    seek(value);
    if (shot && shot.start !== null && shot.duration !== null && value >= shot.start && value <= shot.start + shot.duration) return;
    setFocusedId(null); setTarget({ at: value });
  };
  const shiftOrder = (direction: number) => {
    if (!selectedClip) return;
    const index = selectedClip.index, before = direction < 0 ? clips[index - 1]?.action.id : clips[index + 2]?.action.id || null;
    mutate(() => checkedEdit(project, reorderAction(project, selectedClip.action.id, before)));
  };

  const fps = project.scene.fps;
  const hoverTime = hoverInfo ? Math.max(0, (hoverInfo.trackX + scrollLeft - rulerStartLeft) / scale) : 0;
  const canSplitVisual = Boolean(
    selectedClip &&
    selectedClip.start !== null &&
    selectedClip.duration !== null &&
    selectedClip.duration >= 2 / fps - 1e-8 &&
    time > selectedClip.start + 1 / fps - 1e-8 &&
    time < selectedClip.start + selectedClip.duration - 1 / fps + 1e-8 &&
    (selectedClip.action.type === 'wait' || (selectedClip.action.type === 'shift' && selectedClip.action.fields.easing === 'linear'))
  );
  const handleSplitVisual = () => {
    if (!selectedClip || !canSplitVisual) return;
    mutate(() => {
      const result = splitActionClip(project, selectedClip, time);
      handleSelectIds([result.id]);
      return result.project;
    });
  };

  const handleAddMarker = () => {
    mutate(() => {
      const res = addMarker(project, time);
      setHint(`已在 ${timecode(res.marker.time, project.scene.fps)} 添加标记：${res.marker.label}`);
      return res.project;
    });
  };

  const selecting = box !== null;
  const boxRef = useRef(box);
  boxRef.current = box;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const handleSelectIdsRef = useRef(handleSelectIds);
  handleSelectIdsRef.current = handleSelectIds;

  useEffect(() => {
    if (!selecting) return;
    const handleWindowMouseMove = (e: MouseEvent) => {
      setBox(prev => {
        if (!prev) return null;
        const dx = e.clientX - prev.startX;
        const dy = e.clientY - prev.startY;
        const active = prev.active || Math.abs(dx) > 4 || Math.abs(dy) > 4;
        return { ...prev, active, currentX: e.clientX, currentY: e.clientY };
      });
    };
    const handleWindowMouseUp = (e: MouseEvent) => {
      const prev = boxRef.current;
      if (prev?.active) {
        const boxLeft = Math.min(prev.startX, prev.currentX);
        const boxRight = Math.max(prev.startX, prev.currentX);
        const boxTop = Math.min(prev.startY, prev.currentY);
        const boxBottom = Math.max(prev.startY, prev.currentY);

        const actionEls = surface.current?.querySelectorAll<HTMLElement>('.timeline-editor-action');
        const hitIds: string[] = [];
        actionEls?.forEach(el => {
          const elRect = el.getBoundingClientRect();
          const intersects = !(elRect.right < boxLeft || elRect.left > boxRight || elRect.bottom < boxTop || elRect.top > boxBottom);
          if (intersects) {
            const id = el.querySelector('[data-action-id]')?.getAttribute('data-action-id') || el.getAttribute('data-action-id');
            if (id && id !== musicId) {
              hitIds.push(resolveId(id));
            }
          }
        });
        const uniqueHits = Array.from(new Set(hitIds));
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          handleSelectIdsRef.current(Array.from(new Set([...selectedIdsRef.current, ...uniqueHits])));
        } else {
          handleSelectIdsRef.current(uniqueHits);
        }
      }
      setBox(null);
    };
    const cancelMarquee = () => setBox(null);
    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('blur', cancelMarquee);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('blur', cancelMarquee);
    };
  }, [selecting]);

  const inspector = selected && <ActionInspector key={selected.id} action={selected} actions={project.actions} assets={project.assets}
    frameAspect={project.scene.width / project.scene.height}
    fields={managedObject(selected) ? ['appear', 'duration', 'mode'].filter(name => definition?.fields.some(f => f.name === name)) : undefined}
    onChange={fields => mutate(() => updateAction(project, selected.id, fields))} onError={onError}/>;

  return <section ref={panel} className="tl-editor" aria-label="动画时间轴" onKeyDown={event => {
    if (!canUseWorkspaceShortcut(event.nativeEvent)) return;
    // Leave application/browser shortcuts (save, undo, history navigation) alone.
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '/') {
      event.preventDefault(); search.current?.focus();
    }
    else if (event.key === 'Escape' && shot) { event.preventDefault(); returnToOverview(); }
    else if ((shot || selectedEntry?.depth) && ['d', 'c', 'delete', 'backspace'].includes(event.key.toLowerCase())) {
      event.preventDefault(); setHint('请在积木中调整子动作的结构。');
    }
    else if (event.code === 'Space') {
      if (!canUsePlaybackSpaceShortcut(event.nativeEvent)) return;
      event.preventDefault(); if (canPlay) onPlay?.();
    }
    else if (event.key === ',' || (event.key === 'ArrowLeft' && !event.shiftKey)) { event.preventDefault(); seek(time - 1 / project.scene.fps); }
    else if (event.key === '.' || (event.key === 'ArrowRight' && !event.shiftKey)) { event.preventDefault(); seek(time + 1 / project.scene.fps); }
    else if (event.key === 'ArrowLeft' && event.shiftKey) { event.preventDefault(); seek(time - 10 / project.scene.fps); }
    else if (event.key === 'ArrowRight' && event.shiftKey) { event.preventDefault(); seek(time + 10 / project.scene.fps); }
    else if (event.key.toLowerCase() === 'k' && !event.repeat) { event.preventDefault(); if (canPlay) onPlay?.(); }
    else if (event.key.toLowerCase() === 'j' && !event.repeat) { event.preventDefault(); seek(Math.max(0, time - 10 / project.scene.fps)); }
    else if (event.key.toLowerCase() === 'l' && !event.repeat) { event.preventDefault(); seek(Math.min(knownEnd, time + 10 / project.scene.fps)); }
    else if (event.key === 'Home') { event.preventDefault(); seek(0); }
    else if (event.key === 'End') { event.preventDefault(); seek(knownEnd); }
    else if (event.key.toLowerCase() === 's' && !event.repeat) setSnapping(v => !v);
    else if (event.key.toLowerCase() === 'c' && !event.repeat) {
      if (selectedAudio && selectedAudio.editable && selectedAudio.start !== null) {
        event.preventDefault();
        mutate(() => {
          const result = splitAudioClip(project, selectedAudio, time);
          handleSelectIds([result.id]);
          return result.project;
        });
      } else if (canSplitVisual) {
        event.preventDefault();
        handleSplitVisual();
      }
    }
    else if (event.key.toLowerCase() === 'd' && !event.repeat && selected) {
      event.preventDefault();
      mutate(() => {
        const result = duplicateAction(project, selected.id);
        handleSelectIds([result.action.id]);
        return result.project;
      });
    }
    else if (event.key.toLowerCase() === 'm' && !event.repeat) {
      event.preventDefault();
      handleAddMarker();
    }
    else if (event.key === 'Escape') { event.preventDefault(); handleSelectIds([]); }
    else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds.length > 0) {
      event.preventDefault();
      deleteSelectedActions();
    }
  }}>
    <div className="tl-toolbar">
      <button aria-label="回到开头" onClick={() => seek(0)}><SkipBack size={15}/></button>
      <button aria-label={playing ? '暂停时间轴预览' : '播放时间轴预览'} disabled={!canPlay} title={canPlay ? '空格：播放 / 暂停' : '先生成预览'} onClick={onPlay}>{playing ? <Pause size={15}/> : <Play size={15}/>}</button>
      <span className="tl-timecode">{timecode(time, project.scene.fps)}</span><small className="tl-fps">{project.scene.fps} FPS</small><div className="tl-spacer"/>
      <button aria-label="磁性吸附" aria-pressed={snapping} title="吸附片段边缘与帧网格（S）" onClick={() => setSnapping(v => !v)}><Magnet size={15}/></button>
      <button aria-label="添加时间轴标记" title="在当前播放头处添加时间标记（M）" onClick={handleAddMarker}><Bookmark size={14}/> <span>标记</span></button>
      <button aria-label="节奏标记助手" title="按设定间隔、BPM 或实际动作起点生成标记"
        onClick={() => knownEnd > 600 ? onError('请先将作品缩短到 10 分钟以内，再生成节奏标记。') : setSmartMarkerOpen(true)}>
        <Sparkles size={14}/> <span>节奏标记</span>
      </button>
      <button aria-label="设置默认配乐" title={musicEnabled ? '自动钢琴配乐' : '当前无默认配乐'} onClick={onMusicSettings}><Music2 size={14}/> <span>配乐</span></button>
      <button
        type="button"
        className={`tl-color-mode-btn ${colorMode === 'category' ? 'active' : ''}`}
        title="切换时间轴配色模式：按动作分类 / 按轨道统一"
        aria-label={`切换时间轴配色模式（当前：${colorMode === 'category' ? '按动作分类' : '按轨道统一'}）`}
        onClick={() => setColorMode(m => (m === 'category' ? 'track' : 'category'))}
      >
        <Palette size={13} /> <span>{colorMode === 'category' ? '分类色彩' : '轨道色彩'}</span>
      </button>
      <button title="添加等待" aria-label="等待" onClick={() => add('wait')}><Clock3 size={14}/> <span>等待</span></button><button title="添加动画" aria-label="动画" className="tl-add" onClick={() => setAdding(!adding)}><Plus size={14}/> <span>动画</span></button>
      <span className="tl-divider"/><button aria-label="缩小时间轴" disabled={!!shot} onClick={() => setScale(s => Math.max(8, s / 1.4))}><Minus size={14}/></button><input className="tl-scale" aria-label="时间轴缩放" disabled={!!shot} type="range" min="8" max="240" value={scale} onChange={e => setScale(Number(e.target.value))}/><button aria-label="放大时间轴" disabled={!!shot} onClick={() => setScale(s => Math.min(240, s * 1.4))}><Plus size={14}/></button><button aria-label="适合全部片段" title="适合全部片段 · 打开全章总览" onClick={fit}><Maximize2 size={14}/></button>
    </div>
    <div className="tl-navigation">
      <button type="button" aria-label="显示全章总览" title="展开或收起全章总览" aria-pressed={showMap}
        onClick={() => setMapOpen(!showMap)}><Layers3 size={14}/> 总览</button>
      <TimelineSearch entries={entries} roots={roots} input={search} fps={fps} onDismiss={() => setFocusAfterNavigation('selection')} onChoose={entry => {
        setFocusAfterNavigation('selection');
        choose(entry);
      }}/>
      {!shot && expandable && selectedRoot && <button className="tl-expand" onClick={() => choose(selectedEntry?.depth ? selectedEntry : selectedRoot)}>展开子动作 <ArrowRight size={13}/></button>}
      <small>{roots.length} 个片段</small>
    </div>
    {showMap && <TimelineOverview entries={entries} markers={project.scene.markers ?? []} duration={knownEnd} time={time}
      visibleStart={shot ? shot.start ?? 0 : Math.max(0, (scrollLeft - rulerStartLeft) / scale)}
      visibleEnd={shot ? (shot.start === null ? 0 : shot.start + (shot.duration ?? 0)) : Math.max(0, (scrollLeft + viewWidth - rulerStartLeft) / scale)}
      selectedRootId={selectedEntry?.rootId ?? null} onChoose={choose} onSeek={jump}/>}
    <TimelineMarkerBar
      markers={project.scene.markers}
      currentTime={time}
      fps={project.scene.fps}
      onSeek={jump}
      onAddMarker={handleAddMarker}
      onOpenSmartMarker={() => setSmartMarkerOpen(true)}
      onClearAllMarkers={() => mutate(() => clearMarkers(project))}
      onUpdateMarker={(markerId, updates) => mutate(() => updateMarker(project, markerId, updates))}
      onRemoveMarker={markerId => mutate(() => removeMarker(project, markerId))}
    />
    {adding && <div className="tl-library"><input aria-label="搜索动画动作" placeholder="搜索移动、变形、循环…" value={query} onChange={e => setQuery(e.target.value)}/><button onClick={() => setAdding(false)}>关闭</button><div>{options.map(d => <button key={d.type} onClick={() => add(d.type)}><i style={{ background: d.colour }}/>{d.label}</button>)}</div></div>}
    {shot ? <TimelineShot shot={shot} items={children} selectedKey={selectedEntry?.key} fps={fps} time={time}
      onChoose={choose} onSeek={seek} onBack={() => returnToOverview()} onShowBlocks={onShowBlocks}/> :
    <div className="tl-body" ref={surface} tabIndex={0} aria-label="时间轴编辑区"
      onWheel={e => { if (e.ctrlKey || e.metaKey) setScale(s => Math.max(8, Math.min(240, s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)))); }}
      onMouseMove={e => {
        if (!surface.current) return;
        const rect = surface.current.getBoundingClientRect();
        const trackRect = surface.current.querySelector('.timeline-editor')?.getBoundingClientRect();
        if (!trackRect) return;
        const xInTracks = e.clientX - trackRect.left;
        if (xInTracks >= 0) {
          setHoverInfo({ trackX: xInTracks, x: e.clientX - rect.left });
        } else {
          setHoverInfo(null);
        }
      }}
      onMouseLeave={() => setHoverInfo(null)}
      onMouseDown={e => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest('.timeline-editor-action, .timeline-editor-cursor, .timeline-editor-time-area, .tl-labels, .tl-library, .tl-empty, button, input')) return;
        setBox({
          active: false,
          startX: e.clientX,
          startY: e.clientY,
          currentX: e.clientX,
          currentY: e.clientY,
        });
      }}>
      <aside className="tl-labels"><div className="tl-track-heading">轨道<span>{labels.length}</span></div><div className="tl-label-scroll" ref={trackLabels} onWheel={e => { if (trackLabels.current) editor.current?.setScrollTop(trackLabels.current.scrollTop + e.deltaY); }}>{labels.map(label => {
        const isMusic = label.id === musicId;
        const audioClip = !isMusic && label.audio ? audioById.get(label.id) : null;
        const voice = entriesByAudio.get(label.id);
        const warning = voice?.shared ? '，修改会影响所有轮次' : '';
        const isMuted = audioClip ? audioClip.action.fields.muted === 'yes' : false;

        return (
          <div className="tl-track-label" key={label.id}>
            <i style={{ background: label.colour }}/>
            <span title={label.name}>{label.audio && <Music2 size={12}/>} {label.name}</span>
            {audioClip && (
              <button
                type="button"
                className="tl-track-mute-btn"
                title={(isMuted ? '点击取消静音' : '点击静音此配音轨') + warning}
                aria-label={(isMuted ? `取消静音 ${label.name}` : `静音 ${label.name}`) + warning}
                onClick={e => {
                  e.stopPropagation();
                  mutate(() => {
                    return updateAction(project, audioClip.action.id, {
                      muted: isMuted ? 'no' : 'yes',
                    });
                  });
                }}
              >
                {isMuted ? <VolumeX size={12} color="#f87171" /> : <Volume2 size={12} color="#94a3b8" />}
              </button>
            )}
            {voice?.shared ? <small title={voice.context}>第 {voice.rounds.join(' / ')} 轮 · {isMuted ? '全部静音' : '共享配音'}</small> :
              <small>{isMusic ? '配乐 · 自动铺满' : label.audio ? (isMuted ? '配音 · 已静音' : '配音 · 独立音轨') : '动画 · 顺序联动'}</small>}
          </div>
        );
      })}</div></aside>
      <TimelineEditor ref={editor} editorData={rows} effects={effects} style={{ flex: 1, width: 0, height: '100%' }} scale={tick} scaleWidth={scale * tick} scaleSplitCount={tick * project.scene.fps} startLeft={rulerStartLeft} rowHeight={58} minScaleCount={minTicks} maxScaleCount={Math.ceil(600 / tick)} gridSnap={snapping} dragLine={snapping} autoScroll autoReRender={false}
        onChange={() => false}
        onScroll={({ scrollTop, scrollLeft: nextScrollLeft }) => { if (trackLabels.current) trackLabels.current.scrollTop = scrollTop; setScrollLeft(nextScrollLeft); }}
        onCursorDrag={seek} onClickTimeArea={value => { seek(value); return true; }} onClickRow={(_, { time: value }) => seek(value)}
        onClickAction={(e, { action }) => {
          if (action.id === musicId) { onMusicSettings?.(); return; }
          selectClip(action.id, e.shiftKey || e.metaKey || e.ctrlKey);
        }}
        onDoubleClickAction={(_, { action }) => action.id === musicId ? onMusicSettings?.() : onShowBlocks(resolveId(action.id))}
        onActionMoveStart={() => setHint('拖动中…')}
        onActionMoving={({ action, start, end }) => { setHint(`${timecode(start, project.scene.fps)} → ${timecode(end, project.scene.fps)}`); return action.effectId === 'audio' || start <= 600; }}
        onActionMoveEnd={({ action, start, end }) => commit(action.id, start, end, 'move')}
        onActionResizeStart={() => setHint('裁剪中…')}
        onActionResizing={({ action, start, end, dir }) => {
          if (end - start < 1 / project.scene.fps - 1e-8) return false;
          if (action.effectId !== 'audio' && dir === 'left') return false;
          const clip = audioById.get(action.id);
          if (clip && (clip.offset + (dir === 'left' ? start - clip.start! : 0) < -1e-8 || clip.offset + end - clip.start! > clip.sourceDuration + 1e-8)) return false;
          setHint(`${timecode(start, project.scene.fps)} → ${timecode(end, project.scene.fps)}`);
        }}
        onActionResizeEnd={({ action, start, end, dir }) => commit(action.id, start, end, dir)}
        getScaleRender={value => <span>{timecode(value, project.scene.fps).slice(0, -3)}</span>}
        getActionRender={(item, row) => {
          if (item.id === musicId) {
            return (
              <div
                className="tl-item music"
                role="button"
                tabIndex={0}
                aria-label="默认配乐 · 舒缓钢琴"
                title="自动生成并铺满实际作品时长；点击设置音量或选择无配乐"
                onClick={onMusicSettings}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    onMusicSettings?.();
                  }
                }}
                style={{ '--clip-colour': '#d4b481', '--category-color': '#d4b481' } as React.CSSProperties}
              >
                <span className="tl-item-content">
                  <span className="tl-item-category-tag" style={{ backgroundColor: '#d4b481' }}>配乐</span>
                  <Music2 size={12}/> 舒缓钢琴 · 自动铺满
                </span>
                <small>{project.scene.musicGainDb ?? -18} dB · 首尾淡入淡出</small>
              </div>
            );
          }
          const clip = audioById.get(item.id), source = clip?.action || clips.find(c => c.action.id === item.id)?.action;
          if (!source) return null;
          const label = labels.find(l => l.id === row.id);
          const isItemPressed = !!item.selected;
          const containsSelection = !isItemPressed && !!selectedEntry?.depth && selectedEntry.rootId === source.id;
          const named = source.type === 'sequence' && !!String(source.fields.label || '').trim();
          const cat = classifyActionCategory(clip ? { type: 'audio_play', fields: source.fields } : source);
          const clipColour = colorMode === 'category' ? cat.color : (label?.colour || '#6ca6ed');
          return (
            <div
              role="button"
              tabIndex={0}
              data-action-id={source.id}
              data-category={cat.type}
              aria-label={`${clip ? '配音' : clipName(source)} · [${cat.label}] · ${label?.name} · ${timecode(item.start, project.scene.fps)}`}
              aria-pressed={isItemPressed}
              onClick={e => {
                e.stopPropagation();
                selectClip(item.id, e.shiftKey || e.metaKey || e.ctrlKey);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  selectClip(item.id);
                }
              }}
              className={`tl-item ${containsSelection ? 'contains-selection' : ''} ${named ? 'named-sequence' : ''} ${clip ? 'audio' : ''} ${item.effectId === 'event' ? 'event' : ''} ${source.fields.muted === 'yes' ? 'muted' : ''}`}
              style={{
                '--clip-colour': clipColour,
                '--category-color': cat.color,
              } as React.CSSProperties}
              title={clip ? (!clip.editable ? entriesByAudio.get(clip.id)?.context + ' · 在积木中调整配音' : '拖动移动配音；左右边缘裁剪源文件') : `${clipName(source)} · [${cat.label}] 拖动调整顺序；右边缘调整时长；双击打开积木；按住 Shift/Cmd 多选`}
            >
              {clip && <AudioWaveform asset={project.assets?.find(a => a.id === source.fields.asset)} offset={clip.offset} duration={item.end - item.start}/>}
              <span className="tl-item-content">
                <span className="tl-item-category-tag" style={{ backgroundColor: cat.color }}>{cat.label}</span>
                {clip ? <Music2 size={12}/> : getBlockDefinition(source.type)?.container ? <Layers3 size={12}/> : null}
                <span className="tl-item-title">{clip ? String(source.fields.name) : clipName(source)}</span>
              </span>
              <small>{item.effectId === 'event' ? '事件' : `${(item.end - item.start).toFixed(2)}s`}{clip ? ` · ${Number(source.fields.gain)} dB` : ''}</small>
            </div>
          );
        }}/>
      {hoverInfo && (
        <div
          className="tl-hover-pill"
          style={{ left: hoverInfo.x }}
          data-testid="tl-hover-pill"
        >
          {timecode(hoverTime, project.scene.fps)} ({Math.round(hoverTime * project.scene.fps)}F)
        </div>
      )}
      {box && box.active && surface.current && (
        <div className="tl-selection-box" style={{
          left: Math.min(box.startX, box.currentX) - surface.current.getBoundingClientRect().left,
          top: Math.min(box.startY, box.currentY) - surface.current.getBoundingClientRect().top,
          width: Math.abs(box.currentX - box.startX),
          height: Math.abs(box.currentY - box.startY),
        }}/>
      )}
      {!labels.length && <div className="tl-empty"><Layers3 size={28}/><strong>给对象安排第一段动画</strong><p>从右侧添加对象或上传配音，再安排动画。</p></div>}
    </div>}
    {!shot && unknown.length > 0 && <div className="tl-dynamic"><span>动态时长 · 在积木中编排</span>{unknown.map(c => <button key={c.id} onClick={() => { handleSelectIds([c.action.id]); onShowBlocks(c.action.id); }}>{clipName(c.action)} · {c.track}</button>)}</div>}
    <div className="tl-status"><span title="Home 回到开头；End 到已知结尾；Shift + 方向键移动 10 帧；Delete 删除所选片段；C 分割片段；M 添加标记；按住 Shift/Cmd 多选">{hint || (shot ? '单击定位 · 双击打开积木 · ↑ ↓ 选择 · Esc 返回总览' : '拖动片段 · 边缘调整 · C 剃刀分割 · M 标记 · S 吸附 · ← → 逐帧 · Shift/Cmd 多选 · 空格播放')}</span><span>{timecode(knownEnd, project.scene.fps)} {unknown.length ? '+ 动态片段' : ''}</span></div>
    <div className="tl-inspector" key={selectedEntry?.key}>
      {selectedIds.length > 1 ? (
        <div className="tl-batch-bar">
          <strong className="tl-batch-count">已选择 {selectedIds.length} 个片段</strong>
          <span className="tl-batch-hint">拖动任意所选片段可整体调整顺序</span>
          <div className="tl-spacer"/>
          <button aria-label="批量加速所选片段 2x" title="将所选片段时长缩短为 0.5 倍（2x 加速）" onClick={() => mutate(() => scaleActionsDuration(project, selectedIds, 0.5))}>2x 加速</button>
          <button aria-label="批量减速所选片段 0.5x" title="将所选片段时长延长为 2 倍（0.5x 减速）" onClick={() => mutate(() => scaleActionsDuration(project, selectedIds, 2))}>0.5x 减速</button>
          <button aria-label="批量删除所选片段" onClick={deleteSelectedActions}><Trash2 size={14}/> 批量删除 ({selectedIds.length})</button>
          <button onClick={() => handleSelectIds([])}><X size={14}/> 取消选择</button>
        </div>
      ) : selectedEntry?.depth && selected ? <>
        <div className="tl-selection-heading tl-child-heading">
          <strong title={selectedEntry.detail}>{selectedEntry.title}<span>{selectedEntry.detail}</span></strong>
          <span>{selectedEntry.start === null ? '开始时间未知' : '开始 ' + timecode(selectedEntry.start, fps)}</span>
          <button aria-label="定位到积木" onClick={() => onShowBlocks(selected.id)}>定位到积木 <ArrowRight size={13}/></button>
        </div>
        {selectedEntry.shared && <p className="tl-shared" role="note">{selectedEntry.context} · 修改参数会影响所有轮次。</p>}
        {inspector}
      </> : selected ? <><div className="tl-selection-heading"><strong>{selectedAudio ? '配音' : clipName(selected)} <span>{selectedAudio ? String(selected.fields.name) : actionTrack(selected)}</span></strong><span>{(selectedAudio?.start ?? selectedClip?.start) == null ? '开始时间待定' : `开始 ${timecode((selectedAudio?.start ?? selectedClip?.start)!, project.scene.fps)}`}</span><div className="tl-spacer"/>
        {selectedAudio ? <><button aria-label="在播放头处分割配音" disabled={!selectedAudio.editable || selectedAudio.start === null} onClick={() => mutate(() => { const result = splitAudioClip(project, selectedAudio, time); handleSelectIds([result.id]); return result.project; })}><Scissors size={14}/> 分割</button><button aria-label="配音静音" aria-pressed={selected.fields.muted === 'yes'} onClick={() => mutate(() => updateAction(project, selected.id, { muted: selected.fields.muted === 'yes' ? 'no' : 'yes' }))}>{selected.fields.muted === 'yes' ? <VolumeX size={14}/> : <Volume2 size={14}/>} 静音</button></> : <><button aria-label="加速所选片段 2x" title="将所选片段时长缩短为 0.5 倍（2x 加速）" disabled={!selectedClip?.duration} onClick={() => mutate(() => scaleActionsDuration(project, [selected.id], 0.5))}>2x</button><button aria-label="减速所选片段 0.5x" title="将所选片段时长延长为 2 倍（0.5x 减速）" disabled={!selectedClip?.duration} onClick={() => mutate(() => scaleActionsDuration(project, [selected.id], 2))}>0.5x</button><button aria-label="在播放头处分割动画片段" title="支持等待和匀速位移；其他动画暂不支持等价切分（C）" disabled={!canSplitVisual} onClick={handleSplitVisual}><Scissors size={14}/> 分割</button><button aria-label="片段前移" disabled={!selectedClip || selectedClip.index === 0} onClick={() => shiftOrder(-1)}><ArrowLeft size={14}/></button><button aria-label="片段后移" disabled={!selectedClip || selectedClip.index === clips.length - 1} onClick={() => shiftOrder(1)}><ArrowRight size={14}/></button><button title="与后一个片段同时执行" disabled={!selectedClip || selectedClip.index === clips.length - 1} onClick={() => mutate(() => checkedEdit(project, parallelWithNext(project, selected.id)))}><Layers3 size={14}/> 并行</button></>}
        <button aria-label="复制所选片段" title="复制当前所选片段（D）" onClick={() => mutate(() => { const result = duplicateAction(project, selected.id); handleSelectIds([result.action.id]); return result.project; })}><Copy size={14}/> 复制</button><button aria-label="定位到积木" onClick={() => onShowBlocks(selected.id)}>积木</button><button aria-label="删除所选片段" onClick={() => mutate(() => removeAction(project, selected.id))}><Trash2 size={14}/></button></div>
        {inspector}
        {definition?.container && <p className="tl-note">复合片段包含内部动作，双击打开积木。</p>}</> : <p className="tl-note">选择片段编辑参数。动画按顺序联动，可组合并行；配音独立放置和裁剪。按住 Shift / Cmd 多选或框选。</p>}
    </div>
    <SmartMarkerModal
      project={project}
      isOpen={smartMarkerOpen}
      onClose={() => setSmartMarkerOpen(false)}
      onApply={markers => mutate(() => ({ ...project, scene: { ...project.scene, markers } }))}
    />
  </section>;
}
