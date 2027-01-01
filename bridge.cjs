'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const LIVE_RECENT_LIMIT = 6;
const LIVE_FETCH_LIMIT = 60;
const HTTP_TIMEOUT_MS = 4_000;
const LOG_TAIL = 200;
const MAX_TEXT = 24_000;

let starting = false;

function getDaguBase() {
  const raw = String(process.env.DAGU_URL || 'http://127.0.0.1:8080').trim().replace(/\/+$/, '');
  try {
    const u = new URL(raw);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
      return u.origin;
    }
  } catch {
    // fallback to default
  }
  return 'http://127.0.0.1:8080';
}

function findDaguBin() {
  const candidates = [];
  if (process.env.DAGU_BIN) candidates.push(process.env.DAGU_BIN);
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    candidates.push(
      path.win32.join(home, '.local', 'bin', 'dagu.exe'),
      path.win32.join(home, 'scoop', 'shims', 'dagu.exe'),
      path.win32.join(localApp, 'Programs', 'dagu', 'dagu.exe')
    );
  } else {
    candidates.push(
      path.posix.join(home, '.local', 'bin', 'dagu'),
      '/opt/homebrew/bin/dagu',
      '/usr/local/bin/dagu',
      '/usr/bin/dagu'
    );
  }
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }
  return process.platform === 'win32' ? 'dagu.exe' : 'dagu';
}

function getLogDir() {
  const envDir = String(process.env.DAGU_LOG_DIR || '').trim();
  if (envDir) return envDir;
  return path.join(os.tmpdir(), 'dagu-board-logs');
}

function errMsg(e) {
  return String((e && (e.message || e.code)) || e || '未知错误').slice(0, 300);
}

async function httpJson(urlPath, init = {}) {
  const controller = new AbortController();
  const ms = init.timeoutMs || HTTP_TIMEOUT_MS;
  const t = setTimeout(() => controller.abort(), ms);
  const apiBase = getDaguBase() + '/api/v1';
  try {
    const res = await fetch(apiBase + urlPath, {
      method: init.method || 'GET',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const m = data && data.message ? data.message : '';
      const code = data && data.code ? data.code : '';
      throw new Error(`HTTP ${res.status}${code ? ' ' + code : ''}${m ? '：' + m : ''}`);
    }
    return data;
  } finally {
    clearTimeout(t);
  }
}

function normalizeDag(item) {
  const d = (item && item.dag) || {};
  const name = String(d.name || '').trim();
  if (!name) return null;
  const sched = Array.isArray(d.schedule)
    ? d.schedule.map((s) => String((s && s.expression) || '').trim()).filter(Boolean)
    : [];
  const lr = item.latestDAGRun;
  let latest = null;
  if (lr && lr.statusLabel && lr.statusLabel !== 'not_started') {
    latest = {
      dagRunId: String(lr.dagRunId || ''),
      statusLabel: String(lr.statusLabel || ''),
      startedAt: String(lr.startedAt || ''),
      finishedAt: String(lr.finishedAt || ''),
      triggerType: String(lr.triggerType || ''),
    };
  }
  return {
    name,
    description: String(d.description || ''),
    group: String(d.group || ''),
    labels: Array.isArray(d.labels) ? d.labels.map(String) : [],
    schedule: sched,
    suspended: item.suspended === true,
    nextRun: item.nextRun ? String(item.nextRun) : null,
    latest,
  };
}

function countOf(dags) {
  const active = dags.filter((d) => !d.suspended).length;
  const running = dags.filter((d) => d.latest && d.latest.statusLabel === 'running').length;
  return { total: dags.length, active, paused: dags.length - active, running };
}

function toLiveRun(r, nowMs, forceRunning = false) {
  const dag = String((r && r.name) || '').trim();
  if (!dag) return null;
  const statusLabel = String(r.statusLabel || '').trim();
  const triggerType = String(r.triggerType || '').trim();
  const startedAt = String(r.startedAt || '');
  const finishedAt = String(r.finishedAt || '');
  const tags = [...(Array.isArray(r.labels) ? r.labels : []), ...(Array.isArray(r.tags) ? r.tags : [])].map(String);
  const manual = triggerType === 'manual' || tags.includes('manual');
  const running = forceRunning || statusLabel === 'running';
  const startMs = startedAt ? new Date(startedAt).getTime() : NaN;
  const endMs = finishedAt ? new Date(finishedAt).getTime() : NaN;
  let runningSec = null;
  let durationSec = null;
  if (running) {
    runningSec = Number.isFinite(startMs) ? Math.max(0, Math.round((nowMs - startMs) / 1000)) : null;
  } else if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
    durationSec = Math.round((endMs - startMs) / 1000);
  }
  return {
    dag,
    dagRunId: String(r.dagRunId || ''),
    statusLabel: running && statusLabel !== 'running' ? 'running' : statusLabel || (running ? 'running' : 'unknown'),
    triggerType,
    startedAt,
    finishedAt,
    manual,
    runningSec,
    durationSec,
  };
}

