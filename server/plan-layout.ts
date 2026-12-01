// Mô hình bố cục "kế hoạch Gantt" dùng chung cho hai đích xuất: file Excel
// (server/xlsx.ts, exceljs) và Google Sheets (server/sheets.ts, Sheets API).
// Toạ độ 1-based (hàng, cột). Màu dạng RRGGBB. Hai đích chỉ việc vẽ, không tính gì.
// Cột tuỳ chọn (ASSIGNED TO, SUPPORT, PROGRESS, START, END, NOTE, DAYS, lưới ngày)
// do người dùng tích chọn theo dự án; No và TASK luôn có.
import { addDays, diffDays, mondayOf, today, weekday, coveredDays } from './dates.ts';

export type Fmt = 'text' | 'date' | 'ddate' | 'daynum' | 'pct' | 'num';
export type CellStyle = {
  bold?: boolean; color?: string; fill?: string; align?: 'left' | 'center' | 'right'; fmt?: Fmt;
  border?: 'box' | 'grid'; wrap?: boolean; size?: number;
  /** Thụt lề (mức) cho task con: Excel dùng alignment.indent; Sheets không có thuộc tính này nên bỏ qua. */
  indent?: number;
};
export type Cell = { r: number; c: number; v: string | number | null; s: CellStyle };
export type Range = { r1: number; c1: number; r2: number; c2: number };
export type Layout = {
  title: string;
  cells: Cell[];
  merges: Range[];
  /** Độ rộng cột tính bằng ký tự (Excel). */
  colWidths: Record<number, number>;
  rowHeights: Record<number, number>;
  /** Các cụm hàng checklist task con (1-based, hai đầu bao gồm), để Sheets thu gọn dưới việc cha.
   *  depth 1 = dưới việc cấp cao nhất, depth 2 = dưới một việc con (nằm trong cụm childTaskRowGroups). */
  subtaskRowGroups: { r1: number; r2: number; depth: number }[];
  /** Các cụm hàng việc con (kèm checklist của chúng) dưới việc cha, depth 1, mặc định mở. */
  childTaskRowGroups: { r1: number; r2: number }[];
  freeze: { rows: number; cols: number };
  /** Lưới ngày + hai luật conditional formatting (cú pháp en-US, tham chiếu ô đầu vùng); null = không xuất lưới. */
  grid: { range: Range; barFormula: string; todayFormula: string; barColor: string; todayColor: string; borderColor: string; startCol: number; endCol: number; dayRow: number } | null;
  /** Sheet dữ liệu đủ cột, có liên kết task con với task cha. */
  data: { header: string[]; rows: (string | number | null)[][]; dateCols: number[]; widths: number[] };
  lastRow: number;
  lastCol: number;
};

export type LayoutGroup = { id: string; name: string };
export type LayoutTask = {
  id: string; groupId: string | null; name: string; assignee: string; support: string; progress: number;
  startDate: string | null; endDate: string | null; days: number | null; note: string;
  /** Việc cha cùng nhóm (một cấp); khác nhóm/không có thì coi như việc cấp cao nhất. */
  parentTaskId?: string | null;
  subtasks?: { id: string; name: string; assignee: string; progress: number }[];
};
export type LayoutProject = { name: string; code: string; customer: string; startDate: string | null; satWeight: number; sunWeight: number };
export type Effort = (t: LayoutTask, p: LayoutProject) => number;

