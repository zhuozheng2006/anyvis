import { useMemo, useState, type KeyboardEvent } from 'react';
import type { TimelineMarker } from './core/types';
import { formatTimestamp } from './storyboard';
import type { TimelineEntry } from './timeline-navigation';
import './timeline-overview.css';

interface Props {
  entries: TimelineEntry[];
  markers: TimelineMarker[];
  duration: number;
  time: number;
  visibleStart: number;
  visibleEnd: number;
  selectedRootId: string | null;
  onChoose(entry: TimelineEntry): void;
  onSeek(time: number): void;
}

type TimedEntry = TimelineEntry & { start: number; duration: number };

// Each cue can overlap a shot and other cues. Paint continuous audible spans
// once, even when a repeated definition expands into hundreds of occurrences.
function audioSpans(timed: TimedEntry[]) {
  const cues = timed.filter(e => e.action.type === 'audio_play' && e.action.fields.muted !== 'yes');
  const spans: { start: number; end: number }[] = [];
  for (const cue of cues.sort((a, b) => a.start - b.start)) {
    const end = cue.start + cue.duration;
    const previous = spans.at(-1);
    if (previous && previous.end >= cue.start) previous.end = Math.max(previous.end, end);
    else spans.push({ start: cue.start, end });
  }
  return spans;
}

const rounded = (seconds: number) => Math.round(seconds * 1000) / 1000;
function stamp(seconds: number) {
  const value = rounded(seconds);
  const fraction = String(value).split('.')[1];
  return formatTimestamp(value) + (fraction ? '.' + fraction : '');
}

// Arrow keys browse without changing the selection, playhead or undo history.
function browse(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  // Keep editing commands away from the read-only map. Leave search,
  // playback, Escape and application shortcuts to their usual handlers.
  if (['delete', 'backspace', 'c', 'd', 'm'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 };
  event.preventDefault();
  event.stopPropagation();
  buttons[next[event.key as keyof typeof next]]?.focus({ preventScroll: true });
}

/** A read-only map of the scene, independent of the editor's drag and snap scale. */
export function TimelineOverview({ entries, markers, duration, time, visibleStart, visibleEnd, selectedRootId, onChoose, onSeek }: Props) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const { shots, audio, dynamic } = useMemo(() => {
    const timed = entries.filter((e): e is TimedEntry => e.start !== null && e.duration !== null && e.duration > 0);
    return {
      shots: timed.filter(e => e.depth === 0 && e.action.type !== 'audio_play'),
      audio: audioSpans(timed),
      dynamic: entries.some(e => e.start === null || e.duration === null),
    };
  }, [entries]);

  if (!(duration > 0) || !Number.isFinite(duration)) {
    return <div className="tl-overview tl-overview-empty">{dynamic ? '时长未知，可通过搜索定位积木' : '暂无有时长的片段'}</div>;
  }

  const clamp = (seconds: number) => Math.max(0, Math.min(duration, seconds));
  const percent = (seconds: number) => clamp(seconds) / duration * 100 + '%';
  const first = clamp(visibleStart), last = Math.max(first, clamp(visibleEnd));
  const selected = entries.find(e => !e.depth && e.rootId === selectedRootId);
  const current = shots.find(e => time < e.start + e.duration);
  const browsing = shots.find(e => e.key === focused);
  const focusable = browsing ?? shots.find(e => e.rootId === selectedRootId) ?? current ?? shots.at(-1);
  const preview = shots.find(e => e.key === hovered) ?? browsing ?? selected ?? focusable;

  return (
    <section className="tl-overview" aria-label="全章总览">
      <div className="tl-overview-caption">
        <strong>全章总览</strong>
        <span title={preview?.title}>{preview?.title}</span>
        <small>{last > first ? `可视 ${stamp(first)} – ${stamp(last)}` : dynamic ? '当前时长未知' : '已超出片段范围'}</small>
      </div>
      <div className="tl-overview-map">
        <div role="toolbar" aria-label="镜头定位" onKeyDown={browse}>
          {shots.map((entry, index) => {
            const number = entry.title.match(/^\d+(?:[.．]\d+)*(?=\s|$)/)?.[0];
            const label = number ? entry.title.slice(number.length).trim() : entry.title;
            const description = `${entry.title} · ${stamp(entry.start)} – ${stamp(entry.start + entry.duration)}`;
            return (
              <button type="button" className="tl-overview-shot" key={entry.key}
                data-root-id={entry.rootId} aria-label={description} title={description}
                tabIndex={entry === focusable ? 0 : -1}
                aria-pressed={entry === selected} style={{ left: percent(entry.start), width: percent(entry.duration) }}
                onMouseEnter={() => setHovered(entry.key)} onMouseLeave={() => setHovered(null)}
                onFocus={() => { setFocused(entry.key); setHovered(null); }} onBlur={() => setFocused(null)}
                onClick={() => onChoose(entry)}>
                <b>{number || String(index + 1).padStart(2, '0')}</b>
                {label && <span>{label}</span>}
              </button>
            );
          })}
        </div>
        {audio.map(span => <i key={span.start} className="tl-overview-audio"
          style={{ left: percent(span.start), width: percent(span.end - span.start) }}/>)}
        {last > first && <i className="tl-overview-range" style={{ left: percent(first), width: percent(last - first) }}/>}
        {markers.map(marker => marker.time <= duration && <i key={marker.id} className="tl-overview-marker"
          title={`${marker.label} · ${stamp(marker.time)}`} style={{ left: percent(marker.time), backgroundColor: marker.color }}/>)}
        {time >= 0 && time <= duration && <i className="tl-overview-head" style={{ left: percent(time) }}/>}
      </div>
      <div className="tl-overview-ruler">
        <span>00:00</span>
        {[0.25, 0.5, 0.75].map(f => <span className="tl-overview-tick" key={f}
          style={{ left: percent(duration * f) }}>{stamp(duration * f)}</span>)}
        <span className="tl-overview-end">{dynamic && '已知 '}{stamp(duration)} · {rounded(duration)} 秒</span>
        <input type="range" aria-label="总览播放头" aria-valuetext={stamp(clamp(time))}
          min={0} max={duration} step="any" value={clamp(time)}
          onChange={event => onSeek(event.currentTarget.valueAsNumber)} />
      </div>
    </section>
  );
}
