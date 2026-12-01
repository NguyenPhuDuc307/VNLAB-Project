import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { cookieOf, memoryDb, startServer } from './test-helpers.ts';

/** Getfly giả theo hành vi API v3 đã kiểm chứng trên acs.getflycrm.com: task_info, task_creator bắt buộc, ngày Y-m-d H:i,
 *  sửa / xoá theo task_code, danh sách bỏ qua bộ lọc, không có trường tiến độ / trạng thái. */
async function fakeGetfly() {
  const calls: { method: string; path: string; body: any; at: number }[] = [];
  let limitedMethod: string | null = null;
  const tasks = new Map<number, any>();
  tasks.set(8689, { task_id: '8689', task_code: 'CVI/2026-11/008676', task_name: 'Xây dựng Module Giao Hàng', project_id: '1', project_name: '12. R&D_ Nghiên cứu', task_status: '11' });
  for (let i = 1; i <= 150; i++) tasks.set(9000 + i, { task_id: String(9000 + i), task_code: `CVI/X/${i}`, task_name: `Việc khác ${i}`, project_id: '2', project_name: 'Khác', task_status: '11' });
  let next = 9800;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url!, 'http://x');
    calls.push({ method: req.method!, path: url.pathname, body, at: Date.now() });
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (limitedMethod === req.method) { limitedMethod = null; res.setHeader('retry-after', '1'); return json({ message: 'Too many requests performed' }, 429); }
    if (req.headers['x-api-key'] !== 'khoa-getfly') return json({ message: 'Unauthorized' }, 401);
    if (url.pathname === '/api/v3/users') return json([{ id: '25', name: 'Nguyễn Phú Đức', email: 'ducnp@acs.vn', dept_name: 'R&D' }, { id: '4', name: 'Nguyễn Công Quyết', email: 'q@acs.vn', dept_name: 'R&D' }]);
    // Chi tiết: chỉ nhận task_code (như Getfly thật), trả { task_info, task_childs, accounts }.
    if (url.pathname === '/api/v3/tasks/detail' && req.method === 'GET') {
      const code = url.searchParams.get('task_code');
      if (!code) return json({ message: 'Mã công việc không hợp lệ' }, 400);
      const t = [...tasks.values()].find((x) => x.task_code === code);
      if (!t) return json({ message: 'Công việc không tồn tại' }, 400);
      const childs = [...tasks.values()].filter((x) => String(x.task_parent ?? '') === String(t.task_id)).map((x) => ({ task_id: x.task_id, task_name: x.task_name, task_parent: String(x.task_parent), task_status: x.task_status, name_status: 'Đang tiến hành', task_progress: '0', receiver_name: '' }));
      return json({ task_info: { ...t, name_status: t.task_status === '6' ? 'Đã hoàn thành' : 'Đang tiến hành', creator_name: t.task_creator === '4' ? 'Nguyễn Công Quyết' : '' }, task_childs: childs, accounts: [] });
    }
    if (url.pathname === '/api/v3/tasks' && req.method === 'GET') {
      const all = [...tasks.values()].filter((x) => !x.hiddenFromList).sort((a, b) => Number(b.task_id) - Number(a.task_id));
      const limit = Number(url.searchParams.get('limit') ?? 10), page = Number(url.searchParams.get('page') ?? 1);
      return json({ data: all.slice((page - 1) * limit, page * limit), total_record: all.length, total_page: Math.ceil(all.length / limit), current_page: page });
    }
    if (url.pathname === '/api/v3/tasks') {
      const info = body?.task_info;
      if (req.method === 'POST') {
        if (!info || typeof info !== 'object') return json({ message: 'task_info phải là một plain object.' }, 400);
        const bad = Object.keys(info).filter((k) => !['task_name', 'task_start_date', 'task_end_date', 'task_description', 'project_id', 'task_parent', 'task_type', 'task_weight', 'task_creator', 'task_receiver'].includes(k));
        if (bad.length) return json({ message: `task_info thuộc tính ${bad.join(',')} không hợp lệ` }, 400);
        if (!info.task_creator) return json({ message: 'Người tạo việc không được để trống' }, 400);
        if (info.task_start_date && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(info.task_start_date)) return json({ message: 'Thời gian bắt đầu công việc không đúng định dạng (Y-m-d H:i)' }, 400);
        if (info.task_parent && !tasks.has(Number(info.task_parent))) return json({ message: 'Công việc cha không tồn tại' }, 400);
        const id = ++next;
        tasks.set(id, { task_id: String(id), task_code: `CVI/2026-11/${id}`, task_status: '11', task_description: null, ...info, people_involved: body.people_involved });
        return json({ message: 'Thêm mới công việc thành công', task_id: id });
      }
      const t = [...tasks.values()].find((x) => x.task_code === body?.task_code);
      if (req.method === 'PUT') {
        if (!t) return json({ message: 'Công việc không tồn tại' }, 400);
        if ('task_progress' in info || 'task_status' in info) return json({ message: 'task_info thuộc tính không hợp lệ' }, 400);
        Object.assign(t, info);
        if (body.people_involved) t.people_involved = body.people_involved;
        return json({ message: 'Cập nhật công việc thành công', task_id: t.task_id });
      }
      if (req.method === 'DELETE') {
        if (!t) return json({ message: 'Công việc không tồn tại' }, 400);
        tasks.delete(Number(t.task_id));
        return json({ message: 'Xóa công việc thành công' });
      }
    }
    return json({ message: 'no route' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, calls, tasks, limitNext: (method: string) => { limitedMethod = method; }, close: () => server.close() };
}

