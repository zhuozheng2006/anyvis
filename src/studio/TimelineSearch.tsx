import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { Search, X } from 'lucide-react';
import { searchTimelineEntries, type TimelineEntry } from './timeline-navigation';
import { timecode } from './timeline-time';

interface Props {
  entries: TimelineEntry[];
  roots: TimelineEntry[];
  fps: number;
  input: RefObject<HTMLInputElement | null>;
  onChoose(entry: TimelineEntry): void;
  onDismiss(): void;
}

export function TimelineSearch({ entries, roots, fps, input, onChoose, onDismiss }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(50);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const matches = useMemo(() => query.trim() ? searchTimelineEntries(entries, query) : roots, [entries, query, roots]);
  const current = Math.min(index, matches.length - 1);
  const update = (value: string) => {
    setQuery(value); setOpen(true); setIndex(0); setLimit(50);
    if (list.current) list.current.scrollTop = 0;
  };
  useEffect(() => {
    if (open) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current, open, query]);
  const choose = (entry: TimelineEntry) => {
    setOpen(false); input.current?.blur(); onChoose(entry);
  };

  return <div className="tl-search" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Search size={15} aria-hidden/>
    <input ref={input} role="combobox" autoComplete="off" aria-label="搜索镜头、对象或字幕"
      aria-expanded={open} aria-controls={open ? id : undefined} aria-autocomplete="list"
      aria-activedescendant={open && current >= 0 ? id + '-' + current : undefined}
      placeholder="搜索镜头、对象或字幕" value={query} onChange={e => update(e.target.value)}
      onFocus={e => { setOpen(true); e.target.select(); }} onClick={() => setOpen(true)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); setOpen(false); input.current?.blur(); onDismiss();
        } else if (event.key === 'Enter' && open) {
          event.preventDefault();
          if (matches[current]) choose(matches[current]);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next = Math.max(0, Math.min(matches.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
          setOpen(true); setIndex(next); setLimit(n => Math.max(n, next + 1));
        }
      }}/>
    {query ? <button type="button" aria-label="清空时间轴搜索" onMouseDown={e => e.preventDefault()}
      onClick={() => { update(''); input.current?.focus(); }}><X size={14}/></button> : <kbd aria-hidden>/</kbd>}
    {open && <div className="tl-search-popup">
      <div className="tl-search-summary"><strong role="status">{query.trim() ? matches.length + ' 个结果' : '片段目录'}</strong><span>↑ ↓ 选择　回车定位　Esc 关闭</span></div>
      <div role="listbox" id={id} aria-label="时间轴搜索结果" ref={list}
        onScroll={e => {
          const el = e.currentTarget;
          if (limit < matches.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 80) setLimit(n => n + 50);
        }}>
        {matches.slice(0, limit).map((entry, i) =>
          <div role="option" aria-selected={i === current} aria-setsize={matches.length} aria-posinset={i + 1}
            key={entry.key} id={id + '-' + i} data-action-id={entry.action.id}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(entry)}>
            <time>{entry.start === null ? '时间未知' : timecode(entry.start, fps)}</time>
            <div><strong>{entry.title}</strong>{entry.detail && <span>　{entry.detail}</span>}
              {entry.context && <small>{entry.context}</small>}</div>
          </div>)}
      </div>
      {!matches.length && <p>{query.trim() ? '没有匹配的片段，试试镜头编号或字幕中的词。' : '还没有片段。'}</p>}
    </div>}
  </div>;
}