/** Cột tuỳ chọn người dùng tích được. */
export type ColKey = 'assignee' | 'support' | 'progress' | 'start' | 'end' | 'note' | 'days' | 'grid';
export const ALL_COLUMNS: ColKey[] = ['assignee', 'support', 'progress', 'start', 'end', 'note', 'days', 'grid'];
export const COLUMN_LABELS: Record<ColKey, string> = {
  assignee: 'Phụ trách', support: 'Hỗ trợ', progress: 'Tiến độ', start: 'Bắt đầu', end: 'Kết thúc', note: 'Ghi chú', days: 'Ngày công', grid: 'Lưới Gantt theo ngày',
};
export const isColKey = (k: string): k is ColKey => (ALL_COLUMNS as string[]).includes(k);
/** Chuẩn hoá lựa chọn: lọc key lạ; có lưới thì bắt buộc Bắt đầu + Kết thúc. */
export function normalizeColumns(cols: readonly string[] | null | undefined): ColKey[] {
  const set = new Set((cols ?? ALL_COLUMNS).filter(isColKey));
  if (set.has('grid')) { set.add('start'); set.add('end'); }
  return ALL_COLUMNS.filter((k) => set.has(k));
}

export const COLORS = { header: '595959', group: 'D9D9D9', days: 'FFFF00', bar: '4F81BD', week: 'E7E7E7', grid: 'D9D9D9', today: 'FCE4D6', title: '595959', white: 'FFFFFF', black: '000000' };
export const FONT = 'Times New Roman';
export const HEAD_ROW = 6;

export const colName = (n: number) => { let s = ''; for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s; return s; };
/** Số ngày kiểu Excel / Google Sheets (1899-12-30 = 0) của 'YYYY-MM-DD'. */
export const serial = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000) + 25569;

type TableKey = 'no' | 'task' | Exclude<ColKey, 'grid'>;
const TABLE: { key: TableKey; head: string; width: number }[] = [
  { key: 'no', head: 'No', width: 5 }, { key: 'task', head: 'TASK', width: 52 }, { key: 'assignee', head: 'ASSIGNED TO', width: 14 },
  { key: 'support', head: 'SUPPORT', width: 16 }, { key: 'progress', head: 'PROGRESS', width: 11 }, { key: 'start', head: 'START', width: 13 },
  { key: 'end', head: 'END', width: 13 }, { key: 'note', head: 'NOTE', width: 14 }, { key: 'days', head: 'DAYS', width: 7 },
];

