import { memo, useEffect, useRef, type CSSProperties, type MouseEvent } from 'react';
import { ArrowLeft, Blocks } from 'lucide-react';
import { classifyActionCategory } from './timeline-category';
import type { TimelineEntry } from './timeline-navigation';
import { timecode } from './timeline-time';

interface Props {
  shot: TimelineEntry;
  items: TimelineEntry[];
  selectedKey?: string;
  time: number;
  fps: number;
  onChoose(entry: TimelineEntry): void;
  onSeek(time: number): void;
  onBack(): void;
  onShowBlocks(id: string): void;
}

/** A read-only view of one container. Only the existing inspector edits
 * definitions. Repeated occurrences are separate positions on this ruler. */
export function TimelineShot({ shot, items, selectedKey, time, fps, onChoose, onBack, onSeek, onShowBlocks }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const start = shot.start, duration = shot.duration;
  const timed = start !== null && duration !== null && duration > 0;
  const position = timed ? percent(time, start, duration) : 0;
  const range = start === null ? '开始时间未知' : duration === null ? '时长未知'
    : timecode(start, fps) + ' – ' + timecode(start + duration, fps);
  const clickedRow = (event: MouseEvent) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('.tl-child-row');
    return button && items[Number(button.dataset.index)];
  };
  useEffect(() => {
    const active = list.current?.querySelector('[aria-pressed="true"]');
    if (active) active.scrollIntoView?.({ block: 'nearest' });
    else if (list.current) list.current.scrollTop = 0;
  }, [selectedKey, shot.key]);
  return <section className="tl-shot" aria-label={'子动作 · ' + shot.title} data-root-id={shot.rootId}
    style={{ '--position': position + '%', '--head': timed && time >= start && time <= start + duration ? 'visible' : 'hidden' } as CSSProperties}>
    <header>
      <button aria-label="返回全章总览" onClick={onBack}><ArrowLeft size={14}/> 返回总览</button>
      <strong title={shot.title}>{shot.title}</strong>
      <small>{items.length} 个子动作</small>
      <button aria-label="定位镜头积木" title="在积木中查看整个片段" onClick={() => onShowBlocks(shot.action.id)}><Blocks size={14}/></button>
    </header>
    <div className="tl-child-axis">
      <span>{range}</span>
      {timed ? <div>
        {[0, .5, 1].map(t => <span key={t}>{timecode(start + duration * t, fps)}</span>)}
        <input type="range" aria-label="片段播放头" aria-valuetext={timecode(Math.min(start + duration, Math.max(start, time)), fps)}
          min={start} max={start + duration} step="any" value={Math.min(start + duration, Math.max(start, time))}
          onChange={e => onSeek(e.currentTarget.valueAsNumber)} />
      </div> : <small>按执行顺序定位积木</small>}
    </div>
    <div className="tl-child-list" ref={list} onClick={event => {
      const row = clickedRow(event);
      if (row) onChoose(row);
    }} onDoubleClick={event => {
      const row = clickedRow(event);
      if (row) onShowBlocks(row.action.id);
    }} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>('.tl-child-row');
      if (!buttons) return;
      const index = Array.from(buttons).indexOf(event.target as HTMLButtonElement);
      if (index === -1) return;
      event.preventDefault();
      buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }}>
      <ShotRows shot={shot} items={items} fps={fps} selectedKey={selectedKey}/>
    </div>
  </section>;
}

function percent(value: number, start: number, duration: number) {
  return Math.max(0, Math.min(100, (value - start) / duration * 100));
}

// The playhead moves via a CSS variable. A playback tick shouldn't rebuild
// up to 2,000 buttons or reclassify every action in a repeated shot.
const ShotRows = memo(function ShotRows({ shot, items, selectedKey, fps }: Pick<Props, 'shot' | 'items' | 'selectedKey' | 'fps'>) {
  const { start, duration } = shot;
  const timed = start !== null && duration !== null && duration > 0;
  const currentIndex = Math.max(0, items.findIndex(item => item.key === selectedKey));
  return items.map((entry, index) => {
    const chosen = selectedKey === entry.key;
    const at = entry.start, length = entry.duration;
    const stamp = at === null ? '开始未知' : timecode(at, fps);
    const displayLength = length === null ? '时长未知' : length === 0 ? '事件' : Number(length.toFixed(3)) + ' 秒';
    const description = [entry.title, entry.detail, entry.context, stamp, displayLength].filter(Boolean).join(' · ');
    const color = classifyActionCategory(entry.action).color;
    const hint = entry.context === shot.title ? '' : entry.context.replace(shot.title + ' › ', '');
    return <button className="tl-child-row" key={entry.key} data-action-id={entry.action.id}
      data-index={index} aria-label={description} aria-pressed={chosen} title={description}
      tabIndex={currentIndex === index ? 0 : -1}>
      <span className="tl-child-name" style={{ paddingLeft: Math.min(entry.depth - 1, 5) * 9 + 9 }}>
        <i style={{ backgroundColor: color }}/>
        <span><strong>{entry.title}</strong>{entry.detail && <span> · {entry.detail}</span>}
          {hint && <small>{hint}</small>}
        </span>
      </span>
      <span className="tl-child-bar">
        {timed && at !== null && length !== null && at >= start && at <= start + duration &&
          <i className={length === 0 ? 'is-event' : ''} style={{
            left: length === 0 ? 'clamp(6px, ' + percent(at, start, duration) + '%, 100% - 6px)' : percent(at, start, duration) + '%',
            width: (percent(at + length, start, duration) - percent(at, start, duration)) + '%', backgroundColor: color,
          }}/>}
        <time>{stamp} · {displayLength}</time>
      </span>
    </button>;
  });
});
