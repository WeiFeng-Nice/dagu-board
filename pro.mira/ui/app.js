(function () {
'use strict';

const spaceApi = globalThis.space;
const $ = (id) => document.getElementById(id);

const state = {
  overview: null,
  busy: new Set(),
  loading: true,
  logView: null,
  toastTimer: null,
  modal: null,
};

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const pad = (n) => String(n).padStart(2, '0');

function humanCron(expr) {
  const raw = String(expr || '').trim();
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return raw;
  const [min, hour, dom, mon, dow] = parts;
  const isNum = (v) => /^\d+$/.test(v);
  const nums = (v) => v.split(',').filter(isNum);
  const allNums = (v) => v.split(',').every(isNum);

  if (mon !== '*' || dom !== '*') return raw;

  if (hour === '*') {
    if (min === '*') return '每分钟';
    if (min === '0') return '每小时整点';
    if (isNum(min)) return `每小时第 ${pad(min)} 分`;
    if (allNums(min) && min.includes(',')) return `每小时第 ${nums(min).map(pad).join('、')} 分`;
    const step = min.match(/^\*\/(\d+)$/);
    if (step) return `每 ${step[1]} 分钟`;
    return raw;
  }
  if (!allNums(hour) || !allNums(min)) return raw;
  const hours = nums(hour);
  const mins = nums(min);
  const times = [];
  for (const h of hours) for (const m of mins) times.push(`${pad(h)}:${pad(m)}`);
  times.sort();
  const timeText = times.join('、');

  if (dow === '*') return `每天 ${timeText}`;
  const dayNames = { 0: '周日', 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
  const days = dow.split(',');
  if (days.every((d) => dayNames[d] !== undefined)) {
    return `每${days.map((d) => dayNames[d]).join('、')} ${timeText}`;
  }
  return raw;
}

function humanSchedule(exprs) {
  const list = (exprs || []).filter(Boolean).map(humanCron).filter(Boolean);
  return list.length ? list.join('；') : '未配置定时调度';
}

function fmtTime(iso, withSeconds = false) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hms = withSeconds
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay) return `今天 ${hms}`;
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (d.getFullYear() === now.getFullYear()) return `${md} ${hms}`;
  return `${d.getFullYear()}-${md} ${hms}`;
}

function fmtHm(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDur(startIso, endIso) {
  if (!startIso || !endIso) return '';
  const a = new Date(startIso).getTime();
  const b = new Date(endIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return '';
  const sec = Math.round((b - a) / 1000);
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h} 小时 ${rm} 分` : `${h} 小时`;
}

function elapsedText(startIso, nowMs) {
  if (!startIso) return '—';
  const a = new Date(startIso).getTime();
  if (!Number.isFinite(a)) return '—';
  const sec = Math.max(0, Math.round((nowMs - a) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分 ${sec % 60} 秒`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h} 小时 ${rm} 分` : `${h} 小时`;
}

const STATUS_TEXT = {
  succeeded: '成功',
  failed: '失败',
  running: '正在执行',
  aborted: '已中止',
  partially_succeeded: '部分成功',
  queued: '排队中',
  waiting: '等待中',
  rejected: '已拒绝',
  not_started: '尚未运行',
  disabled: '已禁用',
  removed: '已移除',
};

function statusText(label) {
  return STATUS_TEXT[label] || label || '未知';
}

function statusClass(label) {
  if (label === 'succeeded') return 'res-ok';
  if (label === 'failed' || label === 'aborted' || label === 'rejected') return 'res-bad';
  if (label === 'running' || label === 'queued' || label === 'waiting') return 'res-run';
  if (label === 'partially_succeeded') return 'res-warn';
  return 'res-idle';
}

const TRIGGER_TEXT = {
  scheduler: '定时调度',
  manual: '手动触发',
  catchup: '错过补跑',
  retry: '重试',
  backfill: '回填',
  webhook: 'Webhook',
  subdag: '子流程',
};

function toast(msg, kind = '') {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 4500);
}

function errText(e) {
  if (!e) return '未知错误';
  return String(e.message || e.code || e);
}

function unwrapService(res) {
  if (!res) return null;
  if (res.structuredContent) return res.structuredContent;
  const txt = res.content && res.content[0] && res.content[0].text;
  if (typeof txt === 'string') {
    try { return JSON.parse(txt); } catch { return { ok: false, error: txt }; }
  }
  return res;
}

function currentBaseUrl() {
  return (state.overview && state.overview.baseUrl) || 'http://127.0.0.1:8080';
}

async function request(name, input = {}) {
  if (!spaceApi) throw new Error('Mira 插件环境未就绪');
  if (name === 'dagu.overview' || name === 'dagu.refresh') {
    return await spaceApi.fn('getOverview', {});
  }
  if (name === 'dagu.logs') {
    return await spaceApi.fn('getLogs', { name: input.name });
  }
  if (name === 'dagu.setSuspended') {
    const r = unwrapService(await spaceApi.service.call('dagu-bridge', 'set_suspended', {
      name: input.name,
      suspend: Boolean(input.suspend),
    }));
    try { await spaceApi.fn('refreshRail', {}); } catch {}
    return r;
  }
  if (name === 'dagu.start') {
    const r = unwrapService(await spaceApi.service.call('dagu-bridge', 'start_dag', {
      name: input.name,
    }));
    try { await spaceApi.fn('refreshRail', {}); } catch {}
    return r;
  }
  if (name === 'dagu.startService') {
    const r = unwrapService(await spaceApi.service.call('dagu-bridge', 'start_service', {}));
    try { await spaceApi.fn('refreshRail', {}); } catch {}
    return r;
  }
  if (name === 'dagu.openDashboard') {
    const url = currentBaseUrl() + '/';
    await spaceApi.ui.openExternal(url);
    return { ok: true, message: '已在浏览器打开 ' + url };
  }
  throw new Error('未知操作: ' + name);
}

function renderHeader() {
  const o = state.overview;
  const conn = $('conn');
  const sub = $('sub');
  const btnStart = $('btn-start');
  if (!o) {
    conn.className = 'pill pill-wait';
    conn.textContent = state.loading ? '检测中…' : '未知';
    sub.textContent = '正在读取本机 Dagu 服务…';
    btnStart.hidden = true;
    return;
  }
  if (o.online) {
    conn.className = 'pill pill-ok';
    conn.textContent = '在线';
    const v = o.version ? `v${o.version} · ` : '';
    const up = typeof o.uptimeSec === 'number'
      ? ` · 已运行 ${fmtDur(new Date(o.checkedAt - o.uptimeSec * 1000).toISOString(), new Date(o.checkedAt).toISOString())}`
      : '';
    sub.textContent = `${v}${o.counts.active}/${o.counts.total} 条已启用，${o.counts.paused} 条已暂停${up} · 更新于 ${fmtTime(new Date(o.checkedAt).toISOString(), true)}`;
    btnStart.hidden = true;
  } else {
    conn.className = 'pill pill-off';
    conn.textContent = '未启动';
    sub.textContent = `本机 ${currentBaseUrl()} 无响应 · 检测于 ${fmtTime(new Date(o.checkedAt).toISOString(), true)}`;
    btnStart.hidden = false;
  }
}

function renderOffline() {
  const o = state.overview;
  const box = $('offline');
  const groups = $('groups');
  const urlEl = $('offline-url');
  if (urlEl) urlEl.textContent = currentBaseUrl();
  if (o && !o.online) {
    box.hidden = false;
    groups.innerHTML = '';
    return;
  }
  box.hidden = true;
}

function dagCard(d) {
  const busy = state.busy.has(d.name);
  const stateLabel = d.suspended ? '已暂停' : '已启用';
  const stateCls = d.suspended ? 'state-paused' : 'state-active';
  let runHtml = '<span class="res res-idle">尚无运行记录</span>';
  if (d.latest) {
    const s = d.latest.statusLabel;
    const t = d.latest.startedAt ? fmtTime(d.latest.startedAt) : '';
    const dur = fmtDur(d.latest.startedAt, d.latest.finishedAt);
    const trig = TRIGGER_TEXT[d.latest.triggerType] || d.latest.triggerType || '';
    runHtml = `<span class="run-result"><span class="res ${statusClass(s)}">${esc(statusText(s))}</span>${
      t ? `<span>${esc(t)}</span>` : ''
    }${dur ? `<span class="next-run">（耗时 ${esc(dur)}）</span>` : ''}${trig ? `<span class="next-run">· ${esc(trig)}</span>` : ''}</span>`;
  }
  const nextHtml = d.suspended
    ? '<span class="next-run">已暂停，不会自动触发</span>'
    : d.nextRun
      ? `<span class="next-run">${esc(fmtTime(d.nextRun))}</span>`
      : '<span class="next-run">—</span>';

  const pauseLabel = d.suspended ? '启用' : '暂停';
  const pauseCls = d.suspended ? 'btn btn-sm' : 'btn btn-sm btn-danger';
  const pauseTitle = d.suspended ? '恢复定时调度（取消暂停）' : '暂停定时调度（不再自动触发）';
  const labelsHtml = Array.isArray(d.labels) && d.labels.length
    ? `<div class="dag-labels">${d.labels.map((lb) => `<span class="live-tag">${esc(lb)}</span>`).join('')}</div>`
    : '';

  return `
    <article class="card" data-dag="${esc(d.name)}">
      <div class="dag-top">
        <div>
          <div class="dag-name">${esc(d.name)}</div>
          ${labelsHtml}
        </div>
        <span class="state ${stateCls}">${stateLabel}</span>
      </div>
      ${d.description ? `<div class="dag-desc">${esc(d.description)}</div>` : ''}
      <dl class="dag-meta">
        <dt>调度周期</dt><dd>${esc(humanSchedule(d.schedule))}</dd>
        <dt>最近结果</dt><dd>${runHtml}</dd>
        <dt>下次运行</dt><dd>${nextHtml}</dd>
      </dl>
      <div class="dag-actions">
        <button class="${pauseCls}" type="button" data-act="toggle" data-name="${esc(d.name)}" ${busy ? 'disabled' : ''} title="${esc(pauseTitle)}">${busy ? '处理中…' : pauseLabel}</button>
        <button class="btn btn-sm" type="button" data-act="start" data-name="${esc(d.name)}" ${busy ? 'disabled' : ''} title="立即手动触发运行一次（不受暂停开关影响）">立即触发</button>
        <button class="btn btn-sm" type="button" data-act="logs" data-name="${esc(d.name)}" title="查看最近一次运行的步骤与日志">查看最近日志</button>
      </div>
    </article>`;
}

function renderGroups() {
  const o = state.overview;
  const wrap = $('groups');
  if (!o || !o.online) {
    wrap.innerHTML = '';
    return;
  }
  if (!o.dags.length) {
    wrap.innerHTML = '<div class="card log-empty">当前 Dagu 中还没有配置任何 DAG 任务。</div>';
    return;
  }
  const byGroup = new Map();
  for (const d of o.dags) {
    const g = (d.group || '').trim() || '未分组';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(d);
  }
  const groupNames = Array.from(byGroup.keys()).sort((a, b) => {
    if (a === '未分组') return 1;
    if (b === '未分组') return -1;
    return a.localeCompare(b, 'zh-CN');
  });
  const parts = [];
  for (const g of groupNames) {
    const list = byGroup.get(g) || [];
    list.sort((a, b) => a.name.localeCompare(b.name));
    const activeN = list.filter((d) => !d.suspended).length;
    parts.push(`
      <section class="group">
        <div class="group-head">
          <span class="wave-badge wave-other">${esc(g)}</span>
          <span class="group-title">共 ${list.length} 条</span>
          <span class="group-count">已启用 ${activeN} · 已暂停 ${list.length - activeN}</span>
        </div>
        <div class="cards">${list.map((d) => dagCard(d)).join('')}</div>
      </section>`);
  }
  wrap.innerHTML = parts.join('');
}

const LIVE_RUN_CAP = 8;

function renderLive() {
  const card = $('live-card');
  if (!card) return;
  const o = state.overview;
  const live = o && o.online ? o.live : null;
  if (!live) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const nowMs = Date.now();
  const running = Array.isArray(live.running) ? live.running : [];
  const recent = Array.isArray(live.recent) ? live.recent : [];
  $('live-count').textContent = `正在运行 ${running.length} · 最近 ${recent.length} 条 · 刷新于 ${fmtHm(new Date(live.fetchedAt || nowMs).toISOString())}`;

  const parts = [];
  if (live.error) parts.push(`<div class="live-warn">部分数据读取失败：${esc(live.error)}</div>`);

  if (running.length) {
    const rows = running.slice(0, LIVE_RUN_CAP).map((r) => {
      const manual = r.manual || r.triggerType === 'manual'
        ? '<span class="live-tag live-tag-manual">手动</span>'
        : '<span class="live-tag">定时</span>';
      return `<div class="live-row live-row-run">
        <span class="live-dot" aria-hidden="true"></span>
        <span class="live-name">${esc(r.dag)}</span>${manual}
        <span class="live-elapsed" title="开始于 ${esc(fmtTime(r.startedAt, true))}">已运行 ${esc(elapsedText(r.startedAt, nowMs))}</span>
      </div>`;
    });
    const more = running.length > LIVE_RUN_CAP ? `<div class="live-more">另有 ${running.length - LIVE_RUN_CAP} 个运行中任务未列出</div>` : '';
    parts.push(`<div class="live-sec">正在运行（${running.length}）</div><div class="live-list">${rows.join('')}${more}</div>`);
  } else {
    parts.push('<div class="live-sec">正在运行（0）</div><div class="live-empty">当前没有正在运行的任务</div>');
  }

  if (recent.length) {
    const rows = recent.map((r) => {
      const trig = r.manual || r.triggerType === 'manual' ? '<span class="live-tag live-tag-manual">手动</span>' : '';
      const dur = fmtDur(r.startedAt, r.finishedAt);
      const fin = r.finishedAt ? fmtTime(r.finishedAt) : fmtTime(r.startedAt);
      return `<div class="live-row">
        <span class="res live-status ${statusClass(r.statusLabel)}">${esc(statusText(r.statusLabel))}</span>
        <span class="live-name">${esc(r.dag)}</span>${trig}
        <span class="live-fin">${esc(fin)}</span>
        <span class="live-dur">${dur ? '耗时 ' + esc(dur) : ''}</span>
      </div>`;
    });
    parts.push(`<div class="live-sec">最近完成 / 失败</div><div class="live-list">${rows.join('')}</div>`);
  } else {
    parts.push('<div class="live-sec">最近完成 / 失败</div><div class="live-empty">暂无近期运行记录</div>');
  }
  $('live-body').innerHTML = parts.join('');
}

function renderLogView() {
  const lv = $('logview');
  if (!state.logView) {
    lv.hidden = true;
    return;
  }
  lv.hidden = false;
  const { name, loading, data, error } = state.logView;
  $('log-title').textContent = `最近日志 · ${name}`;
  const body = $('log-body');
  if (loading) {
    body.innerHTML = '<div class="log-loading">正在读取最近一次运行的日志…</div>';
    return;
  }
  if (error) {
    body.innerHTML = `<div class="log-empty">读取日志失败：${esc(error)}</div>`;
    return;
  }
  if (!data || !data.hasRun) {
    body.innerHTML = '<div class="log-empty">这条任务还没有运行记录（从未执行过）。<br/>可回到列表点「立即触发」手动运行一次。</div>';
    return;
  }
  const r = data.run || {};
  const meta = `
    <dl class="log-meta card">
      <dt>运行编号</dt><dd><code>${esc(r.dagRunId)}</code></dd>
      <dt>运行结果</dt><dd><span class="res ${statusClass(r.statusLabel)}">${esc(statusText(r.statusLabel))}</span>${r.triggerType ? ` · ${esc(TRIGGER_TEXT[r.triggerType] || r.triggerType)}` : ''}</dd>
      <dt>开始时间</dt><dd>${esc(fmtTime(r.startedAt, true))}</dd>
      <dt>结束时间</dt><dd>${esc(r.finishedAt ? fmtTime(r.finishedAt, true) : '—')}${fmtDur(r.startedAt, r.finishedAt) ? `（耗时 ${esc(fmtDur(r.startedAt, r.finishedAt))}）` : ''}</dd>
      ${r.error ? `<dt>错误</dt><dd><span class="res res-bad">${esc(r.error)}</span></dd>` : ''}
    </dl>`;

  const steps = Array.isArray(data.steps) ? data.steps : [];
  const stepHtml = steps.length
    ? steps
        .map((s, i) => {
          const hasOut = !!(s.stdout && s.stdout.trim());
          const hasErr = !!(s.stderr && s.stderr.trim());
          const bodyParts = [];
          if (hasOut) bodyParts.push(`<div class="step-out-label">标准输出</div><pre class="out">${esc(s.stdout)}</pre>`);
          if (hasErr) bodyParts.push(`<div class="step-out-label">错误输出</div><pre class="out err">${esc(s.stderr)}</pre>`);
          if (!hasOut && !hasErr) bodyParts.push('<div class="step-empty">该步骤没有输出内容</div>');
          return `
            <section class="step">
              <div class="step-head">
                <span class="step-idx">第 ${i + 1} 步</span>
                <span class="step-name">${esc(s.name)}</span>
                <span class="res ${statusClass(s.statusLabel)}">${esc(statusText(s.statusLabel))}</span>
                <span class="step-time">${esc(fmtTime(s.startedAt, true))}${s.finishedAt ? ' → ' + esc(fmtTime(s.finishedAt, true)) : ''}${s.retryCount ? ` · 重试 ${s.retryCount} 次` : ''}</span>
              </div>
              ${bodyParts.join('')}
            </section>`;
        })
        .join('')
    : '<div class="log-empty">该次运行没有步骤记录</div>';

  const runLogHtml = data.runLog && data.runLog.trim()
    ? `<details class="runlog" open><summary>运行总日志（调度器记录）</summary><pre class="out">${esc(data.runLog)}</pre></details>`
    : '';

  body.innerHTML = meta + stepHtml + runLogHtml;
}

function renderAll() {
  renderHeader();
  renderOffline();
  renderLive();
  renderGroups();
  renderLogView();
}

async function openLogs(name) {
  state.logView = { name, loading: true, data: null, error: null };
  renderLogView();
  try {
    const data = await request('dagu.logs', { name });
    if (state.logView && state.logView.name === name) {
      state.logView = { name, loading: false, data, error: data && data.error ? data.error : null };
      renderLogView();
    }
  } catch (e) {
    if (state.logView && state.logView.name === name) {
      state.logView = { name, loading: false, data: null, error: errText(e) };
      renderLogView();
    }
  }
}

function closeLogs() {
  state.logView = null;
  renderLogView();
}

function openModal({ title, danger, html, confirmText, onOk }) {
  state.modal = { title, danger, html, confirmText, onOk };
  $('modal-title').textContent = title;
  $('modal-title').className = 'modal-title' + (danger ? ' danger' : '');
  $('modal-body').innerHTML = html;
  const ok = $('modal-ok');
  ok.textContent = confirmText || '确认';
  ok.className = 'btn ' + (danger ? 'btn-confirm-danger' : 'btn-primary');
  $('modal').hidden = false;
}

function closeModal() {
  state.modal = null;
  $('modal').hidden = true;
}

async function runModalOk() {
  const m = state.modal;
  if (!m) return;
  const ok = $('modal-ok');
  ok.disabled = true;
  try {
    await m.onOk();
  } finally {
    ok.disabled = false;
    closeModal();
  }
}

function findDag(name) {
  const o = state.overview;
  if (!o) return null;
  return o.dags.find((d) => d.name === name) || null;
}

function askToggle(name) {
  const d = findDag(name);
  if (!d) return;
  if (d.suspended) {
    openModal({
      title: `启用「${name}」？`,
      danger: false,
      confirmText: '确认启用',
      html: `<div>将取消暂停，Dagu 会按调度周期 <b>${esc(humanSchedule(d.schedule))}</b> 自动触发这条任务。</div>`,
      onOk: () => doToggle(name, false),
    });
  } else {
    openModal({
      title: `暂停「${name}」？`,
      danger: false,
      confirmText: '确认暂停',
      html: '<div>暂停后 Dagu 不会再按调度自动触发这条任务（正在执行的运行不受影响）。</div>',
      onOk: () => doToggle(name, true),
    });
  }
}

async function doToggle(name, suspend) {
  state.busy.add(name);
  renderGroups();
  try {
    const r = await request('dagu.setSuspended', { name, suspend });
    if (r && r.overview) state.overview = r.overview;
    if (r && r.ok) toast(suspend ? `已暂停：${name}` : `已启用：${name}`, 'ok');
    else toast(`操作失败：${(r && r.error) || '未知错误'}`, 'bad');
  } catch (e) {
    toast('操作失败：' + errText(e), 'bad');
  } finally {
    state.busy.delete(name);
    renderAll();
  }
}

function askStart(name) {
  const d = findDag(name);
  if (!d) return;
  openModal({
    title: `立即触发「${name}」？`,
    danger: false,
    confirmText: '确认立即触发',
    html: '<div>将立刻手动触发一次运行（即使当前是「已暂停」状态也会执行）。</div>',
    onOk: () => doStart(name),
  });
}

async function doStart(name) {
  state.busy.add(name);
  renderGroups();
  try {
    const r = await request('dagu.start', { name });
    if (r && r.overview) state.overview = r.overview;
    if (r && r.ok) {
      toast(`已发起运行：${name}${r.dagRunId ? '（' + r.dagRunId + '）' : ''}`, 'ok');
      if (state.logView && state.logView.name === name) void openLogs(name);
    } else {
      toast(`触发失败：${(r && r.error) || '未知错误'}`, 'bad');
    }
  } catch (e) {
    toast('触发失败：' + errText(e), 'bad');
  } finally {
    state.busy.delete(name);
    renderAll();
  }
}

async function refresh(manual = false) {
  try {
    const o = manual ? await request('dagu.refresh', {}) : await request('dagu.overview', {});
    if (o) state.overview = o;
    state.loading = false;
    renderAll();
    if (manual) toast(o && o.online ? '已刷新' : 'Dagu 仍未启动', o && o.online ? 'ok' : 'bad');
  } catch (e) {
    state.loading = false;
    if (!state.overview) {
      state.overview = { online: false, error: errText(e), checkedAt: Date.now(), dags: [], counts: { total: 0, active: 0, paused: 0, running: 0 } };
    }
    renderAll();
    if (manual) toast('刷新失败：' + errText(e), 'bad');
  }
}

async function startService() {
  const btns = [$('btn-start'), $('btn-start-big')];
  for (const b of btns) {
    if (b) {
      b.disabled = true;
      b.textContent = '正在启动…';
    }
  }
  $('offline-err').textContent = '';
  try {
    const r = await request('dagu.startService', {});
    if (r && r.overview) state.overview = r.overview;
    if (r && r.ok) {
      toast(r.already ? 'Dagu 已在运行' : `Dagu 已后台启动，${currentBaseUrl()} 已上线`, 'ok');
    } else {
      $('offline-err').textContent = (r && r.error) || '启动失败';
      toast('启动失败：' + ((r && r.error) || '未知错误'), 'bad');
    }
  } catch (e) {
    $('offline-err').textContent = errText(e);
    toast('启动失败：' + errText(e), 'bad');
  } finally {
    for (const b of btns) {
      if (b) {
        b.disabled = false;
        b.textContent = '一键启动 Dagu';
      }
    }
    renderAll();
  }
}

async function openDashboard() {
  try {
    const r = await request('dagu.openDashboard', {});
    toast((r && r.message) || (r && r.ok ? '已打开原版看板' : '打开失败'), r && r.ok ? 'ok' : 'bad');
  } catch (e) {
    toast('打开看板失败：' + errText(e), 'bad');
  }
}

$('btn-refresh').addEventListener('click', () => void refresh(true));
$('btn-refresh-big').addEventListener('click', () => void refresh(true));
$('btn-start').addEventListener('click', () => void startService());
$('btn-start-big').addEventListener('click', () => void startService());
$('btn-open').addEventListener('click', () => void openDashboard());
$('log-back').addEventListener('click', closeLogs);
$('log-reload').addEventListener('click', () => {
  if (state.logView) void openLogs(state.logView.name);
});
$('modal-cancel').addEventListener('click', closeModal);
$('modal-ok').addEventListener('click', () => void runModalOk());
$('modal').addEventListener('click', (e) => {
  if (e.target === $('modal')) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.modal) closeModal();
    else if (state.logView) closeLogs();
  }
});

$('groups').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn || btn.disabled) return;
  const name = btn.getAttribute('data-name');
  const act = btn.getAttribute('data-act');
  if (act === 'toggle') askToggle(name);
  else if (act === 'start') askStart(name);
  else if (act === 'logs') void openLogs(name);
});

if (spaceApi) {
  void refresh(false);
  setInterval(() => {
    if (document.visibilityState === 'visible' && !state.modal) void refresh(false);
  }, 15000);
} else {
  state.loading = false;
  renderAll();
}
})();
