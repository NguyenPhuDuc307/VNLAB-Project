// Bookmarklet "✓ Hoàn thành Getfly": API v3 của Getfly không đổi được trạng thái việc, nên người dùng bấm nút dấu trang
// này khi đang mở tab Getfly đã đăng nhập; nó tự bấm "Hoàn thành" + chấm 5 sao trên giao diện web Getfly (Vue SPA).
//
// Luồng (không lưu thông tin đăng nhập Getfly, không cần CORS):
//   1. Bookmarklet (trên Getfly) mở cửa sổ <Project>/getfly-hoan-thanh — cùng origin với Project nên dùng phiên đăng nhập sẵn có.
//   2. Cửa sổ đó lấy GET /api/getfly/pending-done rồi postMessage({ type: 'vnlab-getfly-done-list', items }) về opener (chỉ origin Getfly).
//   3. Bookmarklet hỏi xác nhận bằng khung nổi (không dùng alert/confirm), rồi làm lần lượt từng việc:
//        location.hash = '#/tasks/?task_id=<id>' -> chờ .modal-content có tên việc -> nút ở .modal-footer "Đang tiến hành"
//        -> bấm, chọn mục "Hoàn thành" (Getfly gọi v5/projects/change_task_step) -> chờ nút đổi thành "Hoàn thành"
//        -> bấm sao thứ 5 (.fa-star, sao đã tô có class color-orange). Nút vốn là "Hoàn thành" thì bỏ qua (không chấm sao).
//      Vừa chuyển xong việc nào thì mở việc cha của nó (item.parent) và gửi bình luận item.comment ("dd/mm: tên việc").
//      Sau mỗi việc gửi { type: 'vnlab-getfly-done-result', getflyId, ok, already, error } cho cửa sổ Project,
//      cửa sổ đó gọi POST /api/getfly/mark-done để ghi nhận. Cuối cùng gửi { type: 'vnlab-getfly-done-finished' }.
// Cách bấm đã kiểm chứng tay trên acs.getflycrm.com ngày 25/11/2026 (21 việc). Getfly đổi giao diện thì sửa các selector dưới đây.

export const GETFLY_DONE_PATH = '/getfly-hoan-thanh';
export const MSG_LIST = 'vnlab-getfly-done-list';
export const MSG_RESULT = 'vnlab-getfly-done-result';
export const MSG_FINISHED = 'vnlab-getfly-done-finished';
export const MSG_SAVED = 'vnlab-getfly-done-saved';
export const MSG_READY = 'vnlab-getfly-done-ready';
export const MSG_START = 'vnlab-getfly-done-start';
export const MSG_STARTED = 'vnlab-getfly-done-started';