async function fetchLiveFeed(nowMs) {
  const errs = [];
  const running = [];
  let recent = [];
  try {
    const res = await httpJson('/dag-runs?status=1&limit=50', { timeoutMs: 2500 });
    const seen = new Set();
    for (const r of (res && res.dagRuns) || []) {
      const lr = toLiveRun(r, nowMs, true);
      if (!lr) continue;
      const k = lr.dag + '|' + lr.dagRunId;
      if (seen.has(k)) continue;
      seen.add(k);
      running.push(lr);
    }
  } catch (e) {
    errs.push('运行中：' + errMsg(e));
  }
  try {
    const res = await httpJson(`/dag-runs?limit=${LIVE_FETCH_LIMIT}`, { timeoutMs: 2500 });
    const all = Array.isArray(res && res.dagRuns) ? res.dagRuns : [];
    const runningKeys = new Set(running.map((r) => r.dag + '|' + r.dagRunId));
    const done = [];
    for (const r of all) {
      const statusLabel = String((r && r.statusLabel) || '');
      if (statusLabel === 'running') {
        const lr = toLiveRun(r, nowMs, true);
        if (lr && !runningKeys.has(lr.dag + '|' + lr.dagRunId)) {
          runningKeys.add(lr.dag + '|' + lr.dagRunId);
          running.push(lr);
        }
        continue;
      }
      const lr = toLiveRun(r, nowMs, false);
      if (lr) done.push(lr);
    }
    const ts = (x) => {
      const ms = x ? new Date(x).getTime() : NaN;
      return Number.isFinite(ms) ? ms : 0;
    };
    done.sort((a, b) => ts(b.finishedAt || b.startedAt) - ts(a.finishedAt || a.startedAt));
    recent = done.slice(0, LIVE_RECENT_LIMIT);
  } catch (e) {
    errs.push('最近完成：' + errMsg(e));
  }
  const startMs = (x) => {
    const ms = x.startedAt ? new Date(x.startedAt).getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  running.sort((a, b) => startMs(a) - startMs(b));
  return { running, recent, fetchedAt: nowMs, error: errs.length ? errs.join('；') : null };
}

async function fetchOverview() {
  const checkedAt = Date.now();
  const baseUrl = getDaguBase();
  try {
    const health = await httpJson('/health', { timeoutMs: 2500 });
    if (!health || health.status !== 'healthy') throw new Error('Dagu 健康检查未通过');
    const list = await httpJson('/dags?page=1&perPage=200');
    const dags = ((list && list.dags) || []).map(normalizeDag).filter(Boolean);
    const live = await fetchLiveFeed(checkedAt);
    return {
      online: true,
      baseUrl,
      version: health.version ? String(health.version) : null,
      uptimeSec: typeof health.uptime === 'number' ? health.uptime : null,
      error: null,
      checkedAt,
      dags,
      counts: countOf(dags),
      live,
    };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    return {
      online: false,
      baseUrl,
      version: null,
      uptimeSec: null,
      error: aborted ? `连接 ${baseUrl} 超时（Dagu 可能未启动）` : `无法连接 ${baseUrl}（Dagu 可能未启动）`,
      checkedAt,
      dags: [],
      counts: { total: 0, active: 0, paused: 0, running: 0 },
      live: null,
    };
  }
}

function checkName(name) {
  const n = String(name ?? '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(n)) throw new Error('任务名称不合法');
  return n;
}

async function readLogs(name) {
  const safeName = checkName(name);
  let latest = null;
  try {
    latest = await httpJson(`/dags/${encodeURIComponent(safeName)}/dag-runs/latest`);
  } catch (e) {
    const msg = errMsg(e);
    if (msg.includes('404') || msg.includes('not_found')) {
      return { hasRun: false, run: null, steps: [], runLog: '' };
    }
    return { hasRun: false, run: null, steps: [], runLog: '', error: msg };
  }
  const det = latest && latest.dagRun;
  if (!det) return { hasRun: false, run: null, steps: [], runLog: '' };
  const dagRunId = String(det.dagRunId || '');
  const run = {
    dagRunId,
    statusLabel: String(det.statusLabel || ''),
    startedAt: String(det.startedAt || ''),
    finishedAt: String(det.finishedAt || ''),
    triggerType: String(det.triggerType || ''),
    scheduleTime: String(det.scheduleTime || ''),
    error: String(det.error || ''),
  };
  const rawNodes = Array.isArray(det.nodes) ? det.nodes : [];
  const steps = [];
  for (const n of rawNodes) {
    const stepName = String((n && n.step && n.step.name) || '');
    if (!stepName) continue;
    let stdout = '';
    let stderr = '';
    if (dagRunId) {
      try {
        const so = await httpJson(
          `/dag-runs/${encodeURIComponent(safeName)}/${encodeURIComponent(dagRunId)}/steps/${encodeURIComponent(stepName)}/log?stream=stdout&tail=${LOG_TAIL}`
        );
        stdout = String((so && so.content) || '');
      } catch {
        stdout = '';
      }
      try {
        const se = await httpJson(
          `/dag-runs/${encodeURIComponent(safeName)}/${encodeURIComponent(dagRunId)}/steps/${encodeURIComponent(stepName)}/log?stream=stderr&tail=${LOG_TAIL}`
        );
        stderr = String((se && se.content) || '');
      } catch {
        stderr = '';
      }
    }
    steps.push({
      name: stepName,
      statusLabel: String(n.statusLabel || ''),
      startedAt: String(n.startedAt || ''),
      finishedAt: String(n.finishedAt || ''),
      retryCount: Number(n.retryCount || 0),
      stdout: stdout.slice(-MAX_TEXT),
      stderr: stderr.slice(-MAX_TEXT),
    });
  }
  let runLog = '';
  if (dagRunId) {
    try {
      const rl = await httpJson(
        `/dag-runs/${encodeURIComponent(safeName)}/${encodeURIComponent(dagRunId)}/log?tail=${LOG_TAIL}`
      );
      runLog = String((rl && rl.content) || '').slice(-MAX_TEXT);
    } catch {
      runLog = '';
    }
  }
  return { hasRun: true, run, steps, runLog };
}

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (t.unref) t.unref();
  });
}