test('Getfly: cha riêng theo nhóm, bỏ qua mục chưa gắn, giữ liên kết, không đẩy task con, kế thừa dự án và thử lại khi giới hạn request', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly();
  const mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: `${gf.base}/`, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'gf@vnlab.local', name: 'GF' }) });
    const session = cookieOf(login, 'prj_session');
    const run = async (path: string) => {
      const start = await R('POST', path);
      assert.equal(start.status, 202, JSON.stringify(start.body));
      for (let i = 0; i < 200; i++) {
        const j = (await R('GET', path.replace(/\/(sync|unsync)$/, '/job'))).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('job không xong');
    };
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    assert.deepEqual((await R('GET', '/getfly/status')).body.configured, true);
    gf.limitNext('GET');
    assert.equal((await R('GET', '/getfly/users')).body.length, 2);
    const userCalls = gf.calls.filter((c) => c.path.endsWith('/users'));
    assert.equal(userCalls.length, 2);
    assert.ok(userCalls[1].at - userCalls[0].at >= 1900);
    const p = (await R('POST', '/projects', { name: 'Đồng bộ thử' })).body;
    await R('POST', `/projects/${p.id}/getfly/sync`);
    for (let i = 0; i < 50 && (await R('GET', `/projects/${p.id}/getfly/job`)).body.status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.match((await R('GET', `/projects/${p.id}/getfly/job`)).body.error, /người tạo/);
    assert.equal((await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25', users: { 'Đức': '25', 'Quyết': '4' } })).status, 200);
    const empty = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([empty.created, empty.errors], [0, []]);
    const badGroup = await R('POST', `/projects/${p.id}/groups`, { name: 'Không được lưu', getflyParent: '1' });
    assert.equal(badGroup.status, 404);
    assert.equal((await R('GET', `/projects/${p.id}`)).body.groups.length, 0);
    const grp = (await R('POST', `/projects/${p.id}/groups`, { name: 'Giao hàng – Luồng chính', getflyParent: 'https://acs.getflycrm.com/#/tasks/?task_id=8689' })).body;
    const grp2 = (await R('POST', `/projects/${p.id}/groups`, { name: 'Kho' })).body;
    // Nhóm "Kho" gắn với việc có sẵn trên Getfly (id 9001) -> không tạo việc cho nhóm này.
    assert.equal((await R('PATCH', `/projects/${p.id}/getfly`, { groups: { [grp2.id]: '9001' } })).body.getflyGroups[grp2.id].code, 'CVI/X/1');
    const warehouse = (await R('POST', `/projects/${p.id}/tasks`, { groupId: grp2.id, name: 'Nhập kho', note: 'Ghi chú kho', startDate: '2026-11-10', endDate: '2026-11-12' })).body;
    const unlinked = (await R('POST', `/projects/${p.id}/groups`, { name: 'Chưa gắn cha' })).body;
    await R('POST', `/projects/${p.id}/tasks`, { groupId: unlinked.id, name: 'Chưa được đẩy', subtasks: [{ name: 'Con chưa được đẩy' }] });
    const t1 = (await R('POST', `/projects/${p.id}/tasks`, { groupId: grp.id, name: 'Màn hình giao hàng', assignee: 'Đức', support: 'Quyết, Người lạ', startDate: '2026-11-10', endDate: '2026-11-12', note: 'Ghi chú nội bộ không gửi', subtasks: [{ name: 'Danh sách chuyến', assignee: 'Quyết', progress: 0 }, { name: 'Kiểm tra <script> & dữ liệu', progress: 50 }] })).body;
    const t2 = (await R('POST', `/projects/${p.id}/tasks`, { name: 'Việc không có ngày', assignee: 'Người lạ' })).body;
    const s1 = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([s1.created, s1.updated, s1.errors], [2, 0, []]);
    const made = [...gf.tasks.values()];
    const parent = made.find((t) => t.task_name === 'Màn hình giao hàng');
    assert.ok(!made.some((t) => t.task_name === 'Giao hàng – Luồng chính'));
    assert.ok(s1.warnings.some((w: string) => w.includes('Chưa gắn cha')));
    assert.ok(s1.warnings.some((w: string) => w.includes('chưa phân nhóm')));
    assert.ok(!made.some((t) => ['Chưa được đẩy', 'Con chưa được đẩy', 'Việc không có ngày'].includes(t.task_name)));
    assert.equal(made.find((t) => t.task_name === 'Nhập kho').project_id, '2');
    assert.ok(!made.some((t) => t.task_name === 'Kho')); // nhóm gắn sẵn không tạo việc
    assert.equal(made.find((t) => t.task_name === 'Nhập kho').task_parent, '9001');
    assert.equal(made.find((t) => t.task_name === 'Nhập kho').task_description, null); // không gửi ghi chú nội bộ
    assert.deepEqual([parent.task_parent, parent.project_id, parent.task_receiver, parent.task_creator, parent.task_start_date], ['8689', '1', '25', '25', '2026-11-10 08:00']);
    assert.ok(!made.some((t) => t.task_name === 'Danh sách chuyến')); // không tạo task con
    assert.match(parent.task_description, /<li>Danh sách chuyến<\/li>/);
    assert.match(parent.task_description, /<li>Kiểm tra &lt;script&gt; &amp; dữ liệu<\/li>/);
    assert.ok(!parent.task_description.includes('Ghi chú nội bộ'));
    assert.ok(!parent.task_description.includes('Phụ trách:'));
    assert.ok(!parent.task_description.includes('Task con'));
    assert.ok(!parent.task_description.includes('%'));

    assert.deepEqual(parent.people_involved, ['25', '4']); // phụ trách + hỗ trợ đã ghép -> người liên quan

    // Bấm lại không đổi gì -> không gửi lệnh ghi nào.
    const writes = () => gf.calls.filter((c) => c.method !== 'GET').length;
    const before = writes();
    const s2 = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([s2.created, s2.updated, s2.unchanged], [0, 0, 2]);
    assert.equal(writes(), before);
    // Đổi người phụ trách / tiến độ task con không làm đổi danh sách đầu mục.
    await R('PATCH', `/projects/${p.id}/tasks/${t1.id}`, { subtasks: t1.subtasks.map((s: any) => ({ ...s, assignee: 'Người khác', progress: 70 })) });
    const headingsOnly = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([headingsOnly.created, headingsOnly.updated, headingsOnly.unchanged], [0, 0, 2]);
    assert.equal(writes(), before);

    // Bản task con từ lần đồng bộ cũ không được sửa hay xoá khi ngừng đồng bộ task con.
    const legacySubId = t1.subtasks[0].id;
    gf.tasks.set(9900, { task_id: '9900', task_code: 'CVI/LEGACY/SUB', task_name: 'Task con cũ', task_parent: parent.task_id });
    await mem.db.query(`insert into getfly_links (project_id, local_id, parent_local, getfly_code, getfly_id, hash) values ($1, $2, $3, $4, 9900, 'legacy')`, [p.id, legacySubId, t1.id, 'CVI/LEGACY/SUB']);
    // Bỏ gắn cha không làm xoá bản Getfly đã có.
    await R('PATCH', `/projects/${p.id}/groups/${grp.id}`, { getflyParent: '' });
    const frozen = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([frozen.created, frozen.updated, frozen.unlinked, frozen.errors], [0, 0, 0, []]);
    assert.equal(writes(), before);
    assert.ok(gf.tasks.has(Number(parent.task_id)));
    assert.equal((await R('PATCH', `/projects/${p.id}/groups/${grp.id}`, { name: 'Tên sai', getflyParent: '1' })).status, 404);
    assert.equal((await R('GET', `/projects/${p.id}`)).body.groups.find((g: any) => g.id === grp.id).name, grp.name);
    await R('PATCH', `/projects/${p.id}/groups/${grp.id}`, { getflyParent: '8689' });
    // Cấu hình cũ thiếu projectId được tra bổ sung theo cha của nhóm.
    await mem.db.query(`update projects set getfly_groups = jsonb_set(getfly_groups, ARRAY[$1], (getfly_groups -> $1) - 'projectId' - 'projectName') where id = $2`, [grp.id, p.id]);
    gf.tasks.get(Number(parent.task_id)).task_description = '<p>Nội dung nhập tay trên Getfly</p>' + parent.task_description;
    gf.limitNext('PUT');
    // Sửa việc chính, task con xong làm tiến độ cha lên 100%; chỉ gửi việc chính.
    await R('PATCH', `/projects/${p.id}/tasks/${t1.id}`, { name: 'Màn hình giao hàng (bản 2)', subtasks: [{ ...t1.subtasks[0], progress: 100 }] });
    await R('DELETE', `/projects/${p.id}/tasks/${t2.id}`);
    await R('DELETE', `/projects/${p.id}/tasks/${warehouse.id}`);
    const s3 = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([s3.updated, s3.deleted, s3.unlinked, s3.errors], [1, 1, 0, []]); // cập nhật việc chính và danh sách task con trong mô tả
    // Việc lá "Nhập kho" do app tạo, đã xoá bên Project -> xoá trên Getfly.
    assert.ok(![...gf.tasks.values()].some((t) => t.task_name === 'Nhập kho'));
    assert.equal((await mem.db.query(`select count(*)::int as n from getfly_links where project_id = $1 and local_id = $2`, [p.id, warehouse.id]) as any).rows[0].n, 0);
    assert.equal(gf.tasks.get(Number(parent.task_id)).task_name, 'Màn hình giao hàng (bản 2)');
    const updatedDescription = gf.tasks.get(Number(parent.task_id)).task_description;
    assert.match(updatedDescription, /Nội dung nhập tay trên Getfly/);
    assert.match(updatedDescription, /<li>Danh sách chuyến<\/li>/);
    assert.equal((updatedDescription.match(/subtasks:start/g) ?? []).length, 1);
    assert.ok(!updatedDescription.includes('Kiểm tra'));

    assert.ok(!s3.warnings.some((w: string) => /hoàn thành|đánh dấu tay/.test(w)));
    assert.notEqual(gf.tasks.get(Number(parent.task_id)).task_status, '6');
    assert.ok(![...gf.tasks.values()].some((t) => t.task_name === 'Việc không có ngày'));
    assert.ok((await R('GET', `/projects/${p.id}`)).body.getflySyncedAt);
    assert.equal(gf.tasks.get(9900).task_name, 'Task con cũ');
    assert.ok(!gf.calls.some((c) => c.method === 'PUT' && c.body?.task_code === 'CVI/LEGACY/SUB'));
    await R('PATCH', `/projects/${p.id}/tasks/${t1.id}`, { subtasks: [], progress: 100 });
    const noSubtasks = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([noSubtasks.created, noSubtasks.updated, noSubtasks.unlinked, noSubtasks.errors], [0, 1, 0, []]);
    assert.ok(gf.tasks.has(9900));
    assert.equal(gf.tasks.get(Number(parent.task_id)).task_description, '<p>Nội dung nhập tay trên Getfly</p>');
    // Tích "Gửi ghi chú lên Getfly": ghi chú vào khối app quản lý, giữ phần nhập tay; bỏ tích thì gỡ ra.
    const shared = (await R('PATCH', `/projects/${p.id}/tasks/${t1.id}`, { note: 'Kế hoạch tuần\nChốt <b>giá</b> & tiến độ', getflyNote: true })).body;
    assert.equal(shared.getflyNote, true);
    const withNote = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([withNote.updated, withNote.errors], [1, []]);
    const noted = gf.tasks.get(Number(parent.task_id)).task_description;
    assert.match(noted, /^<p>Nội dung nhập tay trên Getfly<\/p>/);
    assert.match(noted, /<p>Kế hoạch tuần<br>Chốt &lt;b&gt;giá&lt;\/b&gt; &amp; tiến độ<\/p>/);
    await R('PATCH', `/projects/${p.id}/tasks/${t1.id}`, { getflyNote: false });
    const hidden = await run(`/projects/${p.id}/getfly/sync`);
    assert.deepEqual([hidden.updated, hidden.errors], [1, []]);
    assert.equal(gf.tasks.get(Number(parent.task_id)).task_description, '<p>Nội dung nhập tay trên Getfly</p>');
    // Gỡ khỏi Getfly: xoá task con cũ (lá, app tạo) trước; việc chính hết việc con trên Getfly -> thành lá, xoá theo.
    const un = await run(`/projects/${p.id}/getfly/unsync`);
    assert.deepEqual([un.deleted, un.unlinked, un.errors], [2, 0, []]);
    assert.ok(gf.tasks.has(8689) && gf.tasks.has(9001) && !gf.tasks.has(9900));
    assert.ok(![...gf.tasks.values()].some((x) => x.task_name === 'Màn hình giao hàng (bản 2)'));
    const deletes = gf.calls.filter((c) => c.method === 'DELETE').map((c) => c.body.task_code);
    assert.ok(deletes.indexOf('CVI/LEGACY/SUB') < deletes.indexOf(parent.task_code)); // con trước cha
    assert.equal((await mem.db.query(`select count(*)::int as n from getfly_links where project_id = $1`, [p.id]) as any).rows[0].n, 0);
    // Không bao giờ xoá việc cha 8689 / việc có sẵn 9001.
    assert.ok(!gf.calls.some((c) => c.method === 'DELETE' && ['CVI/2026-11/008676', 'CVI/X/1'].includes(c.body?.task_code)));
  } finally {
    await srv.stop();
    await mem.close();
    gf.close();
  }
});

test('Getfly theo phạm vi: menu nhóm / việc không ghi ngoài lựa chọn và luôn giữ việc cha', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'scope@x.vn', name: 'Scope' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const run = async (p: string, kind: 'sync' | 'unsync', scope: unknown) => {
      const start = await R('POST', `/projects/${p}/getfly/${kind}`, scope);
      assert.equal(start.status, 202, JSON.stringify(start.body));
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${p}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const p = (await R('POST', '/projects', { name: 'Phạm vi' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25' });
    const a = (await R('POST', `/projects/${p.id}/groups`, { name: 'Nhóm A', getflyParent: '8689' })).body;
    const b = (await R('POST', `/projects/${p.id}/groups`, { name: 'Nhóm B', getflyParent: '9001' })).body;
    const a1 = (await R('POST', `/projects/${p.id}/tasks`, { groupId: a.id, name: 'A1', startDate: '2026-11-10', endDate: '2026-11-12' })).body;
    const a2 = (await R('POST', `/projects/${p.id}/tasks`, { groupId: a.id, name: 'A2', startDate: '2026-11-10', endDate: '2026-11-12' })).body;
    const b1 = (await R('POST', `/projects/${p.id}/tasks`, { groupId: b.id, name: 'B1', startDate: '2026-11-10', endDate: '2026-11-12' })).body;
    assert.equal((await R('POST', `/projects/${p.id}/getfly/unsync`, { groupId: a.id, taskId: a1.id })).status, 400);
    assert.equal((await R('POST', `/projects/${p.id}/getfly/unsync`, { task: a1.id })).status, 400);
    assert.equal((await R('POST', `/projects/${p.id}/getfly/sync`, { taskId: crypto.randomUUID() })).status, 404);
    assert.equal((await run(p.id, 'sync', { taskId: a1.id })).created, 1);
    assert.ok(![...gf.tasks.values()].some((t) => t.task_name === 'A2' || t.task_name === 'B1'));
    assert.equal((await run(p.id, 'sync', { groupId: b.id })).created, 1);
    assert.equal((await run(p.id, 'sync', { groupId: a.id })).created, 1);
    const remoteA1 = [...gf.tasks.values()].find((t) => t.task_name === 'A1');
    const remoteA2 = [...gf.tasks.values()].find((t) => t.task_name === 'A2');
    const remoteB1 = [...gf.tasks.values()].find((t) => t.task_name === 'B1');
    const deleted = await run(p.id, 'unsync', { taskId: a1.id });
    assert.deepEqual([deleted.deleted, deleted.unlinked, deleted.errors], [1, 0, []]);
    assert.ok(!gf.tasks.has(Number(remoteA1.task_id)));
    assert.ok(gf.tasks.has(Number(remoteA2.task_id)) && gf.tasks.has(Number(remoteB1.task_id)));
    assert.equal((await R('GET', `/projects/${p.id}`)).body.tasks.length, 3);
    assert.equal((await run(p.id, 'sync', { taskId: a1.id })).created, 1);
    const recreated = [...gf.tasks.values()].find((t) => t.task_name === 'A1');
    // Mã chưa tra được từ job cũ phải tự phục hồi trước khi sửa, không tạo bản trùng.
    await mem.db.query(`update getfly_links set getfly_code='' where project_id=$1 and local_id=$2`, [p.id, a1.id]);
    await R('PATCH', `/projects/${p.id}/tasks/${a1.id}`, { name: 'A1 sửa' });
    const repaired = await run(p.id, 'sync', { taskId: a1.id });
    assert.deepEqual([repaired.created, repaired.updated, repaired.errors], [0, 1, []]);
    assert.equal(gf.tasks.get(Number(recreated.task_id)).task_name, 'A1 sửa');
    // Một việc app từng tạo nay được gắn làm cha: gỡ nhóm phải giữ nguyên nó trên Getfly (chỉ gỡ liên kết).
    await R('PATCH', `/projects/${p.id}/getfly`, { groups: { [a.id]: String(recreated.task_id) } });
    const groupDelete = await run(p.id, 'unsync', { groupId: a.id });
    assert.deepEqual([groupDelete.deleted, groupDelete.unlinked, groupDelete.errors], [1, 1, []]);
    assert.match(groupDelete.warnings[0], /việc cha/);
    assert.ok(gf.tasks.has(Number(recreated.task_id)) && gf.tasks.has(Number(remoteB1.task_id)));
    assert.ok(!gf.tasks.has(Number(remoteA2.task_id)));
    assert.ok(gf.tasks.has(8689) && gf.tasks.has(9001));
    assert.equal((await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === b1.id).name, 'B1');
    assert.equal((await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === a2.id).name, 'A2');
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Getfly theo phase: việc cha riêng cho "phase:nhóm" ưu tiên, không có thì dùng việc cha chung của nhóm', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'phase@x.vn', name: 'Phase' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const sync = async (pid: string) => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/sync`, {})).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const p = (await R('POST', '/projects', { name: 'AMMS' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25' });
    const g = (await R('POST', `/projects/${p.id}/groups`, { name: 'Giao hàng' })).body;
    const t10 = (await R('POST', `/projects/${p.id}/phases`, { name: 'Tháng 10' })).body;
    const t11 = (await R('POST', `/projects/${p.id}/phases`, { name: 'Tháng 11' })).body;
    await R('POST', `/projects/${p.id}/tasks`, { groupId: g.id, phaseId: t10.id, name: 'Việc T10', startDate: '2026-11-10', endDate: '2026-11-12' });
    const v11 = (await R('POST', `/projects/${p.id}/tasks`, { groupId: g.id, phaseId: t11.id, name: 'Việc T11', startDate: '2026-11-10', endDate: '2026-11-12' })).body;
    // Cha chung của nhóm = 9001; riêng tháng 11 = 8689.
    const cfg = await R('PATCH', `/projects/${p.id}/getfly`, { groups: { [g.id]: '9001', [`${t11.id}:${g.id}`]: '8689' } });
    assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
    assert.equal((await R('PATCH', `/projects/${p.id}/getfly`, { groups: { [`${crypto.randomUUID()}:${g.id}`]: '8689' } })).status, 400); // phase lạ
    const r1 = await sync(p.id);
    assert.deepEqual([r1.created, r1.errors], [2, []]);
    const made = [...gf.tasks.values()];
    assert.equal(made.find((t) => t.task_name === 'Việc T10').task_parent, '9001');
    assert.equal(made.find((t) => t.task_name === 'Việc T11').task_parent, '8689');
    // Bỏ cha riêng tháng 11 -> việc T11 chuyển về cha chung (PUT task_parent), không tạo mới.
    await R('PATCH', `/projects/${p.id}/getfly`, { groups: { [`${t11.id}:${g.id}`]: '' } });
    const r2 = await sync(p.id);
    assert.deepEqual([r2.created, r2.updated, r2.deleted], [0, 1, 0]);
    assert.equal([...gf.tasks.values()].find((t) => t.task_name === 'Việc T11').task_parent, '9001');
    assert.ok((await R('GET', `/projects/${p.id}`)).body.tasks.some((t: any) => t.id === v11.id));
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Getfly nhận việc có sẵn: ghép theo tên + ngày, bỏ số thứ tự đầu, trùng thì bỏ qua, không có thì tạo', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'adopt@x.vn', name: 'Adopt' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const sync = async (pid: string) => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/sync`, {})).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    // Việc cha của 2 nhóm + các việc người dùng tự tạo trên Getfly (API không cho biết cha).
    const hand = (id: number, name: string, start: string, end = start, receiver = '25') => gf.tasks.set(id, {
      task_id: String(id), task_code: `CVI/2026-11/00${id}`, task_name: name, project_id: '1', project_name: 'R&D', task_status: '1',
      task_receiver: receiver, task_start_date: `${start} 08:00:00`, task_end_date: `${end} 17:30:00`, task_description: '<p>Nhập tay</p>',
    });
    hand(8843, 'HPG - Giao hàng', '2026-11-01', '2026-11-30');
    hand(8844, 'HPG - Kho', '2026-11-01', '2026-11-30');
    hand(9915, '02. Lập trình', '2026-11-02', '2026-11-17');
    hand(9934, '03. Review', '2026-11-18', '2026-11-28');
    hand(9935, '04. Đào tạo lại cho team', '2026-11-30');
    hand(9936, '01. Tiếp nhận yêu cầu và lập kế hoạch', '2026-11-02');
    hand(9937, '02. Lập trình', '2026-11-02', '2026-11-14');
    hand(9938, '03. Review', '2026-11-09', '2026-11-14');
    hand(9942, 'Review lần 1', '2026-11-18');
    hand(9943, 'Review lần 2', '2026-11-20');
    hand(9944, 'Review lần 3', '2026-11-24');
    hand(9945, '04. Đào tạo lại cho team', '2026-11-30', '2026-11-30', '4'); // khác người nhận -> không tính
    const p = (await R('POST', '/projects', { name: 'AMMS' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25', users: { 'Đức': '25' } });
    const giao = (await R('POST', `/projects/${p.id}/groups`, { name: 'HPG - Giao hàng', getflyParent: '8843' })).body;
    const kho = (await R('POST', `/projects/${p.id}/groups`, { name: 'HPG - Kho', getflyParent: '8844' })).body;
    const add = async (groupId: string, name: string, startDate: string, endDate = startDate, extra = {}) =>
      (await R('POST', `/projects/${p.id}/tasks`, { groupId, name, assignee: 'Đức', startDate, endDate, ...extra })).body;
    await add(giao.id, '01. Tiếp nhận yêu cầu và lập kế hoạch', '2026-11-02');
    const gCode = await add(giao.id, '02. Lập trình', '2026-11-02', '2026-11-17', { subtasks: [{ name: 'API giao hàng' }] });
    await add(giao.id, '03. Review', '2026-11-18', '2026-11-28');
    await add(giao.id, '03. Review lần 2', '2026-11-25');
    await add(giao.id, '03. Review lần 3', '2026-11-27');
    await add(giao.id, '04. Đào tạo lại cho team', '2026-11-30');
    await add(giao.id, '05. Nghiệm thu', '2026-12-01');
    await add(kho.id, '01. Tiếp nhận yêu cầu và lập kế hoạch', '2026-11-02');
    await add(kho.id, '02. Lập trình', '2026-11-02', '2026-11-14');
    await add(kho.id, '03. Review', '2026-11-09', '2026-11-14');

    const r1 = await sync(p.id);
    assert.deepEqual([r1.adopted, r1.created, r1.updated, r1.errors], [7, 1, 0, []]);
    // Mỗi việc nhận về được PUT (không POST) với giá trị của VNLab.
    const posts = gf.calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/tasks');
    assert.deepEqual(posts.map((c) => c.body.task_info.task_name), ['05. Nghiệm thu']);
    const puts = gf.calls.filter((c) => c.method === 'PUT').map((c) => c.body.task_code).sort();
    assert.deepEqual(puts, [9915, 9934, 9935, 9937, 9938, 9943, 9944].map((id) => `CVI/2026-11/00${id}`));
    assert.deepEqual([gf.tasks.get(9915).task_parent, gf.tasks.get(9937).task_parent], ['8843', '8844']); // cùng tên, phân biệt theo ngày
    assert.deepEqual([gf.tasks.get(9934).task_parent, gf.tasks.get(9938).task_parent], ['8843', '8844']);
    const lan2 = gf.tasks.get(9943);
    assert.deepEqual([lan2.task_name, lan2.task_start_date, lan2.task_end_date, lan2.task_parent, lan2.task_receiver], ['03. Review lần 2', '2026-11-25 08:00', '2026-11-25 17:30', '8843', '25']);
    assert.equal(gf.tasks.get(9944).task_name, '03. Review lần 3');
    assert.match(gf.tasks.get(9915).task_description, /^<p>Nhập tay<\/p>.*<li>API giao hàng<\/li>/);
    assert.equal(gf.tasks.get(9945).task_name, '04. Đào tạo lại cho team'); // khác người nhận: không bị đụng
    assert.ok(!gf.calls.some((c) => c.body?.task_code === 'CVI/2026-11/009945' || c.body?.task_code === 'CVI/2026-11/009942'));
    // Hai việc "01. Tiếp nhận…" cùng trỏ một việc Getfly -> bỏ qua cả hai, không tạo, không sửa.
    assert.equal(gf.tasks.get(9936).task_receiver, '25');
    assert.ok(!gf.calls.some((c) => c.body?.task_code === 'CVI/2026-11/009936'));
    assert.equal(r1.warnings.filter((w: string) => /^Bỏ qua 01\. Tiếp nhận.*CVI\/2026-11\/009936.*gắn tay/.test(w)).length, 2);
    assert.ok(r1.warnings.some((w: string) => w === `Nhận việc có sẵn trên Getfly: CVI/2026-11/009943 "Review lần 2" ↔ 03. Review lần 2`));
    assert.equal([...gf.tasks.values()].filter((t) => t.task_name === '01. Tiếp nhận yêu cầu và lập kế hoạch').length, 1);

    // Lần sau: liên kết đã có -> không ghi gì, vẫn bỏ qua mục trùng.
    const writes = gf.calls.filter((c) => c.method !== 'GET').length;
    const r2 = await sync(p.id);
    assert.deepEqual([r2.adopted, r2.created, r2.updated, r2.unchanged, r2.errors], [0, 0, 0, 8, []]);
    assert.equal(gf.calls.filter((c) => c.method !== 'GET').length, writes);
    // Đổi tên việc đã nhận -> sửa đúng việc đó.
    await R('PATCH', `/projects/${p.id}/tasks/${gCode.id}`, { name: '02. Lập trình (bổ sung)' });
    const r3 = await sync(p.id);
    assert.deepEqual([r3.created, r3.updated], [0, 1]);
    assert.equal(gf.tasks.get(9915).task_name, '02. Lập trình (bổ sung)');

    // Xoá bên Project: việc nhận có sẵn chỉ bị gỡ liên kết (không DELETE); việc lá app tạo thì xoá trên Getfly.
    const created = [...gf.tasks.values()].find((t) => t.task_name === '05. Nghiệm thu');
    const all = (await R('GET', `/projects/${p.id}`)).body.tasks;
    const khoReview = all.find((t: any) => t.groupId === kho.id && t.name === '03. Review');
    await R('DELETE', `/projects/${p.id}/tasks/${khoReview.id}`);
    await R('DELETE', `/projects/${p.id}/tasks/${all.find((t: any) => t.name === '05. Nghiệm thu').id}`);
    const r4 = await sync(p.id);
    assert.deepEqual([r4.deleted, r4.unlinked, r4.errors], [1, 1, []]);
    assert.ok(gf.tasks.has(9938) && !gf.tasks.has(Number(created.task_id)));
    assert.ok(r4.warnings.some((w: string) => /CVI\/2026-11\/009938: .*giữ nguyên trên Getfly \(việc có sẵn/.test(w)));
    assert.equal((await mem.db.query(`select count(*)::int as n from getfly_links where local_id = $1`, [khoReview.id]) as any).rows[0].n, 0);
    // Gỡ khỏi Getfly: còn toàn việc nhận có sẵn -> chỉ gỡ liên kết, không xoá việc nào.
    assert.equal((await R('POST', `/projects/${p.id}/getfly/unsync`, {})).status, 202);
    let un: any;
    for (let i = 0; i < 300 && !un; i++) { const j = (await R('GET', `/projects/${p.id}/getfly/job`)).body; if (j.status !== 'running') un = j.result; else await new Promise((r) => setTimeout(r, 50)); }
    assert.deepEqual([un.deleted, un.unlinked, un.errors], [0, 6, []]);
    assert.deepEqual(gf.calls.filter((c) => c.method === 'DELETE').map((c) => c.body.task_code), [created.task_code]);
    assert.ok([9915, 9934, 9935, 9937, 9943, 9944].every((id) => gf.tasks.has(id)));
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Việc cha: kiểm tra cùng nhóm / một cấp, đổi nhóm bỏ cha, Getfly tạo cha trước con, chuyển cha bằng PUT, không xoá việc cha', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'tree@x.vn', name: 'Tree' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    const run = async (pid: string, kind: 'sync' | 'unsync') => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/${kind}`, {})).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const p = (await R('POST', '/projects', { name: 'Cây việc' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25' });
    const g = (await R('POST', `/projects/${p.id}/groups`, { name: 'HPG - Kho', getflyParent: '8689' })).body;
    const h = (await R('POST', `/projects/${p.id}/groups`, { name: 'Khác' })).body;
    const T = (body: Record<string, unknown>) => R('POST', `/projects/${p.id}/tasks`, { startDate: '2026-11-10', endDate: '2026-11-12', ...body });
    const A = (await T({ groupId: g.id, name: '02. Lập trình' })).body;
    const B = await T({ groupId: g.id, name: 'Liên kết kho và dock', parentTaskId: A.id });
    assert.equal(B.status, 201, JSON.stringify(B.body));
    assert.equal(B.body.parentTaskId, A.id);
    // Kiểm tra: khác nhóm, hai cấp, tự làm cha, việc đang có con.
    assert.equal((await T({ groupId: h.id, name: 'Khác nhóm', parentTaskId: A.id })).status, 400);
    assert.equal((await T({ groupId: g.id, name: 'Cấp 3', parentTaskId: B.body.id })).status, 400);
    assert.equal((await R('PATCH', `/projects/${p.id}/tasks/${A.id}`, { parentTaskId: A.id })).status, 400);
    const E = (await T({ groupId: g.id, name: 'Kiểm kê' })).body;
    assert.equal((await R('PATCH', `/projects/${p.id}/tasks/${A.id}`, { parentTaskId: E.id })).status, 400);
    // Đổi nhóm -> bỏ việc cha; quay lại kèm việc cha mới.
    assert.equal((await R('PATCH', `/projects/${p.id}/tasks/${B.body.id}`, { groupId: h.id })).body.parentTaskId, null);
    assert.equal((await R('PATCH', `/projects/${p.id}/tasks/${B.body.id}`, { groupId: g.id, parentTaskId: A.id })).body.parentTaskId, A.id);
    // Việc cha đổi nhóm -> việc con ở lại nhóm cũ, thôi là việc con.
    await R('PATCH', `/projects/${p.id}/tasks/${A.id}`, { groupId: h.id });
    assert.equal((await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === B.body.id).parentTaskId, null);
    await R('PATCH', `/projects/${p.id}/tasks/${A.id}`, { groupId: g.id });
    await R('PATCH', `/projects/${p.id}/tasks/${B.body.id}`, { parentTaskId: A.id });

    // Getfly: việc cha tạo trước, việc con nằm dưới việc cha.
    const s1 = await run(p.id, 'sync');
    assert.deepEqual([s1.created, s1.errors], [3, []]);
    const posts = gf.calls.filter((c) => c.method === 'POST').map((c) => c.body.task_info.task_name);
    assert.ok(posts.indexOf('02. Lập trình') < posts.indexOf('Liên kết kho và dock'));
    const remote = (name: string) => [...gf.tasks.values()].find((t) => t.task_name === name);
    assert.equal(remote('Liên kết kho và dock').task_parent, remote('02. Lập trình').task_id);
    assert.equal(remote('Kiểm kê').task_parent, '8689');
    // Chuyển "Kiểm kê" vào dưới việc cha: chỉ PUT task_parent, không tạo / xoá.
    await R('PATCH', `/projects/${p.id}/tasks/${E.id}`, { parentTaskId: A.id });
    const before = gf.calls.length;
    const s2 = await run(p.id, 'sync');
    assert.deepEqual([s2.created, s2.updated, s2.errors], [0, 1, []]);
    const writes = gf.calls.slice(before).filter((c) => c.method !== 'GET');
    assert.deepEqual(writes.map((c) => [c.method, c.body.task_code, c.body.task_info.task_parent]), [['PUT', remote('Kiểm kê').task_code, remote('02. Lập trình').task_id]]);
    assert.equal(remote('Kiểm kê').task_parent, remote('02. Lập trình').task_id);
    // Việc cha chưa lên Getfly (chưa có ngày) -> bỏ qua việc con kèm lưu ý.
    const F = (await R('POST', `/projects/${p.id}/tasks`, { groupId: g.id, name: 'Việc cha chưa có ngày' })).body;
    await T({ groupId: g.id, name: 'Con chờ cha', parentTaskId: F.id });
    const s3 = await run(p.id, 'sync');
    assert.deepEqual([s3.created, s3.errors], [0, []]);
    assert.ok(s3.warnings.some((w: string) => /Bỏ qua Con chờ cha: việc cha chưa có trên Getfly/.test(w)));
    assert.ok(!remote('Con chờ cha'));
    // Xoá việc cha bên Project: việc con thôi là con (về dưới cha nhóm); việc cha giữ nguyên trên Getfly.
    const parentRemote = remote('02. Lập trình');
    await R('DELETE', `/projects/${p.id}/tasks/${A.id}`);
    const s4 = await run(p.id, 'sync');
    assert.deepEqual([s4.deleted, s4.unlinked, s4.updated, s4.errors], [0, 1, 2, []]);
    assert.ok(gf.tasks.has(Number(parentRemote.task_id)));
    assert.ok(s4.warnings.some((w: string) => /giữ nguyên trên Getfly \(đang là việc cha\)/.test(w)));
    assert.deepEqual([remote('Liên kết kho và dock').task_parent, remote('Kiểm kê').task_parent], ['8689', '8689']);
    // Gỡ khỏi Getfly: việc lá app tạo -> xoá.
    const leaves = [remote('Liên kết kho và dock').task_code, remote('Kiểm kê').task_code].sort();
    const un = await run(p.id, 'unsync');
    assert.deepEqual([un.deleted, un.unlinked, un.errors], [2, 0, []]);
    assert.deepEqual(gf.calls.filter((c) => c.method === 'DELETE').map((c) => c.body.task_code).sort(), leaves);
    assert.ok(!gf.calls.some((c) => c.method === 'DELETE' && c.body.task_code === parentRemote.task_code));
    assert.ok(gf.tasks.has(Number(parentRemote.task_id)) && gf.tasks.has(8689));
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Mã Getfly gắn tay: link / id / mã, chặn trùng & việc cha, bỏ gắn không xoá, đồng bộ PUT và hết báo trùng tên', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'link@x.vn', name: 'Link' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    const sync = async (pid: string) => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/sync`, {})).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const hand = (id: number, name: string, start: string) => gf.tasks.set(id, {
      task_id: String(id), task_code: `CVI/2026-11/00${id}`, task_name: name, project_id: '1', project_name: 'R&D', task_status: '1',
      task_receiver: '25', task_start_date: `${start} 08:00:00`, task_end_date: `${start} 17:30:00`, task_description: '<p>Nhập tay</p>',
    });
    hand(8843, 'HPG - Giao hàng', '2026-11-01');
    hand(8844, 'HPG - Kho', '2026-11-01');
    hand(9936, '01. Tiếp nhận yêu cầu và lập kế hoạch', '2026-11-02');
    hand(9950, 'Việc tay A', '2026-11-05');
    hand(9951, 'Việc tay B', '2026-11-05');
    const p = (await R('POST', '/projects', { name: 'Gắn tay' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25', users: { 'Đức': '25' } });
    const giao = (await R('POST', `/projects/${p.id}/groups`, { name: 'Giao hàng', getflyParent: '8843' })).body;
    const kho = (await R('POST', `/projects/${p.id}/groups`, { name: 'Kho', getflyParent: '8844' })).body;
    const add = async (groupId: string | null, name: string, extra = {}) =>
      (await R('POST', `/projects/${p.id}/tasks`, { groupId, name, assignee: 'Đức', startDate: '2026-11-02', endDate: '2026-11-02', ...extra })).body;
    const a1 = await add(giao.id, '01. Tiếp nhận yêu cầu và lập kế hoạch');
    const b1 = await add(kho.id, '01. Tiếp nhận yêu cầu và lập kế hoạch');
    const c1 = await add(giao.id, 'Việc C');
    const c2 = await add(giao.id, 'Việc con của C', { parentTaskId: c1.id });
    const loose = await add(null, 'Chưa phân nhóm');
    const link = (taskId: string, ref: string) => R('PUT', `/projects/${p.id}/tasks/${taskId}/getfly-link`, { ref });
    const linkRow = async (taskId: string) => (await mem.db.query(`select * from getfly_links where project_id = $1 and local_id = $2`, [p.id, taskId]) as any).rows[0];

    // Gắn theo mã.
    const l1 = await link(a1.id, 'CVI/2026-11/009936');
    assert.equal(l1.status, 200, JSON.stringify(l1.body));
    assert.deepEqual(l1.body.getfly, { code: 'CVI/2026-11/009936', id: 9936, adopted: true });
    const row = await linkRow(a1.id);
    assert.deepEqual([row.parent_local, row.hash, row.adopted, row.completed_at], [`g:${giao.id}`, '', true, null]);
    assert.deepEqual((await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === a1.id).getfly, { code: 'CVI/2026-11/009936', id: 9936, adopted: true });
    assert.equal((await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === b1.id).getfly, null);
    // Đã gắn với việc khác (cùng dự án hoặc dự án khác) -> 409, nói rõ việc nào.
    const dup = await link(b1.id, '9936');
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /đã gắn với việc "01\. Tiếp nhận yêu cầu và lập kế hoạch" \(dự án Gắn tay\)/);
    const p2 = (await R('POST', '/projects', { name: 'Dự án khác' })).body;
    const g2 = (await R('POST', `/projects/${p2.id}/groups`, { name: 'Nhóm' })).body;
    const x = (await R('POST', `/projects/${p2.id}/tasks`, { groupId: g2.id, name: 'X' })).body;
    assert.equal((await R('PUT', `/projects/${p2.id}/tasks/${x.id}/getfly-link`, { ref: 'https://acs.getflycrm.com/#/tasks/?task_id=9936' })).status, 409);
    // Việc cha của nhóm / dự án, việc chưa phân nhóm, việc không có trên Getfly -> từ chối.
    assert.equal((await link(b1.id, '8843')).status, 400);
    assert.equal((await link(b1.id, 'CVI/2026-11/008844')).status, 400);
    assert.equal((await link(loose.id, '9950')).status, 400);
    assert.equal((await link(b1.id, '123456')).status, 404);
    // Gắn theo link, việc con: parent_local theo việc cha như lúc đồng bộ; đổi sang việc khác = thay liên kết.
    assert.equal((await link(c2.id, 'https://acs.getflycrm.com/#/tasks/?task_id=9950')).body.getfly.id, 9950);
    assert.equal((await linkRow(c2.id)).parent_local, `t:${c1.id}`);
    const changed = await link(c2.id, '9951');
    assert.deepEqual([changed.body.getfly.code, changed.body.unlinked?.code], ['CVI/2026-11/009951', 'CVI/2026-11/009950']);
    assert.equal((await mem.db.query(`select count(*)::int as n from getfly_links where getfly_id = 9950`) as any).rows[0].n, 0);
    // Bỏ gắn: chỉ quên liên kết, không gọi DELETE.
    const un = await link(c2.id, '');
    assert.equal(un.status, 200);
    assert.deepEqual([un.body.getfly, un.body.unlinked?.code], [null, 'CVI/2026-11/009951']);
    assert.equal(await linkRow(c2.id), undefined);
    assert.ok(gf.tasks.has(9950) && gf.tasks.has(9951));
    assert.ok(!gf.calls.some((c) => c.method === 'DELETE'));
    // Không có quyền sửa: người khác không thấy dự án -> 404.
    const other = cookieOf(await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'la@x.vn', name: 'Lạ' }) }), 'prj_session');
    const stranger = await fetch(`${srv.base}/api/projects/${p.id}/tasks/${b1.id}/getfly-link`, { method: 'PUT', headers: { cookie: `prj_session=${other}`, 'content-type': 'application/json' }, body: JSON.stringify({ ref: '9950' }) });
    assert.ok([403, 404].includes(stranger.status));

    // Đồng bộ: việc gắn tay được PUT (không POST) theo giá trị Project; việc cùng tên ở nhóm kia được tạo mới, hết báo trùng.
    await R('PATCH', `/projects/${p.id}/tasks/${a1.id}`, { endDate: '2026-11-03' });
    const before = gf.calls.length;
    const r1 = await sync(p.id);
    assert.deepEqual([r1.adopted, r1.errors], [0, []]);
    assert.ok(!r1.warnings.some((w: string) => /gắn tay/.test(w)), JSON.stringify(r1.warnings));
    const writes = gf.calls.slice(before).filter((c) => c.method !== 'GET');
    const puts = writes.filter((c) => c.method === 'PUT');
    assert.deepEqual(puts.map((c) => c.body.task_code), ['CVI/2026-11/009936']);
    assert.deepEqual([puts[0].body.task_info.task_parent, puts[0].body.task_info.task_end_date, puts[0].body.task_info.task_receiver], ['8843', '2026-11-03 17:30', '25']);
    const posted = writes.filter((c) => c.method === 'POST').map((c) => c.body.task_info);
    assert.ok(posted.some((i) => i.task_name === '01. Tiếp nhận yêu cầu và lập kế hoạch' && i.task_parent === '8844'));
    assert.ok(!writes.some((c) => c.method === 'POST' && c.body.task_info.task_parent === '8843' && c.body.task_info.task_name.startsWith('01.')));
    assert.ok(!writes.some((c) => c.method === 'DELETE'));
    assert.equal(gf.tasks.get(9936).task_end_date, '2026-11-03 17:30');
    // Lần sau: không gửi lại gì cho việc gắn tay.
    const n = gf.calls.filter((c) => c.method !== 'GET').length;
    const r2 = await sync(p.id);
    assert.deepEqual([r2.created, r2.updated, r2.errors], [0, 0, []]);
    assert.equal(gf.calls.filter((c) => c.method !== 'GET').length, n);
    // Xoá việc đã gắn tay bên Project -> chỉ gỡ liên kết, không bao giờ DELETE trên Getfly.
    await R('DELETE', `/projects/${p.id}/tasks/${a1.id}`);
    const r3 = await sync(p.id);
    assert.deepEqual([r3.deleted, r3.unlinked, r3.errors], [0, 1, []]);
    assert.ok(gf.tasks.has(9936));
    assert.ok(!gf.calls.some((c) => c.method === 'DELETE' && c.body?.task_code === 'CVI/2026-11/009936'));
    assert.ok(r3.warnings.some((w: string) => /CVI\/2026-11\/009936: .*giữ nguyên trên Getfly \(việc có sẵn/.test(w)));
    // Công cụ MCP có mặt.
    assert.ok((await R('GET', '/mcp/tools')).body.tools.some((t: any) => t.name === 'link_getfly_task'));
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Gỡ nhóm khỏi Getfly: việc cha app tạo hết con thì xoá theo, còn con có sẵn thì giữ; nhận lại việc app tạo vẫn xoá được', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ungroup@x.vn', name: 'Ungroup' }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    const run = async (pid: string, kind: 'sync' | 'unsync', scope: unknown = {}) => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/${kind}`, scope)).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const remote = (name: string) => [...gf.tasks.values()].filter((t) => t.task_name === name);
    const p = (await R('POST', '/projects', { name: 'Gỡ nhóm' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25' });
    // Nhóm giống "AMMS Hoàn thiện Full luồng giao hàng": 01 / 02 (cha của 2 việc) / 03 dưới việc cha của nhóm.
    const g = (await R('POST', `/projects/${p.id}/groups`, { name: 'Luồng giao hàng', getflyParent: '8689' })).body;
    const other = (await R('POST', `/projects/${p.id}/groups`, { name: 'Nhóm khác', getflyParent: '9001' })).body;
    const T = async (body: Record<string, unknown>) => (await R('POST', `/projects/${p.id}/tasks`, { startDate: '2026-12-05', endDate: '2026-12-12', ...body })).body;
    await T({ groupId: g.id, name: '01. Tiếp nhận yêu cầu' });
    const lt = await T({ groupId: g.id, name: '02. Lập trình', endDate: '2026-12-31' });
    await T({ groupId: g.id, name: 'Xử lý giao không thành công', parentTaskId: lt.id });
    await T({ groupId: g.id, name: 'App tài xế Flutter', parentTaskId: lt.id, startDate: '2026-12-14', endDate: '2026-12-30' });
    await T({ groupId: g.id, name: '03. Review', startDate: '2026-12-31', endDate: '2026-12-31' });
    await T({ groupId: other.id, name: 'Việc nhóm khác' });
    const s1 = await run(p.id, 'sync');
    assert.deepEqual([s1.created, s1.errors], [6, []]);

    // Mất liên kết của việc app tạo (gỡ giữ cha, gộp dự án…) rồi đồng bộ nhận lại theo tên: vẫn là "app tạo".
    await mem.db.query(`delete from getfly_links where project_id = $1 and local_id = $2`, [p.id, lt.id]);
    const s2 = await run(p.id, 'sync', { groupId: g.id });
    assert.deepEqual([s2.created, s2.adopted, s2.errors], [0, 1, []]);
    assert.ok(s2.warnings.some((w: string) => /Nhận lại việc app đã tạo/.test(w)));
    assert.equal((await mem.db.query(`select adopted from getfly_links where project_id = $1 and local_id = $2`, [p.id, lt.id]) as any).rows[0].adopted, false);

    // Gỡ nhóm: con xoá trước, "02. Lập trình" hết con trên Getfly -> xoá; việc cha của nhóm (8689) và nhóm khác giữ nguyên.
    const un = await run(p.id, 'unsync', { groupId: g.id });
    assert.deepEqual([un.deleted, un.unlinked, un.errors], [5, 0, []]);
    for (const name of ['01. Tiếp nhận yêu cầu', '02. Lập trình', 'Xử lý giao không thành công', 'App tài xế Flutter', '03. Review']) assert.equal(remote(name).length, 0, name);
    assert.ok(gf.tasks.has(8689) && gf.tasks.has(9001) && remote('Việc nhóm khác').length === 1);
    assert.ok(!gf.calls.some((c) => c.method === 'DELETE' && c.body.task_code === 'CVI/2026-11/008676'));

    // Việc con có sẵn trên Getfly (người dùng tự tạo) được giữ -> việc cha của nó cũng giữ, chỉ gỡ liên kết.
    const s3 = await run(p.id, 'sync', { groupId: g.id });
    assert.deepEqual([s3.created, s3.errors], [5, []]);
    const child = (await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.name === 'Xử lý giao không thành công');
    await mem.db.query(`update getfly_links set adopted = true where project_id = $1 and local_id = $2`, [p.id, child.id]);
    const un2 = await run(p.id, 'unsync', { groupId: g.id });
    assert.deepEqual([un2.deleted, un2.unlinked, un2.errors], [3, 2, []]);
    assert.equal(remote('02. Lập trình').length, 1);
    assert.equal(remote('Xử lý giao không thành công').length, 1);
    assert.ok(un2.warnings.some((w: string) => /đang là việc cha/.test(w)));
  } finally { await srv.stop(); await mem.close(); gf.close(); }
});

test('Đọc việc Getfly + lấy mô tả vào ghi chú: chỉ đọc Getfly, tự điền khi ghi chú trống, không ghi đè, không gửi ngược', { timeout: 90_000 }, async () => {
  const gf = await fakeGetfly(), mem = await memoryDb();
  const srv = await startServer({ PROJECT_DATABASE_URL: mem.url, PROJECT_DEV_LOGIN: '1', GETFLY_BASE_URL: gf.base, GETFLY_API_KEY: 'khoa-getfly' });
  try {
    const login = await fetch(`${srv.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'desc@x.vn', name: 'Desc', roles: ['project:user'] }) });
    const session = cookieOf(login, 'prj_session');
    const R = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.base}/api${path}`, { method, headers: { cookie: `prj_session=${session}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    const token = (await R('POST', '/tokens', { name: 'AI' })).body.token as string;
    let rid = 0;
    const call = async (name: string, args: unknown, expectError = false) => {
      const r = await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }) });
      const res = ((await r.json()) as any).result;
      assert.equal(!!res.isError, expectError, JSON.stringify(res));
      return expectError ? res.content[0].text as string : JSON.parse(res.content[0].text);
    };
    const sync = async (pid: string) => {
      assert.equal((await R('POST', `/projects/${pid}/getfly/sync`, {})).status, 202);
      for (let i = 0; i < 300; i++) {
        const j = (await R('GET', `/projects/${pid}/getfly/job`)).body;
        if (j.status !== 'running') { assert.equal(j.status, 'done', JSON.stringify(j)); return j.result; }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error('Job chưa xong');
    };
    const PM = '<p>Ho&agrave;n thiện luồng giao h&agrave;ng, TMS<br />Phối hợp anh Vĩnh</p><ul><li>B&atilde;i chờ</li><li>C&acirc;n</li></ul>';
    const hand = (id: number, name: string, start: string, description: string) => gf.tasks.set(id, {
      task_id: String(id), task_code: `CVI/2026-12/00${id}`, task_name: name, project_id: '1', project_name: 'R&D', task_status: '11', task_creator: '4',
      task_receiver: '25', task_start_date: `${start} 08:00:00`, task_end_date: `${start} 17:30:00`, task_description: description,
    });
    hand(9229, 'Cha nhóm', '2026-12-01', '<p>Việc cha</p>');
    hand(9230, 'AMMS Hoàn thiện Full luồng giao hàng', '2026-12-05', `${PM}<!-- vnlab-project:subtasks:start --><ol><li>Task con cũ</li></ol><!-- vnlab-project:subtasks:end -->`);
    hand(9231, 'Việc có sẵn khác', '2026-12-08', '<p>Mô tả của PM cho 9231</p>');
    hand(9232, 'Việc chỉ có khối app', '2026-12-07', '<!-- vnlab-project:subtasks:start --><ol><li>X</li></ol><!-- vnlab-project:subtasks:end -->');
    hand(9240, 'Nhận theo tên trống', '2026-12-10', '<p>PM: mô tả nhận theo tên</p>');
    hand(9241, 'Nhận theo tên có ghi chú', '2026-12-11', '<p>PM: không được đè</p>');
    const p = (await R('POST', '/projects', { name: 'Mô tả Getfly' })).body;
    await R('PATCH', `/projects/${p.id}/getfly`, { creatorId: '25', users: { 'Đức': '25' } });
    const grp = (await R('POST', `/projects/${p.id}/groups`, { name: 'Giao hàng', getflyParent: '9229' })).body;
    const add = async (name: string, startDate: string, extra = {}) => (await R('POST', `/projects/${p.id}/tasks`, { groupId: grp.id, name, assignee: 'Đức', startDate, endDate: startDate, ...extra })).body;
    const a = await add('Luồng giao hàng', '2026-12-05');
    const b = await add('Việc B', '2026-12-08', { note: 'Ghi chú của tôi' });
    const c = await add('Việc C', '2026-12-07');
    const writes = () => gf.calls.filter((x) => x.method !== 'GET').length;

    // Đọc (MCP, chỉ đọc): theo id / mã; mô tả đổi sang chữ, bỏ khối app.
    const before = writes();
    const g = await call('get_getfly_task', { projectId: p.id, ref: '9230' });
    assert.equal(g.getfly.code, 'CVI/2026-12/009230');
    assert.equal(g.getfly.name, 'AMMS Hoàn thiện Full luồng giao hàng');
    assert.equal(g.getfly.description, 'Hoàn thiện luồng giao hàng, TMS\nPhối hợp anh Vĩnh\n\n- Bãi chờ\n- Cân');
    assert.equal(g.getfly.vnlabBlock, '1. Task con cũ');
    assert.deepEqual([g.getfly.creator.name, g.getfly.statusName, g.getfly.startDate], ['Nguyễn Công Quyết', 'Đang tiến hành', '2026-12-05 08:00:00']);
    assert.equal(g.getfly.descriptionHtml, undefined);
    assert.equal((await call('get_getfly_task', { projectId: p.id, ref: 'CVI/2026-12/009231' })).getfly.description, 'Mô tả của PM cho 9231');
    assert.match(await call('get_getfly_task', { projectId: p.id, ref: 'CVI/2026-12/999999' }, true), /Không thấy việc Getfly/);
    assert.match(await call('get_getfly_task', { projectId: p.id, taskId: a.id }, true), /chưa gắn/);
    // Id của việc cha nhóm (projects.getfly_groups) tra được mã dù việc không có trong danh sách /tasks.
    gf.tasks.get(9229).hiddenFromList = true;
    const listScans = () => gf.calls.filter((x) => x.method === 'GET' && x.path === '/api/v3/tasks').length;
    const scans0 = listScans();
    assert.equal((await call('get_getfly_task', { projectId: p.id, ref: '9229' })).getfly.description, 'Việc cha');
    assert.equal(listScans(), scans0);
    delete gf.tasks.get(9229).hiddenFromList;

    // Gắn tay: ghi chú trống -> tự điền mô tả; có ghi chú -> không đụng.
    const la = await R('PUT', `/projects/${p.id}/tasks/${a.id}/getfly-link`, { ref: '9230' });
    assert.equal(la.status, 200, JSON.stringify(la.body));
    assert.equal(la.body.noteFilled, true);
    const noteA = (await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === a.id).note;
    assert.equal(noteA, '— Mô tả trên Getfly —\nHoàn thiện luồng giao hàng, TMS\nPhối hợp anh Vĩnh\n\n- Bãi chờ\n- Cân\n— Hết mô tả Getfly —');
    const lb = await R('PUT', `/projects/${p.id}/tasks/${b.id}/getfly-link`, { ref: '9231' });
    assert.equal(lb.body.noteFilled, undefined);
    const lc = await R('PUT', `/projects/${p.id}/tasks/${c.id}/getfly-link`, { ref: '9232' });
    assert.equal(lc.body.noteFilled, undefined); // chỉ có khối app -> không có gì để lấy
    const noteOf = async (id: string) => (await R('GET', `/projects/${p.id}`)).body.tasks.find((t: any) => t.id === id).note as string;
    assert.equal(await noteOf(b.id), 'Ghi chú của tôi');
    assert.equal(await noteOf(c.id), '');
    // Đọc theo taskId + REST cho nút "Lấy mô tả từ Getfly".
    const byTask = await call('get_getfly_task', { projectId: p.id, taskId: b.id });
    assert.deepEqual([byTask.getfly.code, byTask.vnlab.note], ['CVI/2026-12/009231', 'Ghi chú của tôi']);
    assert.equal((await R('GET', `/projects/${p.id}/tasks/${b.id}/getfly-task`)).body.description, 'Mô tả của PM cho 9231');
    assert.equal((await R('GET', `/projects/${p.id}/tasks/${grp.id}/getfly-task`)).status, 404);

    // Lấy mô tả chủ động: append giữ ghi chú, lấy lại không nhân đôi, replace thay cả ghi chú.
    const p1 = await call('pull_getfly_description', { projectId: p.id, taskId: b.id });
    assert.equal(p1.changed, true);
    assert.equal(await noteOf(b.id), 'Ghi chú của tôi\n\n— Mô tả trên Getfly —\nMô tả của PM cho 9231\n— Hết mô tả Getfly —');
    gf.tasks.get(9231).task_description = '<p>PM sửa lại</p>';
    assert.equal((await call('pull_getfly_description', { projectId: p.id, taskId: b.id })).changed, true);
    assert.equal(await noteOf(b.id), 'Ghi chú của tôi\n\n— Mô tả trên Getfly —\nPM sửa lại\n— Hết mô tả Getfly —');
    assert.equal((await call('pull_getfly_description', { projectId: p.id, taskId: b.id })).changed, false);
    assert.equal((await call('pull_getfly_description', { projectId: p.id, taskId: c.id })).changed, false);
    await call('pull_getfly_description', { projectId: p.id, taskId: b.id, mode: 'replace' });
    assert.equal(await noteOf(b.id), '— Mô tả trên Getfly —\nPM sửa lại\n— Hết mô tả Getfly —');
    // Danh sách việc Getfly của dự án (chỉ đọc).
    const list = await call('list_getfly_tasks', { projectId: p.id });
    assert.deepEqual(list.tasks.map((t: any) => [t.kind, t.code, t.description]).sort(), [
      ['group-parent', 'CVI/2026-12/009229', 'Việc cha'],
      ['task', 'CVI/2026-12/009230', 'Hoàn thiện luồng giao hàng, TMS\nPhối hợp anh Vĩnh\n\n- Bãi chờ\n- Cân'],
      ['task', 'CVI/2026-12/009231', 'PM sửa lại'],
      ['task', 'CVI/2026-12/009232', ''],
    ]);
    assert.equal(writes(), before, 'đọc / lấy mô tả không được ghi gì lên Getfly');

    // Đồng bộ: tích "Gửi ghi chú lên Getfly" vẫn không gửi ngược phần lấy từ Getfly; mô tả PM giữ nguyên, không nhân đôi.
    await R('PATCH', `/projects/${p.id}/tasks/${a.id}`, { getflyNote: true, note: `Việc nội bộ\n\n${noteA}` });
    // Nhận theo tên: ghi chú trống thì điền, có ghi chú thì không đè.
    const d = await add('Nhận theo tên trống', '2026-12-10');
    const e = await add('Nhận theo tên có ghi chú', '2026-12-11', { note: 'Của tôi' });
    const s1 = await sync(p.id);
    assert.deepEqual([s1.adopted, s1.created, s1.errors], [2, 0, []]);
    assert.ok(s1.warnings.some((w: string) => /Lấy mô tả Getfly CVI\/2026-12\/009240 vào ghi chú/.test(w)), JSON.stringify(s1.warnings));
    assert.equal(await noteOf(d.id), '— Mô tả trên Getfly —\nPM: mô tả nhận theo tên\n— Hết mô tả Getfly —');
    assert.equal(await noteOf(e.id), 'Của tôi');
    const descA = gf.tasks.get(9230).task_description as string;
    assert.equal(descA.split('Phối hợp anh Vĩnh').length, 2, descA); // mô tả PM đúng một lần
    assert.match(descA, /^<p>Ho&agrave;n thiện/);
    assert.match(descA, /<!-- vnlab-project:subtasks:start --><p>Việc nội bộ<\/p><!-- vnlab-project:subtasks:end -->$/);
    assert.equal(gf.tasks.get(9240).task_description, '<p>PM: mô tả nhận theo tên</p>');
    assert.equal(gf.tasks.get(9241).task_description, '<p>PM: không được đè</p>');
    for (const x of gf.calls.filter((y) => y.method === 'PUT')) assert.ok(!/Mô tả trên Getfly|PM: mô tả nhận theo tên/.test(JSON.stringify(x.body)), JSON.stringify(x.body));
  } finally {
    await srv.stop(); await mem.close(); gf.close();
  }
});