/** Mã nguồn bookmarklet (dễ đọc). __PROJECT__ / __GETFLY__ được thay bằng origin thật trong getflyBookmarklet(). */
export const BOOKMARKLET_SOURCE = String.raw`(function () {
  var P = __PROJECT__, G = __GETFLY__, PATH = __PATH__;
  var BOX = 'vnlab-getfly-done';
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var arr = function (list) { return Array.prototype.slice.call(list); };

  /* Khung nổi góc phải dưới thay cho alert / confirm. */
  function show(html, buttons) {
    var d = document.getElementById(BOX);
    if (!d) {
      d = document.createElement('div');
      d.id = BOX;
      d.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;width:360px;max-width:calc(100vw - 32px);max-height:70vh;overflow:auto;background:#fff;color:#1d1d1f;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.28);padding:14px 16px;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:left';
      document.body.appendChild(d);
    }
    d.innerHTML = '<div style="font-weight:700;margin-bottom:4px">Hoàn thành</div>' + html;
    if (buttons && buttons.length) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:12px';
      buttons.forEach(function (b) {
        var x = document.createElement('button');
        x.type = 'button';
        x.textContent = b[0];
        x.style.cssText = 'border:0;border-radius:999px;padding:7px 16px;font:inherit;font-weight:600;cursor:pointer;' + (b[2] ? 'background:#0a7cff;color:#fff' : 'background:#ececf0;color:#333');
        x.onclick = b[1];
        row.appendChild(x);
      });
      d.appendChild(row);
    }
  }
  function hide() { var d = document.getElementById(BOX); if (d) d.remove(); window.removeEventListener('message', onControl); window.__vnlabGetflyDone = false; }

  if (location.origin !== G) { show('Chỉ chạy trên Getfly (' + esc(G) + ').', [['Đóng', hide]]); return; }
  if (window.__vnlabGetflyDone) return;
  window.__vnlabGetflyDone = true;

  async function poll(fn, ms) {
    var end = Date.now() + (ms || 15000);
    while (Date.now() < end) {
      var v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      await sleep(250);
    }
    return null;
  }

  /* Cửa sổ VNLab hiển thị danh sách việc và nút bắt đầu; khung nổi trên Getfly theo dõi thao tác. */
  var pop = window.open(P + PATH, 'vnlab-getfly', 'popup,width=480,height=640,left=' + Math.max(0, screen.availWidth - 500) + ',top=' + Math.max(0, screen.availHeight - 700));
  try { window.focus(); } catch (e) { /* bỏ qua */ }
  if (!pop) { show('Trình duyệt chặn cửa sổ bật lên — cho phép rồi bấm lại.', [['Đóng', hide]]); return; }
  var items = null, cancelled = false, running = false;
  var send = function (msg) { try { pop.postMessage(msg, P); } catch (e) { /* cửa sổ đã đóng */ } };
  function onControl(e) {
    if (e.origin !== P || e.source !== pop || !e.data || e.data.type !== 'vnlab-getfly-done-start' || !items || !items.length || cancelled) return;
    void run();
  }
  window.addEventListener('message', onControl);
  function stop() {
    cancelled = true;
    window.removeEventListener('message', onMsg);
    clearTimeout(timer);
    if (!running) { send({ type: 'vnlab-getfly-done-finished', cancelled: true }); hide(); }
  }
  function onMsg(e) {
    if (e.origin !== P || e.source !== pop || !e.data || e.data.type !== 'vnlab-getfly-done-list' || items) return;
    clearTimeout(timer);
    window.removeEventListener('message', onMsg);
    if (e.data.error) { show('<span style="color:#c00">Lỗi: ' + esc(e.data.error) + '</span>', [['Đóng', hide]]); return; }
    items = (e.data.items || []).filter(function (it) { return it && it.getflyId; });
    ask();
    send({ type: 'vnlab-getfly-done-ready' });
  }
  window.addEventListener('message', onMsg);
  var timer = setTimeout(function () {
    if (items) return;
    window.removeEventListener('message', onMsg);
    show('Chưa nhận được danh sách (60 giây). Đăng nhập VNLab rồi bấm lại.', [['Đóng', hide]]);
  }, 60000);
  show('Đang lấy danh sách…', [['Huỷ', stop]]);

  function ask() {
    if (!items.length) {
      send({ type: 'vnlab-getfly-done-finished' });
      show('Không có việc nào chờ.', [['Đóng', hide]]);
      return;
    }
    var preview = items.slice(0, 25).map(function (it) {
      return '<li>' + esc(it.name) + ' <span style="color:#888">· ' + esc(it.getflyCode || it.getflyId) + (it.parent && it.comment ? ' · bình luận ở việc cha: ' + esc(it.comment) : '') + '</span></li>';
    }).join('') + (items.length > 25 ? '<li style="color:#888">… và ' + (items.length - 25) + ' việc nữa</li>' : '');
    show('<b>' + items.length + ' việc</b> → Hoàn thành + 5★<ul style="margin:6px 0 0 18px;padding:0">' + preview + '</ul>',
      [['Huỷ', stop], ['Bắt đầu', run, true]]);
  }

  /* Hộp việc đang hiện (kể cả khi .modal cha là position:fixed -> không dùng offsetParent). */
  function visibleModals() {
    return arr(document.querySelectorAll('.modal-content')).filter(function (m) { return m.isConnected && m.getClientRects().length > 0; });
  }
  /* Đối chiếu đúng việc theo id / mã nếu Getfly có in ra trong HTML hộp việc: 'yes' | 'no' | 'unknown'. */
  function verifyTask(m, it) {
    var html = m.innerHTML;
    if (new RegExp('task_id=' + it.getflyId + '(?!\\d)').test(html) || (it.getflyCode && html.indexOf(it.getflyCode) >= 0)) return 'yes';
    /* Phần đầu hộp (tiêu đề) có mã việc khác -> chắc chắn sai việc; link khác trong thân hộp (việc cha…) thì không tính. */
    var head = m.textContent.slice(0, 300);
    return it.getflyCode && /[A-Z]{2,}\/\d{4}-\d{2}\/\d{3,}/.test(head) ? 'no' : 'unknown';
  }
  function statusButton(modal) {
    return arr(modal.querySelectorAll('.modal-footer button')).filter(function (b) {
      var t = b.textContent.trim();
      return t === 'Đang tiến hành' || t === 'Hoàn thành';
    })[0] || null;
  }
  function closeModal() {
    var m = visibleModals().pop();
    if (!m) return;
    /* Getfly dùng div.colse-modal (viết sai chính tả, có i.fa-times) làm nút đóng; Escape không đóng được (30/11/2026). */
    var x = m.querySelector('.colse-modal, .modal-header .close, [data-dismiss="modal"], .modal-header button[aria-label="Close"], button.close');
    if (x) x.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
  }
  /* Đóng mọi hộp việc đang mở và chờ chúng biến mất (tối đa ~4 giây). */
  async function closeAll() {
    for (var k = 0; k < 4 && visibleModals().length; k++) {
      closeModal();
      await poll(function () { return !visibleModals().length; }, 1000);
    }
  }

  /* Mở việc và chỉ nhận hộp việc MỚI xuất hiện sau khi đổi hash (Getfly có nhiều việc trùng tên: hộp cũ / việc khác
     từng bị nhận nhầm và báo "đã hoàn thành" sai — 25/11/2026). Hộp đã hiện từ trước chỉ được nhận nếu nó đổi nội dung
     sau thời điểm đổi hash VÀ khớp đúng id / mã việc. */
  async function openFresh(it) {
    await closeAll();
    var before = visibleModals();
    var target = '#/tasks/?task_id=' + it.getflyId;
    if (location.hash === target) { location.hash = '#/tasks'; await sleep(600); }
    var touched = [];
    var mo = new MutationObserver(function (list) {
      list.forEach(function (rec) {
        var el = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
        var m = el && el.closest ? el.closest('.modal-content') : null;
        if (m && touched.indexOf(m) < 0) touched.push(m);
      });
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    location.hash = target;
    /* Tên bên Project có thể đã đổi mà chưa đồng bộ sang Getfly (07/12/2026): nhận cả tên đang có trên Getfly. */
    var names = [it.name, it.getflyName].map(norm).filter(Boolean);
    try {
      var modal = await poll(function () {
        return visibleModals().filter(function (m) {
          var head = norm(m.textContent.slice(0, 300));
          if (!names.some(function (n) { return head.indexOf(n) >= 0; })) return false;
          var v = verifyTask(m, it);
          if (v === 'no') return false;
          var fresh = before.indexOf(m) < 0;
          return fresh || (v === 'yes' && touched.indexOf(m) >= 0);
        }).pop();
      }, 15000);
      if (!modal) return null;
      /* Chờ Vue nạp xong dữ liệu việc rồi mới đọc trạng thái. */
      await sleep(600);
      return modal;
    } finally { mo.disconnect(); }
  }

  async function markOne(it) {
    var modal = await openFresh(it);
    if (!modal) return { ok: false, error: 'Không mở được đúng việc trên Getfly (không thấy hộp việc mới có tên này)' };
    var current = function () { return modal.isConnected ? modal : null; };
    var btn = await poll(function () { var m = current(); return m && statusButton(m); }, 8000);
    if (!btn) return { ok: false, error: 'Không thấy nút trạng thái "Đang tiến hành" / "Hoàn thành"' };
    /* Chỉ báo "đã hoàn thành sẵn" khi chính hộp việc mới mở hiện "Hoàn thành". */
    if (btn.textContent.trim() === 'Hoàn thành') return { ok: true, already: true };
    btn.click();
    await sleep(400);
    var entry = await poll(function () {
      var m = current();
      if (!m) return null;
      var c = arr(m.querySelectorAll('.modal-footer a, .modal-footer li, .modal-footer .dropdown-item')).filter(function (a) { return a.textContent.trim() === 'Hoàn thành'; });
      /* li bọc a: bấm phần tử sâu nhất. */
      return c.filter(function (a) { return !c.some(function (b) { return b !== a && a.contains(b); }); })[0];
    }, 3000);
    if (!entry) return { ok: false, error: 'Không thấy mục "Hoàn thành" trong danh sách trạng thái' };
    entry.click();
    var done = await poll(function () {
      var m = current();
      var b = m && statusButton(m);
      return b && b.textContent.trim() === 'Hoàn thành';
    }, 10000);
    if (!done) return { ok: false, error: 'Getfly chưa chuyển sang "Hoàn thành" sau 10 giây' };
    var stars = await poll(function () {
      var m = current();
      var s = m ? m.querySelectorAll('.modal-footer .fa-star') : [];
      return s.length >= 5 ? s : null;
    }, 5000);
    if (!stars) return { ok: true, error: 'Đã hoàn thành nhưng không thấy ô chấm sao' };
    stars[4].click();
    var rated = await poll(function () {
      var m = current();
      var s = m ? arr(m.querySelectorAll('.modal-footer .fa-star')) : [];
      return s.length >= 5 && s.slice(0, 5).every(function (x) { return x.classList.contains('color-orange'); });
    }, 5000);
    return rated ? { ok: true } : { ok: true, error: 'Đã hoàn thành nhưng chưa chấm được 5 sao' };
  }

  /* Ghi dòng "dd/mm: tên việc" vào ô bình luận của việc cha rồi bấm Gửi; chỉ báo xong khi thấy dòng đó hiện trong
     danh sách bình luận. Đã có sẵn dòng y hệt thì bỏ qua. Trả null nếu xong, chuỗi lỗi nếu không. (07/12/2026) */
  function hasComment(modal, box, text) {
    var want = norm(text);
    return arr(modal.querySelectorAll('p, div, span, li')).some(function (el) {
      return !box.contains(el) && !el.contains(box) && el.children.length < 3 && norm(el.textContent) === want;
    });
  }
  function fillEditor(box, el, text) {
    var html = '<p>' + esc(text) + '</p>';
    var tm = window.tinymce, eds = tm ? (tm.editors || (tm.get && tm.get()) || []) : [];
    var ed = arr(eds).filter(function (e) { try { return box.contains(e.getContainer()); } catch (x) { return false; } })[0];
    if (ed) {
      ed.focus(); ed.setContent(html);
      ['input', 'change', 'keyup'].forEach(function (ev) { try { ed.fire(ev); } catch (x) { /* bỏ qua */ } });
      try { ed.save(); } catch (x) { /* bỏ qua */ }
      return true;
    }
    var fire = function (t) { ['input', 'change', 'keyup'].forEach(function (ev) { t.dispatchEvent(new Event(ev, { bubbles: true })); }); };
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
      fire(el); return true;
    }
    if (el.tagName === 'IFRAME') {
      var b = el.contentDocument && el.contentDocument.body;
      if (!b) return false;
      b.innerHTML = html; fire(b); return true;
    }
    el.focus(); el.innerHTML = html; fire(el); return true;
  }
  async function commentParent(it) {
    var p = it.parent, text = it.comment;
    var modal = await openFresh({ getflyId: p.getflyId, getflyCode: p.getflyCode, name: p.name, getflyName: p.getflyName });
    if (!modal) return 'không mở được việc cha "' + p.name + '"';
    var visible = function (el) { return el.getClientRects().length > 0; };
    var sends = await poll(function () {
      var s = arr(modal.querySelectorAll('button, [role="button"], a, input[type="submit"]')).filter(function (el) { return visible(el) && (el.value || el.textContent).trim() === 'Gửi'; });
      return s.length ? s : null;
    }, 8000);
    if (!sends || sends.length !== 1) return 'không xác định được nút Gửi của ô bình luận';
    var box = null, editor = null;
    for (var b = sends[0].parentElement; b && b !== modal; b = b.parentElement) {
      var e = arr(b.querySelectorAll('[contenteditable="true"], textarea, iframe.tox-edit-area__iframe, iframe.cke_wysiwyg_frame')).filter(visible);
      if (e.length === 1) { box = b; editor = e[0]; break; }
      if (e.length > 1) break;
    }
    if (!box) return 'không tìm được ô nhập bình luận';
    if (hasComment(modal, box, text)) return null;
    if (!fillEditor(box, editor, text)) return 'không nhập được nội dung bình luận';
    await sleep(500);
    if (sends[0].disabled) return 'nút Gửi chưa bật sau khi nhập nội dung';
    sends[0].click();
    var posted = await poll(function () { return modal.isConnected && hasComment(modal, box, text); }, 10000);
    return posted ? null : 'đã bấm Gửi nhưng chưa thấy bình luận hiện ra — kiểm tra lại việc cha';
  }

  async function run() {
    if (running) return;
    running = true;
    send({ type: 'vnlab-getfly-done-started' });
    var ok = 0, already = 0, failed = [], notes = [];
    for (var i = 0; i < items.length && !cancelled; i++) {
      var it = items[i];
      show((i + 1) + '/' + items.length + ' · <b>' + esc(it.name) + '</b><br><span style="color:#888">xong ' + ok + ' · sẵn ' + already + ' · lỗi ' + failed.length + '</span>', [['Dừng', function () { cancelled = true; }]]);
      var r;
      try { r = await markOne(it); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      /* Chỉ bình luận khi chính lượt này vừa chuyển việc sang Hoàn thành (việc xong sẵn thì không, tránh ghi trùng). */
      if (r.ok && !r.already && it.parent && it.comment && !cancelled) {
        var ce;
        try { ce = await commentParent(it); } catch (e) { ce = String((e && e.message) || e); }
        if (ce) r.error = (r.error ? r.error + '; ' : 'Đã hoàn thành nhưng ') + 'chưa bình luận được ở việc cha: ' + ce;
      }
      if (r.ok && r.already) already++; else if (r.ok) ok++; else failed.push(it.name + ': ' + r.error);
      if (r.ok && r.error) notes.push(it.name + ': ' + r.error);
      send({ type: 'vnlab-getfly-done-result', getflyId: it.getflyId, ok: !!r.ok, already: !!r.already, error: r.error || null });
      await closeAll();
      if (pop.closed) { failed.push('Mất kết nối Project — bấm lại nút'); break; }
    }
    await closeAll();
    location.hash = '#/tasks';
    send({ type: 'vnlab-getfly-done-finished', cancelled: cancelled });
    /* Project ghi nhận xong thì báo lại việc bị từ chối (Getfly chưa hoàn thành…). */
    show('Đang ghi nhận…');
    var saved = pop.closed ? null : await new Promise(function (res) {
      var t = setTimeout(function () { window.removeEventListener('message', h); res(null); }, 15000);
      function h(e) {
        if (e.origin !== P || e.source !== pop || !e.data || e.data.type !== 'vnlab-getfly-done-saved') return;
        clearTimeout(t); window.removeEventListener('message', h); res(e.data);
      }
      window.addEventListener('message', h);
    });
    var names = {};
    items.forEach(function (it) { names[it.getflyId] = it.name; });
    var rejected = saved && saved.rejected ? saved.rejected.map(function (x) { return (names[x.getflyId] || x.getflyId) + ': ' + x.reason; }) : [];
    var lost = !saved && failed.indexOf('Mất kết nối Project — bấm lại nút') < 0 ? '<br><span style="color:#c00">Mất kết nối Project — bấm lại nút</span>' : '';
    var list = failed.concat(rejected, notes).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');
    show((cancelled ? 'Đã dừng' : 'Xong') + ': ' + ok + ' xong · ' + already + ' sẵn · ' + failed.length + ' lỗi' + lost + (list ? '<ul style="margin:6px 0 0 18px;padding:0;color:#a00">' + list + '</ul>' : ''), [['Đóng', hide]]);
    running = false;
    window.removeEventListener('message', onControl);
    window.__vnlabGetflyDone = false;
  }
})();`;