async function startService() {
  const before = await fetchOverview();
  if (before.online) return { ok: true, already: true, overview: before };
  if (starting) {
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const o = await fetchOverview();
      if (o.online) return { ok: true, already: true, overview: o };
    }
    return { ok: false, error: 'Dagu 正在启动中，请稍候再试', overview: before };
  }
  const daguBin = findDaguBin();
  starting = true;
  try {
    const logDir = getLogDir();
    fs.mkdirSync(logDir, { recursive: true });
    const out = fs.openSync(path.join(logDir, 'dagu-stdout.log'), 'a');
    const err = fs.openSync(path.join(logDir, 'dagu-stderr.log'), 'a');
    const child = spawn(daguBin, ['start-all'], {
      detached: true,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', out, err],
      cwd: os.homedir(),
    });
    let spawnErr = null;
    child.on('error', (e) => {
      spawnErr = e;
    });
    child.unref();
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      if (spawnErr) {
        return { ok: false, error: `启动 ${daguBin} 失败：${errMsg(spawnErr)}`, overview: before };
      }
      const o = await fetchOverview();
      if (o.online) return { ok: true, already: false, overview: o };
    }
    return { ok: false, error: `已启动 dagu start-all，但 15 秒内 ${getDaguBase()} 未上线`, overview: before };
  } catch (e) {
    return { ok: false, error: '启动失败：' + errMsg(e), overview: before };
  } finally {
    starting = false;
  }
}

const TOOLS = [
  {
    name: 'overview',
    description: '读取本机 Dagu 任务概览、启用/暂停统计与实时运行动态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'logs',
    description: '读取单条 Dagu 任务最近一次运行的步骤与 stdout/stderr 日志。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_suspended',
    description: '暂停或启用一条 Dagu 定时任务。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        suspend: { type: 'boolean' },
      },
      required: ['name', 'suspend'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_dag',
    description: '立即手动触发运行一条 Dagu 任务。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_service',
    description: '离线时后台启动本机 Dagu 服务。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

async function handleToolCall(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'overview') return fetchOverview();
  if (name === 'logs') return readLogs(a.name);
  if (name === 'set_suspended') {
    const dagName = checkName(a.name);
    const suspend = a.suspend === true;
    await httpJson(`/dags/${encodeURIComponent(dagName)}/suspend`, {
      method: 'POST',
      body: { suspend },
      timeoutMs: 8000,
    });
    return { ok: true, overview: await fetchOverview() };
  }
  if (name === 'start_dag') {
    const dagName = checkName(a.name);
    const res = await httpJson(`/dags/${encodeURIComponent(dagName)}/start`, {
      method: 'POST',
      body: {},
      timeoutMs: 10000,
    });
    return {
      ok: true,
      dagRunId: res && res.dagRunId ? String(res.dagRunId) : undefined,
      overview: await fetchOverview(),
    };
  }
  if (name === 'start_service') return startService();
  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('close', () => {
  process.exit(0);
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.id == null) return;

  const reply = { jsonrpc: '2.0', id: msg.id };
  try {
    if (msg.method === 'initialize') {
      reply.result = {
        protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'dagu-bridge', version: '0.1.0' },
      };
    } else if (msg.method === 'ping') {
      reply.result = {};
    } else if (msg.method === 'tools/list') {
      reply.result = { tools: TOOLS };
    } else if (msg.method === 'tools/call') {
      const data = await handleToolCall(msg.params && msg.params.name, msg.params && msg.params.arguments);
      reply.result = {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
      };
    } else {
      reply.error = { code: -32601, message: `Unknown method: ${msg.method}` };
    }
  } catch (err) {
    const errPayload = { ok: false, error: errMsg(err) };
    if (msg.method === 'tools/call') {
      reply.result = {
        content: [{ type: 'text', text: JSON.stringify(errPayload) }],
        structuredContent: errPayload,
        isError: true,
      };
    } else {
      reply.error = { code: -32603, message: errPayload.error };
    }
  }
  process.stdout.write(JSON.stringify(reply) + '\n');
});
