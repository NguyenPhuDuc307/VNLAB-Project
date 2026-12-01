// Mô tả việc trên Getfly -> ghi chú VNLab (dùng chung server + giao diện).
// Mô tả trên Getfly là HTML (thường do quản lý dự án viết) + khối danh sách task con do app quản lý
// (<!-- vnlab-project:subtasks:start --> … end). Khi lấy về chỉ giữ phần người viết, đổi sang chữ thường
// (giữ xuống dòng, danh sách). Phần lấy về nằm giữa hai dòng mốc để: (1) lấy lại thì thay đúng phần đó,
// (2) không bao giờ gửi ngược phần này lên Getfly khi việc được tích "Gửi ghi chú lên Getfly".

export const GETFLY_NOTE_START = '— Mô tả trên Getfly —';
export const GETFLY_NOTE_END = '— Hết mô tả Getfly —';
export const NOTE_MAX = 4000;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', deg: '°', times: '×', copy: '©', reg: '®',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', egrave: 'è', eacute: 'é', ecirc: 'ê', igrave: 'ì', iacute: 'í',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ugrave: 'ù', uacute: 'ú', yacute: 'ý',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Igrave: 'Ì', Iacute: 'Í',
  Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ugrave: 'Ù', Uacute: 'Ú', Yacute: 'Ý',
};
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n === 160 ? 32 : n) : m;
  }
  return ENTITIES[e] ?? m;
});

const MANAGED = /<!-- vnlab-project:subtasks:start -->[\s\S]*?<!-- vnlab-project:subtasks:end -->/g;
/** Bỏ khối do app quản lý (danh sách task con / ghi chú đã gửi) khỏi mô tả Getfly. */
export const stripManagedBlock = (html: string) => html.replace(MANAGED, '');
/** Khối do app quản lý (nếu có) dưới dạng chữ. */
export const managedBlockText = (html: string) => (html.match(MANAGED) ?? []).map(htmlToText).filter(Boolean).join('\n');

/** HTML mô tả -> chữ đọc được: giữ xuống dòng, đánh số <ol>, gạch đầu dòng <ul>, giải mã entity. */
export function htmlToText(html: string): string {
  if (!html) return '';
  let s = html.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '');
  // Danh sách: đánh số theo từng <ol>, gạch đầu dòng cho <ul>.
  const stack: { ordered: boolean; n: number }[] = [];
  s = s.replace(/<(\/?)(ol|ul|li)\b[^>]*>/gi, (_m, close: string, tag: string) => {
    const t = tag.toLowerCase();
    if (t === 'li') {
      if (close) return '\n';
      const top = stack[stack.length - 1];
      const indent = '  '.repeat(Math.max(0, stack.length - 1));
      if (top?.ordered) return `\n${indent}${++top.n}. `;
      return `\n${indent}- `;
    }
    if (close) { stack.pop(); return '\n'; }
    stack.push({ ordered: t === 'ol', n: 0 });
    return '\n';
  });
  s = s.replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|blockquote|pre|table)>/gi, '\n')
    .replace(/<(p|div|h[1-6]|tr|blockquote|pre|table)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '');
  s = decode(s).replace(/ /g, ' ');
  // Thụt đầu dòng chỉ giữ cho mục danh sách lồng nhau (do hàm này sinh ra); khoảng trắng thừa của HTML thì bỏ.
  const lines = s.split('\n').map((l) => { const t = l.replace(/\s+$/, ''); return /^ +(\d+\. |- )/.test(t) ? t : t.trimStart(); });
  // Bỏ dòng trống chen giữa hai mục danh sách liền nhau.
  const item = (l: string | undefined) => !!l && /^ *(\d+\. |- )/.test(l);
  const kept = lines.filter((l, i) => l !== '' || !(item(lines.slice(0, i).reverse().find((x) => x !== '')) && item(lines.slice(i + 1).find((x) => x !== ''))));
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Mô tả Getfly (HTML) -> chữ do người viết (bỏ khối app quản lý). */
export const getflyDescriptionText = (html: string | null | undefined) => htmlToText(stripManagedBlock(html ?? ''));

const SECTION = new RegExp(`${GETFLY_NOTE_START}[\\s\\S]*?(?:${GETFLY_NOTE_END}|$)`, 'g');
/** Ghi chú bỏ phần đã lấy từ Getfly (để không gửi ngược lên Getfly). */
export const stripGetflySection = (note: string) => note.replace(SECTION, '').replace(/\n{3,}/g, '\n\n').trim();

export type PullMode = 'append' | 'replace';
/**
 * Ghép mô tả Getfly vào ghi chú: ghi chú trống -> chỉ phần Getfly; đã có phần Getfly cũ -> thay đúng phần đó;
 * còn lại -> thêm phía dưới. mode "replace" = thay cả ghi chú. Luôn cắt cho vừa NOTE_MAX ký tự.
 */
export function mergeGetflyNote(note: string, text: string, mode: PullMode = 'append'): string {
  const cur = (note ?? '').trim();
  const body = text.trim();
  if (!body) return cur;
  const wrap = (room: number) => {
    const fixed = GETFLY_NOTE_START.length + GETFLY_NOTE_END.length + 2;
    const max = Math.max(0, room - fixed);
    const b = body.length > max ? `${body.slice(0, Math.max(0, max - 1)).trimEnd()}…` : body;
    return `${GETFLY_NOTE_START}\n${b}\n${GETFLY_NOTE_END}`;
  };
  if (mode === 'replace' || !cur) return wrap(NOTE_MAX);
  const m = cur.match(new RegExp(SECTION.source));
  if (m) {
    const before = cur.slice(0, m.index), after = cur.slice(m.index! + m[0].length);
    return `${before}${wrap(NOTE_MAX - before.length - after.length)}${after}`.trim();
  }
  const head = `${cur}\n\n`;
  return `${head}${wrap(NOTE_MAX - head.length)}`;
}
