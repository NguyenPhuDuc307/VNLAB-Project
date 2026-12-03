import { useLayoutEffect, useRef } from 'react';

const columns = [
  ['no', '#'], ['name', 'Việc'], ['asg', 'Phụ trách'], ['sup', 'Hỗ trợ'],
  ['progress', 'Tiến độ'], ['start', 'Bắt đầu'], ['end', 'Kết thúc'], ['days', 'Ngày'], ['note', 'Ghi chú'],
];

type Boundary = { grid: HTMLElement; widths: number[]; index: number; property: string };

function boundary(handle: HTMLElement): Boundary | null {
  const header = handle.parentElement!;
  const cells = Array.from(header.parentElement!.querySelectorAll<HTMLElement>('[data-column]')).filter(el => el.offsetWidth > 0);
  const index = cells.indexOf(header);
  if (index < 1) return null;
  return { grid: header.closest<HTMLElement>('.gantt')!, widths: cells.map(el => el.getBoundingClientRect().width),
    index, property: '--user-cols-' + cells.length };
}

function resize({ grid, widths, index, property }: Boundary, delta: number) {
  const next = widths.slice();
  const min = (size: number) => Math.min(32, size);
  const left = widths[index - 1], right = widths[index];
  const change = Math.max(min(left) - left, Math.min(right - min(right), delta));
  next[index - 1] += change;
  next[index] -= change;
  grid.style.setProperty(property, next.map(n => 'minmax(0,' + n + 'fr)').join(' '));
}

export function GanttColumnHeaders({ view }: { view: string }) {
  const first = useRef<HTMLDivElement>(null);
  const drag = useRef<{ origin: number; pair: Boundary } | null>(null);
  const key = 'project:gantt-columns:' + view;
  useLayoutEffect(() => {
    const grid = first.current!.closest<HTMLElement>('.gantt')!;
    for (let n = 2; n <= columns.length; n++) {
      const property = '--user-cols-' + n;
      grid.style.removeProperty(property);
      try {
        const saved = localStorage.getItem(key + property);
        if (saved && CSS.supports('grid-template-columns', saved)) grid.style.setProperty(property, saved);
      } catch { /* Storage may be unavailable. */ }
    }
  }, [key]);

  function save({ grid, property }: Boundary) {
    try { localStorage.setItem(key + property, grid.style.getPropertyValue(property)); } catch { /* session only */ }
  }

  return columns.map(([id, title], i) => (
    <div key={id} ref={i === 0 ? first : undefined} data-column={id}
      className={'c-' + id + ' relative flex h-full items-end px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-muted'}>
      <span className="truncate">{title}</span>
      {i > 0 && <button type="button" className="gantt-column-grip"
        aria-label={'Chỉnh độ rộng ở mép trái cột ' + title}
        title="Kéo để chỉnh độ rộng · Nhấp đúp để đặt lại bố cục"
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          const pair = boundary(e.currentTarget);
          if (!pair) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { origin: e.clientX, pair };
        }}
        onPointerMove={e => {
          if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) resize(drag.current.pair, e.clientX - drag.current.origin);
        }}
        onLostPointerCapture={() => { if (drag.current) save(drag.current.pair); drag.current = null; }}
        onKeyDown={e => {
          if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
          const pair = boundary(e.currentTarget);
          if (!pair) return;
          e.preventDefault();
          resize(pair, (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 32 : 8));
          save(pair);
        }}
        onDoubleClick={e => {
          const pair = boundary(e.currentTarget);
          if (!pair) return;
          pair.grid.style.removeProperty(pair.property);
          save(pair);
        }} />}
    </div>
  ));
}
