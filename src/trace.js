// 推荐关系追溯工具页：/__trace
// 同源运行，浏览器自动携带登录 Cookie，不需要复制凭证
// 仅新增此文件 + index.js 中一处入口判断，不影响原有反代逻辑

const PAGE = String.raw`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>DevDAO 推荐关系追溯</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; background: #0b0712; color: #e7e3f0;
         font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .sub { color: #8b8399; margin-bottom: 16px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
  input { flex: 1 1 340px; min-width: 260px; padding: 8px 10px; border-radius: 8px;
          border: 1px solid #2c2440; background: #140d21; color: #e7e3f0; font: inherit; }
  button { padding: 8px 14px; border-radius: 8px; border: 1px solid #4b3a72;
           background: #241a3a; color: #e7e3f0; font: inherit; cursor: pointer; }
  button:hover { background: #302348; }
  button:disabled { opacity: .45; cursor: not-allowed; }
  #status { min-height: 22px; color: #b9aee0; margin: 6px 0 12px; white-space: pre-wrap; }
  #status.err { color: #ff8a8a; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { border-bottom: 1px solid #221a33; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { position: sticky; top: 0; background: #150e22; color: #b9aee0; font-weight: 600; white-space: nowrap; }
  td { color: #cfc8dd; }
  .mono { font-family: inherit; }
  .muted { color: #6f6780; }
  .badge { padding: 1px 6px; border-radius: 999px; background: #221a33; }
  .wrap { overflow: auto; max-height: 60vh; border: 1px solid #221a33; border-radius: 8px; }
  details { margin-top: 14px; }
  pre { max-height: 320px; overflow: auto; background: #120c1d; padding: 10px; border-radius: 8px; }
</style>
</head>
<body>
<h1>推荐关系追溯</h1>
<div class="sub">同源调用原站接口，自动使用当前登录态；数据只在本地浏览器展示，不上传。</div>

<div class="row">
  <input id="addr" placeholder="起始地址 0x...（留空则使用当前登录地址）" spellcheck="false">
  <button id="btnUp">向上追溯</button>
  <button id="btnDown">向下抓取</button>
  <button id="btnJson" disabled>下载 JSON</button>
  <button id="btnCsv" disabled>下载 CSV</button>
</div>
<div id="status">正在检查登录状态…</div>
<div class="wrap" id="tableWrap" style="display:none"><table id="table"></table></div>
<details id="rawWrap" style="display:none"><summary class="muted">原始数据</summary><pre id="raw"></pre></details>

<script>
const $ = id => document.getElementById(id);
const statusEl = $('status');
let lastResult = null;

function setStatus(msg, isErr) {
  statusEl.textContent = msg;
  statusEl.className = isErr ? 'err' : '';
}
function short(a) { return a ? a.slice(0, 6) + '…' + a.slice(-4) : ''; }

async function api(path) {
  const res = await fetch(path, { headers: { accept: 'application/json' }, cache: 'no-store' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

function flatten(obj, prefix = '') {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? prefix + '.' + k : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) continue;
    if (Array.isArray(v)) { out[key] = '[' + v.length + ']'; continue; }
    out[key] = v;
  }
  return out;
}

function render(rows) {
  if (!rows.length) { $('tableWrap').style.display = 'none'; return; }
  const keys = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  const head = '<thead><tr>' + keys.map(k => '<th>' + k + '</th>').join('') + '</tr></thead>';
  const body = '<tbody>' + rows.map(r =>
    '<tr>' + keys.map(k => {
      let v = r[k];
      if (v === null || v === undefined) v = '';
      if (k === 'address' || k === 'superior_address') {
        return '<td title="' + v + '">' + (v ? short(String(v)) : '<span class="muted">—</span>') + '</td>';
      }
      if (k === 'status') return '<td><span class="badge">' + v + '</span></td>';
      return '<td>' + String(v) + '</td>';
    }).join('') + '</tr>').join('') + '</tbody>';
  $('table').innerHTML = head + body;
  $('tableWrap').style.display = '';
}

function enableDownloads(v) { $('btnJson').disabled = !v; $('btnCsv').disabled = !v; }

function download(name, text, type) {
  const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

async function resolveStart() {
  const typed = $('addr').value.trim().toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(typed)) return typed;
  const me = await api('/api/user/me');
  if (me.status !== 200 || !me.json) {
    setStatus('未检测到登录态（/api/user/me ' + me.status + '）。请先回到首页登录，再打开本页。', true);
    return null;
  }
  const j = me.json;
  const addr = j.user_address || j.address || j.wallet_address || j.walletAddress || '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
    setStatus('已登录，但接口未返回钱包地址，请在输入框手动填写起始地址。', true);
    return null;
  }
  $('addr').value = addr.toLowerCase();
  return addr.toLowerCase();
}

$('btnUp').onclick = async () => {
  enableDownloads(false);
  const start = await resolveStart();
  if (!start) return;

  const rows = [];
  const seen = new Set();
  let cur = start;
  let limited = false;

  for (let hop = 0; hop < 50 && cur && !seen.has(cur); hop++) {
    seen.add(cur);
    setStatus('向上追溯中… 第 ' + (hop + 1) + ' 层 ' + short(cur));

    const user = await api('/api/user/' + cur);
    if (user.status === 401) { setStatus('登录态失效（401），请先回首页重新登录。', true); break; }
    if (user.status === 403) { limited = true; break; }
    if (user.status !== 200 || !user.json) {
      setStatus('接口异常：/api/user/' + short(cur) + ' 返回 ' + user.status + '，已停止。', true);
      break;
    }

    const team = await api('/api/team/' + cur);
    const u = user.json;
    const row = {
      depth_up: hop,
      address: cur,
      superior_address: u.superior_address || '',
      level: u.level ?? '',
      view_level: u.view_level ?? '',
      status: u.status || '',
      invite_code: u.invite_code || '',
    };
    if (team.status === 200 && team.json) Object.assign(row, flatten(team.json, 'team'));
    else row['team.error'] = team.status;
    rows.push(row);

    const next = String(u.superior_address || '').toLowerCase();
    cur = /^0x[0-9a-f]{40}$/.test(next) ? next : '';
    await new Promise(r => setTimeout(r, 250));
  }

  lastResult = { mode: 'up', start, at: new Date().toISOString(), rows };
  render(rows);
  enableDownloads(true);
  $('rawWrap').style.display = '';
  $('raw').textContent = JSON.stringify(lastResult, null, 2);

  if (limited) setStatus('向上 ' + rows.length + ' 层后接口返回 403：服务器限制只能查看本人资料，无法继续向上。', true);
  else setStatus('向上追溯完成：' + rows.length + ' 层。' + (cur ? '' : '已到顶层（无上级）。'));
};

$('btnDown').onclick = async () => {
  enableDownloads(false);
  const start = await resolveStart();
  if (!start) return;

  const nodes = new Map();
  const queue = [{ address: start, parent: '', depth: 0 }];
  const seen = new Set([start]);
  let done = 0;

  async function children(address) {
    const all = [];
    for (let page = 1; page <= 200; page++) {
      const r = await api('/api/referral/children/' + address + '?page=' + page + '&page_size=100');
      if (r.status !== 200 || !r.json) throw new Error('HTTP ' + r.status);
      const list = r.json.list || [];
      all.push(...list);
      if (list.length < 100 || all.length >= (r.json.total ?? 0)) break;
    }
    return all;
  }

  while (queue.length) {
    const batch = queue.splice(0, 4);
    await Promise.all(batch.map(async job => {
      let list = [];
      try { list = await children(job.address); }
      catch (e) { setStatus('抓取 ' + short(job.address) + ' 失败：' + e.message, true); return; }
      done++;

      for (const r of list) {
        const addr = String(r.user_address || '').toLowerCase();
        if (!addr || seen.has(addr)) continue;
        seen.add(addr);
        nodes.set(addr, {
          address: addr,
          parent: job.address,
          depth: job.depth + 1,
          level: r.level ?? '',
          view_level: r.view_level ?? '',
          status: r.status || '',
          direct_count: r.direct_count ?? 0,
          team_count: r.team_count ?? 0,
          team_performance: r.team_performance ?? '0',
          created_at: r.created_at || '',
        });
        if ((r.team_count ?? 0) > 0) queue.push({ address: addr, parent: job.address, depth: job.depth + 1 });
      }
      setStatus('向下抓取中… 已查 ' + done + ' 个地址，发现 ' + nodes.size + ' 个下级');
    }));
  }

  const rows = [...nodes.values()].sort((a, b) => a.depth - b.depth || a.address.localeCompare(b.address));
  lastResult = { mode: 'down', start, at: new Date().toISOString(), count: rows.length, rows };
  render(rows.slice(0, 500));
  enableDownloads(true);
  $('rawWrap').style.display = '';
  $('raw').textContent = JSON.stringify(lastResult, null, 2);
  setStatus('抓取完成：' + rows.length + ' 个下级，最大 ' + rows.reduce((m, r) => Math.max(m, r.depth), 0) + ' 层。' +
    (rows.length > 500 ? '表格仅显示前 500 行，完整数据请下载。' : ''));
};

$('btnJson').onclick = () => {
  if (!lastResult) return;
  download('devdao-referral-' + lastResult.mode + '.json', JSON.stringify(lastResult, null, 2), 'application/json;charset=utf-8');
};
$('btnCsv').onclick = () => {
  if (!lastResult) return;
  const rows = lastResult.rows;
  const keys = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  const esc = v => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = '\ufeff' + [keys.join(','), ...rows.map(r => keys.map(k => esc(r[k])).join(','))].join('\n');
  download('devdao-referral-' + lastResult.mode + '.csv', csv, 'text/csv;charset=utf-8');
};

(async () => {
  const me = await api('/api/user/me');
  if (me.status === 200 && me.json) {
    const j = me.json;
    const addr = j.user_address || j.address || j.wallet_address || j.walletAddress || '';
    if (addr) $('addr').value = String(addr).toLowerCase();
    setStatus('已登录。可直接追溯，或在输入框改成其它地址。');
  } else {
    setStatus('当前未登录（' + me.status + '）。请先回到首页登录，本页会自动沿用登录态。', true);
  }
})();
</script>
</body>
</html>`;

export function handleTrace(url) {
  if (url.pathname === '/__trace' || url.pathname === '/__trace/') {
    return new Response(PAGE, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
      },
    });
  }
  return null;
}