/** Thu gọn nhẹ: bỏ thụt đầu dòng và dòng trống (mã nguồn dùng dấu ; đầy đủ, chú thích chỉ dạng khối). */
const minify = (src: string) => src.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');

/** URL `javascript:` để kéo lên thanh dấu trang. projectOrigin = origin của VNLab Project, getflyOrigin = origin trang web Getfly. */
/** Mã chạy trên Getfly (đã điền origin), phục vụ ở /bm/getfly.js. */
export function getflyBookmarkletScript(projectOrigin: string, getflyOrigin: string) {
  return minify(BOOKMARKLET_SOURCE
    .replace('__PROJECT__', JSON.stringify(projectOrigin))
    .replace('__GETFLY__', JSON.stringify(getflyOrigin))
    .replace('__PATH__', JSON.stringify(GETFLY_DONE_PATH)));
}

/** URL `javascript:` kéo lên thanh dấu trang: chỉ là bộ nạp, mỗi lần bấm tải mã mới nhất từ Project
 *  (/bm/getfly.js) — sửa bookmarklet không bắt người dùng kéo lại (dấu trang cũ chứa nguyên mã cũ, lỗi 25/11/2026).
 *  Getfly không đặt CSP nên chèn <script src> từ Project được. getflyOrigin giữ trong chữ ký cho tương thích. */
export function getflyBookmarklet(projectOrigin: string, _getflyOrigin?: string) {
  return getflyScriptBookmarklet(projectOrigin + '/bm/getfly.js');
}

export function getflyScriptBookmarklet(scriptUrl: string) {
  const loader = `(function(){var s=document.createElement('script');s.src=${JSON.stringify(scriptUrl)}+'?t='+Date.now();s.onerror=function(){var d=document.createElement('div');d.textContent='Không tải được mã từ VNLab Project';d.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#fff;color:#c00;padding:10px 14px;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.2);font:13px system-ui';document.body.appendChild(d);setTimeout(function(){d.remove()},5000)};document.body.appendChild(s)})()`;
  return `javascript:${encodeURIComponent(loader)}`;
}