export function buildPlanLayout(p: LayoutProject, owner: string, groups: LayoutGroup[], tasks: LayoutTask[], effort: Effort, columns: readonly string[] | null = null): Layout {
  const t0 = today();
  const sel = new Set(normalizeColumns(columns));
  const withGrid = sel.has('grid');
  const table = TABLE.filter((c) => c.key === 'no' || c.key === 'task' || sel.has(c.key as ColKey));
  const col = new Map<TableKey, number>(table.map((c, i) => [c.key, i + 2])); // bắt đầu từ cột B
  const lastTableCol = 1 + table.length;
  const firstDayCol = lastTableCol + 1;
  const cells: Cell[] = [];
  const merges: Range[] = [];
  const put = (r: number, c: number, v: string | number | null, s: CellStyle = {}) => { cells.push({ r, c, v, s }); };

  // ---- khoảng ngày: thứ Hai của tuần có việc sớm nhất → sau mốc muộn nhất 1 tuần, 8–52 tuần
  const starts = tasks.map((t) => t.startDate ?? t.endDate).filter((x): x is string => !!x);
  const ends = tasks.map((t) => t.endDate ?? t.startDate).filter((x): x is string => !!x);
  const anchor = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : p.startDate ?? t0;
  const gridStart = mondayOf(anchor);
  const lastMark = [...ends, t0, p.startDate ?? t0].reduce((a, b) => (a > b ? a : b));
  const weeks = Math.min(52, Math.max(8, Math.ceil((diffDays(gridStart, lastMark) + 1) / 7) + 1));
  const dayCount = withGrid ? weeks * 7 : 0;
  const lastDayCol = withGrid ? firstDayCol + dayCount - 1 : lastTableCol;

  const colWidths: Record<number, number> = { 1: 2 };
  for (const c of table) colWidths[col.get(c.key)!] = c.width;
  for (let c = firstDayCol; c <= lastDayCol; c++) colWidths[c] = 3.4;

  // ---- đầu trang: tiêu đề bên trái; khối Today / Project Start / Display Week ở 3 cột cuối của bảng
  // (bảng quá hẹp thì ghi thành dòng chữ ở cột TASK).
  put(1, 3, p.name || 'Kế hoạch triển khai', { bold: true, color: COLORS.title, size: 12 });
  put(2, 3, `Khách hàng: ${p.customer || '—'}`);
  put(3, 3, `PM: ${owner}`);
  // Khối Today / Project Start ở F..H như mẫu khi đủ cột; bảng hẹp hơn thì dồn sang trái.
  const infoLabel = Math.min(6, lastTableCol - 2);
  if (infoLabel >= 5) {
    if (p.code) put(4, 3, `Mã: ${p.code}`);
    put(2, infoLabel, 'Today', { align: 'right' });
    put(2, infoLabel + 1, serial(t0), { fmt: 'date', align: 'center', border: 'box' });
    merges.push({ r1: 2, c1: infoLabel + 1, r2: 2, c2: infoLabel + 2 });
    put(3, infoLabel, 'Project Start:', { align: 'right' });
    put(3, infoLabel + 1, serial(p.startDate ?? anchor), { fmt: 'date', align: 'center', fill: COLORS.days, border: 'box' });
    merges.push({ r1: 3, c1: infoLabel + 1, r2: 3, c2: infoLabel + 2 });
    put(4, infoLabel, 'Display Week:', { align: 'right' });
    put(4, infoLabel + 1, 1, { align: 'center', border: 'box' });
  } else {
    put(4, 3, `${p.code ? `Mã: ${p.code} · ` : ''}Today: ${t0.split('-').reverse().join('/')} · Project Start: ${(p.startDate ?? anchor).split('-').reverse().join('/')}`);
  }

  // ---- lưới tuần / ngày (hàng 4–6)
  for (let i = 0; i < dayCount; i++) {
    const d = addDays(gridStart, i);
    const c = firstDayCol + i;
    if (i % 7 === 0) {
      merges.push({ r1: 4, c1: c, r2: 4, c2: c + 6 });
      put(4, c, `${Number(d.slice(8))} thg ${Number(d.slice(5, 7))}, ${d.slice(0, 4)}`, { fill: COLORS.week, border: 'box' });
    }
    put(5, c, serial(d), { fmt: 'daynum', align: 'center', border: 'grid' });
    put(6, c, weekday(d) === 0 ? 'C' : 'T', { bold: true, color: COLORS.white, fill: COLORS.header, align: 'center', border: 'grid' });
  }

  // ---- tiêu đề bảng
  for (const c of table) put(HEAD_ROW, col.get(c.key)!, c.head, { bold: true, color: COLORS.white, fill: COLORS.header, align: 'center', border: 'box' });

  // ---- thân bảng
  const known = new Set(groups.map((g) => g.id));
  const order: { group: LayoutGroup | null; tasks: LayoutTask[] }[] = groups.map((g) => ({ group: g, tasks: tasks.filter((t) => t.groupId === g.id) }));
  const loose = tasks.filter((t) => !t.groupId || !known.has(t.groupId));
  if (loose.length) order.push({ group: null, tasks: loose });

  let r = HEAD_ROW + 2;
  const firstBodyRow = r;
  const gridRow = (row: number) => { for (let c = firstDayCol; c <= lastDayCol; c++) put(row, c, null, { border: 'grid' }); };
  const rowHeights: Record<number, number> = withGrid ? { 4: 18, 6: 28 } : { 6: 22 };
  // num: số hiển thị (số nguyên cho việc cấp cao nhất, "2.1" cho việc con, "2.1.1" cho checklist);
  // level: mức thụt lề; isTask: hàng việc thật (có ngày công), checklist thì không.
  const taskRow = (row: number, t?: LayoutTask, num?: string | number, level = 0, isTask = true) => {
    const eff = t && isTask ? effort(t, p) : 0;
    if (t) {
      const lines = t.name.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / (48 - 3 * level))), 0);
      rowHeights[row] = Math.max(22, lines * 15 + 6);
    }
    for (const c of table) {
      const k = c.key, at = col.get(k)!;
      switch (k) {
        case 'no': put(row, at, num ?? null, { align: 'center', border: 'box' }); break;
        case 'task': put(row, at, t?.name ?? null, { border: 'box', wrap: true, indent: level || undefined }); break;
        case 'assignee': put(row, at, t?.assignee || null, { align: 'center', border: 'box' }); break;
        case 'support': put(row, at, t?.support || null, { align: 'center', border: 'box' }); break;
        case 'progress': put(row, at, t ? t.progress / 100 : null, { fmt: 'pct', align: 'center', border: 'box' }); break;
        case 'start': put(row, at, t?.startDate ? serial(t.startDate) : null, { fmt: 'ddate', align: 'center', border: 'box' }); break;
        case 'end': put(row, at, t?.endDate ? serial(t.endDate) : null, { fmt: 'ddate', align: 'center', border: 'box' }); break;
        case 'note': put(row, at, t?.note || null, { border: 'box', wrap: true }); break;
        case 'days': put(row, at, t && eff ? eff : null, { fmt: 'num', align: 'center', fill: COLORS.days, border: 'box' }); break;
      }
    }
    gridRow(row);
  };
  const subtaskRowGroups: Layout['subtaskRowGroups'] = [];
  const childTaskRowGroups: Layout['childTaskRowGroups'] = [];
  const dataRows: (string | number | null)[][] = [];
  let no = 0;
  for (const g of order) {
    merges.push({ r1: r, c1: 2, r2: r, c2: 3 });
    const groupName = g.group ? g.group.name : 'Chưa phân nhóm';
    put(r, 2, `${groupName} (${g.tasks.length})`, { bold: true, fill: COLORS.group, border: 'box' });
    const starts = g.tasks.map((t) => t.startDate ?? t.endDate).filter((d): d is string => !!d);
    const ends = g.tasks.map((t) => t.endDate ?? t.startDate).filter((d): d is string => !!d);
    const start = starts.length ? starts.reduce((a, b) => a < b ? a : b) : null;
    const end = ends.length ? ends.reduce((a, b) => a > b ? a : b) : null;
    const total = coveredDays(g.tasks, p.satWeight, p.sunWeight);
    const avg = g.tasks.length ? Math.round(g.tasks.reduce((sum, t) => sum + t.progress, 0) / g.tasks.length) / 100 : null;
    // Mỗi ô chỉ ghi một lần để Excel và Sheets cùng nhận đủ giá trị tổng hợp.
    for (const c of table.slice(2)) {
      const value = c.key === 'progress' ? avg : c.key === 'start' ? start && serial(start) : c.key === 'end' ? end && serial(end) : c.key === 'days' ? total || null : null;
      put(r, col.get(c.key)!, value, { bold: true, fill: COLORS.group, border: 'box', align: 'center',
        fmt: c.key === 'progress' ? 'pct' : c.key === 'start' || c.key === 'end' ? 'ddate' : c.key === 'days' ? 'num' : undefined });
    }
    gridRow(r);
    r++;
    // Một việc + checklist của nó. level 0 = việc cấp cao nhất, 1 = việc con.
    // Checklist của việc cha (có việc con) đánh 2.a, 2.b… để không trùng số việc con 2.1, 2.2…
    const letter = (n: number): string => (n >= 26 ? letter(Math.floor(n / 26) - 1) : '') + String.fromCharCode(97 + (n % 26));
    const pushTask = (t: LayoutTask, num: string | number, level: number, parent: LayoutTask | null, hasChildren = false) => {
      taskRow(r++, t, num, level);
      dataRows.push([num, g.group?.name ?? '', t.name, t.assignee, t.support, t.progress, t.startDate ? serial(t.startDate) : null, t.endDate ? serial(t.endDate) : null, t.days ?? (effort(t, p) || null), t.note, parent?.name ?? null]);
      const checkStart = r;
      for (const [j, item] of (t.subtasks ?? []).entries()) {
        const itemNo = `${num}.${hasChildren ? letter(j) : j + 1}`;
        taskRow(r++, { ...item, groupId: t.groupId, support: '', startDate: null, endDate: null, days: null, note: '' }, itemNo, level + 1, false);
        dataRows.push([itemNo, g.group?.name ?? '', item.name, item.assignee, null, item.progress, null, null, null, null, t.name]);
      }
      if (r > checkStart) subtaskRowGroups.push({ r1: checkStart, r2: r - 1, depth: level + 1 });
    };
    // Việc con (việc cha cùng nhóm) xếp ngay sau việc cha, đánh số <số cha>.<k> — giống web (buildRows).
    const ids = new Set(g.tasks.map((t) => t.id));
    const isChild = (t: LayoutTask) => !!t.parentTaskId && ids.has(t.parentTaskId);
    for (const t of g.tasks) {
      if (isChild(t)) continue;
      const num = ++no;
      const checkStart = r + 1;
      pushTask(t, num, 0, null, g.tasks.some((c) => c.parentTaskId === t.id));
      const ownChecklist = r > checkStart ? subtaskRowGroups[subtaskRowGroups.length - 1] : null;
      const childStart = r;
      let k = 0;
      for (const c of g.tasks) if (c.parentTaskId === t.id) pushTask(c, `${num}.${++k}`, 1, t);
      if (r > childStart) {
        // Checklist riêng của việc cha nằm sát khối việc con: hai cụm cùng mức kề nhau dễ bị Sheets
        // gộp làm một, nên cho khối ngoài bao luôn checklist đó và đẩy checklist xuống depth 2.
        if (ownChecklist) ownChecklist.depth = 2;
        childTaskRowGroups.push({ r1: ownChecklist ? checkStart : childStart, r2: r - 1 });
      }
    }
  }
  for (let k = 0; k < 3; k++) taskRow(r++);
  const lastRow = r - 1;

  let grid: Layout['grid'] = null;
  if (withGrid) {
    const K = colName(firstDayCol), S = colName(col.get('start')!), E = colName(col.get('end')!);
    grid = {
      range: { r1: firstBodyRow, c1: firstDayCol, r2: lastRow, c2: lastDayCol },
      barFormula: `AND($${colName(col.get('task')!)}${firstBodyRow}<>"",$${S}${firstBodyRow}<>"",$${E}${firstBodyRow}<>"",${K}$5>=$${S}${firstBodyRow},${K}$5<=$${E}${firstBodyRow},WEEKDAY(${K}$5)<>1)`,
      todayFormula: `${K}$5=TODAY()`,
      barColor: COLORS.bar, todayColor: COLORS.today, borderColor: COLORS.grid,
      startCol: col.get('start')!, endCol: col.get('end')!, dayRow: 5,
    };
  }
  return {
    title: p.name,
    cells,
    merges,
    colWidths,
    rowHeights,
    subtaskRowGroups,
    childTaskRowGroups,
    freeze: { rows: HEAD_ROW, cols: withGrid ? lastTableCol : 0 },
    grid,
    data: {
      header: ['STT', 'Nhóm', 'Việc', 'Phụ trách', 'Hỗ trợ', 'Tiến độ (%)', 'Bắt đầu', 'Kết thúc', 'Ngày công', 'Ghi chú', 'Task cha'],
      rows: dataRows, dateCols: [7, 8], widths: [7, 22, 50, 14, 16, 11, 12, 12, 10, 30, 50],
    },
    lastRow, lastCol: lastDayCol,
  };
}
