function unwrap(res) {
  if (!res) return null;
  if (res.structuredContent) return res.structuredContent;
  const txt = res.content && res.content[0] && res.content[0].text;
  if (typeof txt === 'string') {
    try { return JSON.parse(txt); } catch { return { ok: false, error: txt }; }
  }
  return res;
}

function buildRailStatus(o) {
  if (!o) return { short: 'Dagu', line: 'Dagu 任务看板 · 检测中' };
  if (o.online) {
    const c = o.counts || { active: 0, total: 0, running: 0 };
    const short = c.active + '/' + c.total;
    const runStr = c.running ? ' · ' + c.running + ' 运行中' : '';
    return {
      short,
      line: ('Dagu 在线 ' + c.active + '/' + c.total + runStr).slice(0, 80),
    };
  }
  return { short: '离线', line: 'Dagu 未启动 · 点开一键启动' };
}

async function applyRail(ctx, overview) {
  try {
    const st = buildRailStatus(overview);
    await ctx.space.status.set('board', st.short, st.line);
    return st;
  } catch {
    return null;
  }
}

export async function getOverview(args, ctx) {
  const res = await ctx.space.service.call('dagu-bridge', 'overview', {});
  const overview = unwrap(res);
  await applyRail(ctx, overview);
  return overview;
}

export async function getLogs(args, ctx) {
  const res = await ctx.space.service.call('dagu-bridge', 'logs', {
    name: String((args && args.name) || ''),
  });
  return unwrap(res);
}

export async function refreshRail(args, ctx) {
  const res = await ctx.space.service.call('dagu-bridge', 'overview', {});
  const overview = unwrap(res);
  const st = await applyRail(ctx, overview);
  return { ok: Boolean(overview && overview.online), status: st };
}
