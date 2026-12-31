'use strict';

const panel = globalThis.sessionTreePanel;
const $ = (id) => document.getElementById(id);
const icon = (name) => `<svg aria-hidden="true"><use href="${panel ? '#st-icon-' : '/icons.svg#'}${name}"/></svg>`;
const esc = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const labels = { active: '进行中', resolved: '已解决', parked: '已搁置' };
const names = { codex: 'Codex', antigravity: 'Antigravity' };
const agents = Object.keys(names);
// Browser preferences are optional, including when site storage is blocked.
function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { /* Keep this tab's in-memory settings. */ }
}
document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon); });
const state = {
  projects: [], project: '', tree: null, selected: '', collapsed: new Set(), status: '', nativeForkAgents: [],
  selectedAgent: preference('agent') === 'antigravity' ? 'antigravity' : 'codex',
  agent: '', selectedSource: '', activeNodeId: '', detailHidden: false, composing: false,
  concluding: '', concludeDirty: false, concludeLoading: false, webOpening: false,
  map: preference('view') === 'map', zoom: 1, busy: false, agy: false, remember: false,
  demo: false, onboarding: false, doctor: null, doctorBusy: false, setupBusy: '', doctorFeedback: {},
};
const drafts = new Map();
// Only the web service requires a request ID. SDK frames may not have Web Crypto.
const requestId = () => panel ? undefined : crypto.randomUUID();
const draftKey = () => [state.project, state.tree?.treeId, state.selected].join('/');
const current = () => state.tree?.nodes[state.selected];
const target = () => ({ treeId: state.tree.treeId, nodeId: state.selected });
const deleted = node => node.sessions.length > 0 && node.sessions.every(s => s.status === 'deleted');
const active = (node) => node?.sessions.find(s => s.status === 'active');
const sourceKey = node => {
  const s = active(node);
  return s ? s.agentType + ':' + s.sessionId : '';
};
const bound = (node) => agents.filter(a => active(node)?.agentType === a);
const status = (n) => `<span class="status ${n.status}">${icon(n.status)}${labels[n.status]}</span>`;
const action = (key, title, glyph) => `<button type="button" class="plain square" data-action="${key}" aria-label="${title}" title="${title}">${icon(glyph)}</button>`;
let stamp = '', generation = 0, concludeSeq = 0, refreshing = false, toastTimer;
let lastAction = 0;
function viewTime() {
  lastAction = Math.max(lastAction + 0.01, performance.timeOrigin + performance.now());
  return lastAction;
}

async function api(route, args = {}, signal) {
  if (panel) return panel.invoke(route, { project: state.project, ...args });
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' },
    keepalive: route === 'remember', signal,
    body: JSON.stringify({ project: state.project, ...args }),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '操作失败'), { rejected: true });
  return result;
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

function notice(message = '', actionLabel = '') {
  const el = $('notice');
  if (!message) {
    el.textContent = '';
    el.hidden = true;
    return;
  }
  if (actionLabel && !panel) {
    el.innerHTML = `${esc(message)}<button type="button" class="link-btn" data-action="open-doctor">${esc(actionLabel)}</button>`;
  } else {
    el.textContent = message;
  }
  el.hidden = false;
}

function agentNoticeFor(agent) {
  if (panel) return !state.agy && agent === 'antigravity' ? ['暂未连接到 Antigravity，请检查插件。', ''] : ['', ''];
  const doc = state.doctor?.agents?.[agent];
  if (agent === 'antigravity') {
    if (doc?.actionLabel) return [doc.summary, `打开体检${doc.actionLabel}`];
    if (!state.agy && doc?.status !== 'ready') {
      return ['暂未连接到运行中的 Antigravity，请启动客户端或查看插件体检。', '客户端体检'];
    }
    return ['', ''];
  }
  if (agent === 'codex' && doc?.status === 'action_needed') {
    return [doc.summary, doc.actionLabel ? `打开体检${doc.actionLabel}` : '查看体检详情'];
  }
  return ['', ''];
}

function renderDoctorPill() {
  const btn = $('doctor');
  if (!btn || panel) return;
  btn.hidden = false;
  const report = state.doctor;
  if (!report) {
    btn.className = 'doctor-pill';
    btn.innerHTML = `${icon('link')}<span>${state.doctorBusy ? '体检中…' : '客户端体检'}</span>`;
    return;
  }
  const agy = report.agents?.antigravity;
  const codex = report.agents?.codex;
  const needsSetup = Boolean(!report.runtime?.available || agy?.actionLabel || (codex?.cli?.found && codex?.actionLabel));
  const allReady = report.overallStatus === 'ready';
  btn.className = 'doctor-pill ' + (needsSetup ? 'warn' : allReady ? 'ready' : '');
  const label = needsSetup
    ? (agy?.actionLabel === '一键升级' || codex?.actionLabel === '一键升级' ? '插件可升级' : '客户端待配置')
    : allReady ? '客户端已就绪' : '客户端体检';
  btn.innerHTML = `${icon('link')}<span>${esc(label)}</span>`;
}

function navigation(result) {
  if (result?.message) toast(result.message);
}

function updateComposer() {
  const node = current();
  $('compose').hidden = !state.composing;
  $('collapse-compose').disabled = state.busy;
  const fork = !state.demo && node && bound(node).includes(state.agent);
  // A running server can serve newly built assets before its own restart.
  const unsupported = fork && !state.nativeForkAgents.includes(state.agent);
  const cross = !state.demo && !!node && !!active(node) && !fork;
  $('node-only-option').hidden = !cross;
  $('node-only').disabled = state.busy;
  $('branch-mode').textContent = state.demo ? '示例预览模式 · 发送时可直接转为你的真实课题'
    : fork ? '原生 Fork，继承父对话历史'
      : cross && !$('node-only').checked ? '压缩当前对话，在目标 Agent 新建对话' : '新建对话，带入节点资料';
  $('launch').disabled = !state.composing || state.busy || !node || unsupported || !$('draft').value.trim();
  $('launch-title').textContent = state.demo ? '以此问题新建真实课题…'
    : unsupported ? '请更新并重启网页服务以使用 Fork'
      : state.busy ? '正在创建对话…' : '创建并打开';
  $('draft').disabled = state.busy;
  for (const el of document.querySelectorAll('[data-agent]')) {
    el.setAttribute('aria-pressed', String(el.dataset.agent === state.agent));
    el.disabled = state.busy;
  }
  $('workspace').disabled = $('refresh').disabled = state.busy;
  if ($('open-web')) $('open-web').disabled = state.busy || state.webOpening;
  $('new').disabled = state.busy || (!state.project && !state.demo);
  if ($('conclude')) {
    $('conclude').hidden = !state.concluding || !node;
    if ($('collapse-conclude')) $('collapse-conclude').disabled = state.busy;
    if ($('conclude-draft')) $('conclude-draft').disabled = state.busy;
    if ($('conclude-save')) $('conclude-save').disabled = state.busy;
    if ($('conclude-skip')) $('conclude-skip').disabled = state.busy;
  }
  $('detail').inert = $('tree').inert = state.busy;
}

function quickStatusButtons(n) {
  const btn = (next, label) =>
    `<button type="button" class="status-btn ${next}" data-set-status="${next}" aria-pressed="${state.concluding === next}">${icon(next)}<span>${label}</span></button>`;
  if (n.status === 'resolved') return btn('active', '恢复进行中') + btn('parked', '改为已搁置');
  if (n.status === 'parked') return btn('active', '恢复进行中') + btn('resolved', '标记已解决');
  return btn('resolved', '标记已解决') + btn('parked', '暂缓搁置');
}

function renderDetail() {
  const n = current();
  $('inspector').hidden = state.detailHidden || !n;
  updateComposer();
  if (!n) return;
  const parent = state.tree.nodes[n.parentId];
  const block = (title, value) => value ? `<section><h3>${title}</h3><p>${esc(value)}</p></section>` : '';
  const open = bound(n).map(agent =>
    `<h3>当前对话 · ${names[agent]}</h3>
     <button data-open="${agent}" title="在 ${names[agent]} 中打开当前对话">${icon(agent)}打开当前对话${icon('open')}</button>`).join('');
  const binding = active(n);
  const history = n.sessions.filter(s => s.status === 'historical').reverse();
  const historyHtml = history.map(s => {
    const name = names[s.agentType];
    const attrs = `data-host="${esc(s.agentType)}" data-session="${esc(s.sessionId)}"`;
    return `<div class="history-row"><span title="${esc(s.sessionId)}">${name ? icon(s.agentType) : ''}${esc(name || s.agentType)} · ${esc(new Date(s.boundAt).toLocaleString())}</span>
      ${name ? `<button data-action="history" ${attrs}>查看</button><button data-action="restore" ${attrs}>设为当前对话</button>` : ''}</div>`;
  }).join('');
  const switchHtml = agents.filter(agent => agent !== binding?.agentType).map(agent =>
    `<button data-switch="${agent}">${icon(agent)}用 ${names[agent]} ${binding ? '接手' : '新建对话'}</button>`).join('');
  const attach = panel?.unboundConversation
    ? `<div class="row links host-actions">
        ${binding ? '' : `<button data-action="bind">${icon('link')}绑定当前对话</button>`}
        <button data-action="attach">${icon('branch')}将当前对话挂为子问题</button>
       </div>` : '';
  const refs = panel && n.references.length
    ? `<section><h3>关联文件</h3><div class="row links">${n.references.map(r =>
        `<button data-file="${esc(r.path)}" title="预览 ${esc(r.path)}">${icon('file')}${esc(r.label || r.path)}</button>`
      ).join('')}</div></section>`
    : block('关联文件', n.references.map(r => r.path).join('\n'));
  $('detail').innerHTML = `
    <div class="row actions"><code title="${esc(n.displayCode)}">${esc(n.displayCode)}</code>${status(n)}<span class="spacer"></span>
    ${action('copy', '复制续接上下文', 'copy')}${action('edit', '编辑问题', 'edit')}${action('delete', '删除问题', 'delete')}${action('dismiss', '收起详情', 'x')}</div>
    ${parent ? `<button class="parent plain" data-select="${esc(parent.id)}">${icon('up')}<span>返回 ${esc(parent.displayCode)} · ${esc(parent.title)}</span></button>` : ''}
    <h2>${esc(n.title)}</h2>
    ${n.question !== n.title ? `<p>${esc(n.question)}</p>` : ''}
    <div class="row status-actions" role="group" aria-label="快捷状态切换">${quickStatusButtons(n)}</div>
    <div class="row links">${open}${switchHtml}</div>
    ${attach}
    ${history.length ? `<details><summary>历史对话 · ${history.length}</summary>${historyHtml}</details>` : ''}
    ${block(n.status === 'parked' ? '搁置原因' : '结论', n.conclusionSummary)}
    ${n.contextSummary ? `<details><summary>背景与约束</summary><p>${esc(n.contextSummary)}</p></details>` : ''}
    ${block('讨论笔记', n.notes.join('\n'))}
    ${refs}`;
  $('parent').textContent = '父节点 ' + n.displayCode;
}

function nodeTools(n, isCurrent) {
  const agent = bound(n)[0];
  const mark = agent ? `<span class="agent-mark" role="img" aria-label="${names[agent]}" title="${names[agent]}">${icon(agent)}</span>` : '';
  const jump = agent && !isCurrent
    ? `<button class="row-jump-btn" data-jump="${esc(n.id)}" title="在 ${names[agent]} 中打开当前对话"
        aria-label="打开 ${esc(n.displayCode)} 的当前对话（${names[agent]}）">${mark}打开</button>` : mark;
  const expanded = state.composing && state.selected === n.id;
  return `<div class="node-tools">
    ${jump}
    <button class="plain quick" data-fork="${esc(n.id)}" aria-controls="compose" aria-expanded="${expanded}"
      title="分叉子问题" aria-label="从 ${esc(n.displayCode)} 分叉子问题">${icon('branch')}<span>分叉子问题</span></button>
  </div>`;
}

function hasBranchedChild(tree) {
  return Object.values(tree?.nodes || {}).some(n => !!n.parentId);
}

function renderOnboarding() {
  const bar = $('onboarding');
  if (!bar) return;
  if (panel || !state.onboarding) {
    bar.hidden = true;
    return;
  }
  const step1Done = !state.demo && !!state.project;
  const step2Done = step1Done && (state.tree?.rootIds?.length > 0);
  const step3Done = step2Done && hasBranchedChild(state.tree);
  if (step3Done) {
    state.onboarding = false;
    preference('onboardingDone', '1');
    bar.hidden = true;
    return;
  }
  const activeStep = !step1Done ? 1 : !step2Done ? 2 : 3;
  const stepItem = (num, text, done) => {
    const cls = done ? 'done' : activeStep === num ? 'current' : '';
    const badge = done ? icon('resolved') : `<b>${num}</b>`;
    return `<span class="onboard-step ${cls}">${badge}<span>${text}</span></span>`;
  };
  const actions = activeStep === 1
    ? `<button type="button" class="primary sm" data-action="new-notebook">${icon('plus')}新建笔记课题</button>
       <button type="button" class="sm" data-action="pick-folder">${icon('folder')}选择本地文件夹</button>`
    : activeStep === 2
      ? `<button type="button" class="primary sm" data-action="new">${icon('plus')}创建根问题 [1]</button>`
      : `<button type="button" class="primary sm" data-action="guide-fork">${icon('branch')}分叉第一个子问题</button>`;
  bar.hidden = false;
  bar.innerHTML = `
    <div class="onboard-steps">
      ${state.demo ? '<em class="demo-pill">示例预览</em>' : ''}
      ${stepItem(1, '新建笔记或选文件夹', step1Done)}
      <span class="step-sep" aria-hidden="true">→</span>
      ${stepItem(2, '确立根问题 [1]', step2Done)}
      <span class="step-sep" aria-hidden="true">→</span>
      ${stepItem(3, '点击「分叉子问题」开聊', false)}
    </div>
    <div class="onboard-actions">
      ${actions}
      <button type="button" class="plain square sm" data-action="dismiss-onboarding" title="收起新手引导" aria-label="收起新手引导">${icon('x')}</button>
    </div>`;
}

function renderTree() {
  renderOnboarding();
  if (!panel) {
    $('tree-name').textContent = state.demo ? '示例沙盒' : '';
    $('tree-name').classList.toggle('demo-pill', state.demo);
    $('tree-name').hidden = !state.demo;
  }
  if (!state.project && !state.demo) {
    $('filters').innerHTML = '';
    $('canvas').classList.toggle('map', false);
    $('zoom').hidden = $('inspector').hidden = true;
    $('tree').innerHTML = `<div class="empty">${icon('folder')}<h2>开始一个研究课题</h2>
      <p>${panel ? '选择已有项目，或在 Antigravity 打开一个项目。' : '无需准备代码目录可一键新建科研笔记空间，或直接选择本机项目文件夹。'}</p>
      <div class="row empty-actions">
        ${panel ? '<button class="primary" data-action="choose">选择项目</button>'
          : `<button class="primary" data-action="new-notebook">${icon('plus')}新建笔记课题</button>
             <button data-action="pick-folder">${icon('folder')}选择本地文件夹</button>`}
      </div></div>`;
    return;
  }
  const t = state.tree;
  const nodes = Object.values(t?.nodes || {});
  const query = $('search').value.trim().toLowerCase();
  const deletedCount = nodes.filter(deleted).length;
  if (!deletedCount && state.status === 'deleted') state.status = '';
  const filtering = !!(state.status || query);
  const visible = new Set();
  for (const n of nodes) {
    if (state.status === 'deleted' ? !deleted(n) : state.status && n.status !== state.status) continue;
    if (query && ![n.title, n.question, n.displayCode, n.conclusionSummary, ...n.notes]
      .some(x => x?.toLowerCase().includes(query))) continue;
    for (let p = n; p && !visible.has(p.id); p = t.nodes[p.parentId]) visible.add(p.id);
  }
  const filters = { '': '全部', ...labels };
  if (deletedCount) filters.deleted = '已删对话';
  $('filters').innerHTML = Object.entries(filters).map(([key, label]) => {
    const count = key === 'deleted' ? deletedCount : key ? nodes.filter(n => n.status === key).length : nodes.length;
    return `<button data-status="${key}" data-state="${key}" aria-pressed="${state.status === key}">
      ${key ? icon(key === 'deleted' ? 'warning' : key) : ''}${label} <span>${count}</span></button>`;
  }).join('');
  const map = state.map && visible.size > 0;
  $('list').setAttribute('aria-pressed', String(!state.map));
  $('map').setAttribute('aria-pressed', String(state.map));
  $('canvas').classList.toggle('map', map);
  $('zoom').hidden = !map;
  $('tree').style.zoom = map ? state.zoom : 1;
  $('revision').textContent = t ? `版本 ${t.revision}` : '';
  const visited = new Set();
  function row(id) {
    if (!visible.has(id) || visited.has(id)) return '';
    visited.add(id);
    const n = t.nodes[id];
    const hasChildren = n.childIds.some(child => visible.has(child));
    const folded = state.collapsed.has(id) && !filtering;
    const isCurrent = state.activeNodeId === id;
    const info = n.conclusionSummary || (n.question === n.title ? '' : n.question);
    return `<li>
      <div class="node ${!state.detailHidden && state.selected === id ? 'selected' : ''}${isCurrent ? ' is-current' : ''}">
        ${hasChildren && !filtering ? `<button data-fold="${esc(id)}" class="plain fold" aria-expanded="${!folded}" aria-label="${folded ? '展开' : '折叠'}子树">${icon(folded ? 'right' : 'down')}</button>` : '<i class="fold"></i>'}
        <button data-select="${esc(id)}" class="node-main" aria-current="${!state.detailHidden && state.selected === id}" title="${esc(n.title)}">
          <span class="mark ${n.status}" role="img" aria-label="${labels[n.status]}" title="${labels[n.status]}">${icon(n.status)}</span>
          <code title="${esc(n.displayCode)}">${esc(n.displayCode)}</code><span class="node-text"><strong>${esc(n.title)}</strong>
            ${isCurrent ? '<small class="current">当前对话</small>' : ''}
            ${deleted(n) ? '<small class="deleted">对话已删除</small>' : ''}
            ${info ? `<small>${esc(info)}</small>` : ''}</span>
        </button>
        ${nodeTools(n, isCurrent)}
      </div>
      ${hasChildren && !folded ? `<ul>${n.childIds.map(row).join('')}</ul>` : ''}
      </li>`;
  }
  $('tree').innerHTML = visible.size ? `<ul>${t.rootIds.map(row).join('')}</ul>` :
    `<div class="empty">${icon(nodes.length ? 'search' : 'branch')}
      <h2>${nodes.length ? '没有匹配的问题' : '从一个问题开始'}</h2>
      <p>${nodes.length ? '试试其他关键词，或清除筛选条件。' : '创建根问题，再选择 Codex 或 Antigravity 分叉讨论。'}</p>
      <button class="primary" data-action="${nodes.length ? 'clear' : 'new'}">${nodes.length ? '清除筛选' : '创建根问题'}</button></div>`;
}

function clearFilters() { state.status = $('search').value = ''; }
function revealSelected() {
  const position = state.map ? 'center' : 'nearest';
  $('tree').querySelector('.selected')?.scrollIntoView({ block: position, inline: position });
}
function closeConclude({ silent = false } = {}) {
  if (!state.concluding) return;
  concludeSeq++;
  state.concluding = '';
  state.concludeDirty = false;
  state.concludeLoading = false;
  if ($('conclude')) $('conclude').hidden = true;
  if ($('conclude-hint')) {
    $('conclude-hint').textContent = '';
    $('conclude-hint').hidden = true;
  }
  if ($('conclude-draft')) $('conclude-draft').value = '';
  if (!silent) {
    updateComposer();
    renderDetail();
  }
}

function concludeHint(message = '') {
  const el = $('conclude-hint');
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

async function openConclude(nextStatus) {
  const n = current();
  if (!n || (nextStatus !== 'resolved' && nextStatus !== 'parked')) return;
  if (state.composing) state.composing = false;
  const seq = ++concludeSeq;
  const nodeId = n.id;
  state.concluding = nextStatus;
  state.concludeDirty = false;
  state.concludeLoading = false;
  const isParked = nextStatus === 'parked';
  if ($('conclude-label')) {
    $('conclude-label').innerHTML = `${icon(nextStatus)}<span>${isParked ? '标记已搁置 · 记录原因' : '标记已解决 · 沉淀结论'}</span>`;
  }
  if ($('conclude-node')) $('conclude-node').textContent = '节点 ' + n.displayCode;
  if ($('conclude-save')) $('conclude-save').textContent = isParked ? '保存原因并搁置' : '保存结论并结题';
  if ($('conclude-draft')) {
    $('conclude-draft').value = '';
    $('conclude-draft').placeholder = isParked
      ? '记录当前卡点、已排除方向与后续重启切入点（可直接删改预提炼草稿）…'
      : '沉淀核心结论、适用条件或关键依据（可直接删改预提炼草稿）…';
  }
  const binding = active(n);
  if (!binding) {
    concludeHint('当前节点暂无活跃对话，可直接填写或点击「跳过直接标记」。');
  } else {
    state.concludeLoading = true;
    concludeHint(`正在从当前 ${names[binding.agentType] || binding.agentType} 对话预提炼草稿（0 Token）…`);
  }
  renderTree();
  renderDetail();
  $('conclude-draft')?.focus();
  $('conclude')?.scrollIntoView({ block: 'nearest' });
  if (!binding) return;
  try {
    const res = await api('summarize', target());
    if (seq !== concludeSeq || state.concluding !== nextStatus || state.selected !== nodeId) return;
    state.concludeLoading = false;
    const summary = (res?.summary || '').trim();
    if (summary && !state.concludeDirty) {
      if ($('conclude-draft')) $('conclude-draft').value = summary;
      const hostName = names[res?.agent] || names[binding.agentType] || '';
      concludeHint(`已从当前${hostName ? ' ' + hostName : ''}对话预提炼草稿（0 Token），可直接删改后保存。`);
    } else if (!summary) {
      concludeHint('未从当前对话提炼到现成摘要，可直接填写或点击「跳过直接标记」。');
    }
  } catch {
    if (seq !== concludeSeq || state.concluding !== nextStatus || state.selected !== nodeId) return;
    state.concludeLoading = false;
    concludeHint('暂未读取到当前对话草稿，可直接填写或点击「跳过直接标记」。');
  }
}

async function applyQuickStatus(nextStatus, conclusionText) {
  const n = current();
  if (!n || state.busy) return;
  state.busy = true;
  updateComposer();
  try {
    await changeTree('edit', {
      ...target(),
      title: n.title,
      question: n.question,
      status: nextStatus,
      conclusion: conclusionText,
      updatedAt: n.updatedAt,
    });
    closeConclude({ silent: true });
    updateComposer();
    renderDetail();
    toast(`已将 [${n.displayCode}] 标记为${labels[nextStatus]}`);
  } catch (err) {
    toast(err.message);
  } finally {
    state.busy = false;
    updateComposer();
  }
}

async function submitConclude(skip = false) {
  const n = current();
  if (!n || !state.concluding || state.busy) return;
  const nextStatus = state.concluding;
  const draft = ($('conclude-draft')?.value || '').trim();
  if (!skip && !draft) {
    concludeHint('请填写结论或搁置说明，或点击右侧「跳过直接标记」。');
    $('conclude-draft')?.focus();
    return;
  }
  await applyQuickStatus(nextStatus, skip ? '' : draft);
}

// Polling the same node preserves an open composer. Only an explicit fork opens a new one.
function select(id, { reveal = false, compose = state.composing && id === state.selected } = {}) {
  const node = state.tree?.nodes[id];
  if (compose && state.concluding) closeConclude({ silent: true });
  state.composing = !!node && compose;
  const changed = state.selected !== id;
  if (changed && state.concluding) closeConclude({ silent: true });
  const source = sourceKey(node);
  if (changed || state.selectedSource !== source) {
    state.selected = node ? id : '';
    state.selectedSource = source;
    const draft = drafts.get(draftKey());
    const host = active(node)?.agentType;
    state.agent = draft?.agent || (agents.includes(host) ? host : state.selectedAgent);
    $('node-only').checked = !!draft?.nodeOnly;
    $('draft').value = draft?.value || '';
    $('detail').scrollTop = 0;
    notice(draft && draft.source !== source ? '父节点的当前对话已变更。请核对后重新选择 Agent 再发送。' : '');
  }
  if (reveal && node) {
    state.detailHidden = false;
    clearFilters();
    const seen = new Set();
    for (let p = node; p && !seen.has(p.id); p = state.tree.nodes[p.parentId]) {
      seen.add(p.id);
      state.collapsed.delete(p.parentId);
    }
  }
  renderTree();
  renderDetail();
  if (reveal) revealSelected();
}

function rememberSelection(viewedAt) {
  if (state.remember && state.project) {
    api('remember', { selection: current() ? target() : null, viewedAt }).catch(() => toast('未能保存浏览位置。'));
  }
}

// A slow first turn or edit can finish after a newer selection in this tab
// or another one. Preserve the order of actions, not of HTTP responses.
async function changeTree(route, args) {
  const viewedAt = viewTime();
  const workspacePath = state.project;
  const result = await api(route, args);
  if (viewedAt === lastAction && workspacePath === state.project) {
    if (panel) await panel.refresh({ workspacePath, nodeId: result.nodeId, treeId: result.treeId });
    else await refresh({ force: true, revealId: result.nodeId, viewedAt });
  }
  return result;
}

async function refresh({ force = false, revealId, expectedLaunchTreeId, opening, viewedAt, signal } = {}) {
  // A timer must not supersede a slow project open or an explicit reveal.
  if (!force && refreshing) return;
  refreshing = true;
  const token = ++generation;
  try {
    const { tree, agy, nativeForkAgents = [], lastNode } = await api('tree', { project: opening?.id ?? state.project }, signal);
    if (generation !== token || signal?.aborted || (viewedAt != null && viewedAt !== lastAction)) return;
    if (opening) showProject(opening);
    $('sync').className = 'ready';
    $('sync').textContent = '已同步';
    state.agy = agy;
    state.nativeForkAgents = nativeForkAgents;
    const version = `${tree?.treeId}-${tree?.revision}-${tree?.updatedAt}-${nativeForkAgents}`;
    if (stamp === version && !force) return;
    stamp = version;
    if (tree?.treeId !== state.tree?.treeId) {
      state.selected = '';
      state.collapsed.clear();
    }
    state.tree = tree;
    const validReveal = (!expectedLaunchTreeId || tree?.treeId === expectedLaunchTreeId) ? revealId : undefined;
    const requested = validReveal || (opening ? lastNode : undefined);
    const focus = tree?.nodes[requested] ? requested : undefined;
    select(focus || (tree?.nodes[state.selected] ? state.selected : tree?.rootIds[0] || ''), { reveal: !!focus });
    // Restoring a tab is a read. Only an explicit user action changes the last position.
    if (viewedAt != null) rememberSelection(viewedAt);
  } catch (e) {
    if (token !== generation) return;
    if (opening) throw e;
    $('sync').textContent = '同步失败';
    $('sync').className = 'offline';
    if (force) toast(e.message);
  } finally {
    if (token === generation) refreshing = false;
  }
}

async function loadProject(id, viewedAt, signal) {
  const item = state.projects.find(p => p.id === id);
  if (!item) throw new Error('找不到上次的项目，请重新选择。');
  await refresh({ force: true, opening: item, viewedAt, signal });
}

// Commit a project switch only after the server has validated and read it.
function showProject(item) {
  state.demo = false;
  closeConclude({ silent: true });
  $('project').textContent = item.name;
  $('path').textContent = $('path').title = item.path;
  document.title = item.name + ' · SessionTree';
  state.project = item.id;
  state.detailHidden = false;
  state.composing = false;
  $('new').disabled = $('refresh').disabled = false;
  state.tree = null;
  state.selected = '';
  stamp = '';
  $('draft').value = '';
  notice();
  state.collapsed.clear();
  clearFilters();
}

async function enterDemoMode(signal) {
  const { tree } = await api('demo', {}, signal);
  if (signal?.aborted) return;
  // A poll started in the previous project must not overwrite the preview.
  generation++;
  refreshing = false;
  state.demo = true;
  closeConclude({ silent: true });
  state.onboarding = true;
  state.project = '';
  state.detailHidden = false;
  state.composing = false;
  state.collapsed.clear();
  clearFilters();
  $('project').textContent = '示例课题（预览）';
  $('path').textContent = $('path').title = '示例沙盒（只读隔离）· 新建笔记课题或选择文件夹后自动切换';
  document.title = '示例课题 · SessionTree';
  $('sync').className = 'ready';
  $('sync').textContent = '示例预览';
  $('new').disabled = false;
  state.tree = tree;
  state.selected = '';
  stamp = '';
  select(tree?.rootIds[0] || '');
}

let submitDialog, activeDialog, doctorModalOpen = false;
function dialog(heading, fields, button, save, { danger = false, readOnly = false, wide = false } = {}) {
  const modal = $('modal');
  doctorModalOpen = wide;
  modal.classList.toggle('wide', wide);
  const project = state.project;
  // A cancelled project read must not switch tabs or close a newer editor.
  // Mutations already submitted to the server are never cancelled.
  activeDialog?.abort();
  const controller = new AbortController();
  activeDialog = controller;
  const { signal } = controller;
  modal.oncancel = event => {
    if ($('cancel').disabled) event.preventDefault();
    else { doctorModalOpen = false; controller.abort(); }
  };
  $('close').onclick = $('cancel').onclick = () => { doctorModalOpen = false; controller.abort(); modal.close(); };
  $('heading').textContent = heading;
  $('fields').innerHTML = fields;
  $('error').textContent = '';
  $('confirm').textContent = button;
  $('confirm').hidden = !button;
  $('confirm').disabled = false;
  $('close').disabled = $('cancel').disabled = false;
  $('fields').inert = false;
  $('cancel').textContent = button ? '取消' : '关闭';
  $('confirm').classList.toggle('danger', danger);
  submitDialog = async input => {
    if (signal.aborted || $('confirm').disabled) return;
    $('confirm').disabled = true;
    if (!readOnly) {
      $('fields').inert = $('close').disabled = $('cancel').disabled = true;
      $('confirm').textContent = '处理中…';
    }
    try {
      if (project !== state.project) throw new Error('项目已变更，请重新选择。');
      await save(input, signal);
      if (!signal.aborted) { modal.close(); controller.abort(); }
    } catch (err) {
      if (!signal.aborted) $('error').textContent = err.message;
    } finally {
      if (!signal.aborted) {
        $('confirm').disabled = $('fields').inert = $('close').disabled = $('cancel').disabled = false;
        $('confirm').textContent = button;
      }
    }
  };
  // Sandboxed Sidecar frames can block native form submission before onsubmit.
  const saveFields = () => {
    if (button && $('form').reportValidity()) return submitDialog(Object.fromEntries(new FormData($('form'))));
  };
  $('confirm').onclick = saveFields;
  $('form').onsubmit = e => { e.preventDefault(); return saveFields(); };
  $('form').onkeydown = e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!e.repeat) void saveFields();
    }
  };
  if (!modal.open) modal.showModal();
  return signal;
}

function editor(n) {
  const original = n && { ...target(), updatedAt: n.updatedAt };
  const conversationId = !n && panel?.unboundConversation;
  dialog(n ? '编辑问题' : '新建根问题', `
    <label>标题<input name="title" required maxlength="180" value="${esc(n?.title)}" placeholder="给问题一个简短标题"></label>
    <label>完整问题<textarea name="question" rows="3" maxlength="16000" placeholder="留空时使用标题">${esc(n?.question)}</textarea></label>
    ${n ? `<label>状态<select name="status">${Object.entries(labels).map(([key, label]) =>
      `<option value="${key}" ${n.status === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>结论或搁置原因<textarea name="conclusion" rows="3" maxlength="32000">${esc(n.conclusionSummary)}</textarea></label>
      <label>追加笔记<textarea name="note" rows="2" maxlength="8000"></textarea></label>` : ''}
    ${conversationId ? '<label class="node-only"><input type="checkbox" name="bindCurrent">绑定当前对话</label>' : ''}`,
  n ? '保存更改' : '创建根问题', async input => {
    if (!input.title.trim()) throw new Error('请填写标题。');
    input.question = input.question.trim() || input.title;
    if (input.bindCurrent) input.conversationId = conversationId;
    await changeTree(n ? 'edit' : 'root', { ...input, ...original });
  });
}

function projectButtons() {
  return state.projects.map(p =>
    `<button type="button" data-project="${esc(p.id)}" aria-pressed="${!state.demo && state.project === p.id}">
    ${icon(p.notebook ? 'file' : 'folder')}<span><span class="proj-title">${esc(p.name)}${p.notebook ? '<em class="proj-badge">笔记空间</em>' : ''}${p.hasTree === false ? ' · 未建树' : ''}</span><small>${esc(p.path)}</small></span></button>`).join('');
}

function openNotebookCreator(prefillQuestion = '') {
  if (panel) return;
  return dialog('新建科研笔记课题', `
    <p class="dialog-hint">免配代码目录，自动保存在 SessionTree 应用笔记空间，并直接创建根问题 <code>[1]</code>。</p>
    <label>课题名称<input name="title" required maxlength="180" placeholder="例如：长上下文推理注意力稀疏性边界"></label>
    <label>核心研究问题（可选）<textarea name="question" rows="3" maxlength="16000" placeholder="留空时默认使用课题名称作为根问题 [1]">${esc(prefillQuestion)}</textarea></label>`,
  '创建课题', async (input, signal) => {
    const cleanTitle = (input.title || '').trim();
    if (!cleanTitle) throw new Error('请填写课题名称。');
    const viewedAt = viewTime();
    const result = await api('notebooks/create', {
      title: cleanTitle,
      question: (input.question || '').trim() || undefined,
    }, signal);
    if (signal.aborted) return;
    state.projects = result.projects;
    const item = state.projects.find(p => p.id === result.id);
    if (!item) throw new Error('未能加载新建的笔记课题，请刷新页面。');
    await refresh({ force: true, opening: item, revealId: result.nodeId, viewedAt, signal });
  });
}

async function pickLocalFolder(triggerBtn) {
  if (panel || state.busy) return;
  if (triggerBtn) triggerBtn.disabled = true;
  const inModal = !!$('modal').open;
  if (inModal) $('error').textContent = '请在弹出的系统窗口中选择项目文件夹…';
  else toast('请在弹出的系统窗口中选择项目文件夹…');
  try {
    const viewedAt = viewTime();
    const result = await api('projects/pick-folder');
    if (result.status === 'cancelled') {
      if (inModal) $('error').textContent = '';
      return;
    }
    if (result.status === 'unsupported') {
      if (!inModal) await chooseProject(false);
      if ($('manual-path-wrap')) $('manual-path-wrap').open = true;
      $('error').textContent = result.reason || '当前环境不支持原生目录弹窗，请直接输入文件夹绝对路径。';
      $('manual-path')?.focus();
      return;
    }
    state.projects = result.projects;
    await loadProject(result.id, viewedAt);
    if ($('modal').open) $('modal').close();
  } catch (err) {
    if ($('modal').open) $('error').textContent = err.message;
    else toast(err.message);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function chooseProject(reload, pendingPath = '') {
  if (panel) {
    const projects = projectButtons() || '<p>请在 Antigravity 中打开项目，或从网页版添加本机项目。</p>';
    return dialog('切换项目', `<div id="projects" class="projects">${projects}</div>`, '',
      ({ project }) => panel.choose(project), { readOnly: true });
  }
  const signal = dialog('打开或新建课题', `
    <div class="picker-actions">
      <button type="button" class="primary" data-action="pick-folder">${icon('folder')}选择本地文件夹…</button>
      <button type="button" data-action="new-notebook">${icon('plus')}新建科研笔记课题…</button>
    </div>
    <button type="button" class="plain sm-btn" data-action="view-demo">查看示例课题</button>
    <div id="projects" class="projects">${projectButtons()}</div>
    <details id="manual-path-wrap" class="path-fallback">
      <summary>或手动输入文件夹路径（无桌面 / SSH 环境）</summary>
      <label>项目文件夹绝对路径<input id="manual-path" name="path" placeholder="输入项目文件夹的绝对路径"></label>
    </details>`, '打开路径',
  async ({ project, path, demo }, signal) => {
    const viewedAt = viewTime();
    if (demo) return enterDemoMode(signal);
    if (project) return loadProject(project, viewedAt, signal);
    const trimmed = (path || '').trim();
    if (!trimmed) {
      if ($('manual-path-wrap')) $('manual-path-wrap').open = true;
      $('manual-path')?.focus();
      throw new Error('请点击「选择本地文件夹…」，或展开输入文件夹的绝对路径。');
    }
    const result = await api('add-project', { path: trimmed }, signal);
    if (signal.aborted) return;
    state.projects = result.projects;
    await loadProject(result.id, viewedAt, signal);
  }, { readOnly: true });
  if (pendingPath) {
    $('manual-path-wrap').open = true;
    $('manual-path').value = pendingPath;
  }
  if (!reload) return;
  const list = $('projects');
  try {
    const { projects } = await api('projects', {}, signal);
    if (signal.aborted || list !== $('projects') || $('confirm').disabled) return;
    const previous = projectButtons();
    state.projects = projects;
    const buttons = projectButtons();
    if (buttons !== previous) list.innerHTML = buttons;
  } catch (err) {
    if (!signal.aborted && list === $('projects')) $('error').textContent = err.message;
  }
}
function renderDoctorDialogContent() {
  const report = state.doctor;
  if (!report) {
    return `<p class="dialog-hint">${state.doctorBusy ? '正在实时检测本机 Antigravity、Codex 与 Node.js 运行时状态…' : '未能获取客户端体检信息，请点击重新检测。'}</p>
      <div class="row buttons"><button type="button" class="sm-btn" data-action="doctor-refresh" ${state.doctorBusy ? 'disabled' : ''}>${icon('refresh')}重新检测</button></div>`;
  }
  const rt = report.runtime || {};
  const agy = report.agents.antigravity;
  const codex = report.agents.codex;
  const busy = state.doctorBusy || !!state.setupBusy;
  const setupTargets = [
    agy.actionLabel ? 'antigravity' : '',
    codex.cli.found && codex.actionLabel ? 'codex' : '',
  ].filter(Boolean);
  const rtTitle = !rt.available
    ? '未检测到可用 Node.js 20+ 运行时'
    : rt.source === 'bundled'
      ? `内置私有运行时 node.exe（v${rt.version}）`
      : `系统 Node.js 运行时（v${rt.version}）`;
  const checkRow = (ok, label, text) =>
    `<div class="doctor-check"><i class="doctor-dot ${ok ? 'ok' : 'warn'}"></i><b>${esc(label)}</b><span>${esc(text)}</span></div>`;
  const feedbackHtml = (key) => {
    const item = state.doctorFeedback[key];
    return item ? `<div class="doctor-feedback ${item.ok ? '' : 'err'}">${esc(item.message)}</div>` : '';
  };

  const agyBadge = agy.status === 'ready'
    ? '<span class="doctor-badge ok">在线就绪</span>'
    : agy.status === 'offline'
      ? '<span class="doctor-badge info">已安装 · 待启动</span>'
      : `<span class="doctor-badge warn">${esc(agy.actionLabel || '待处理')}</span>`;
  const agyBtnLabel = state.setupBusy === 'antigravity' || state.setupBusy === 'all'
    ? '配置中…'
    : (agy.actionLabel || '重新同步');

  const codexBadge = codex.status === 'ready'
    ? '<span class="doctor-badge ok">已就绪</span>'
    : `<span class="doctor-badge warn">${esc(!codex.cli.found ? '未安装 CLI' : codex.actionLabel || (codex.auth.state === 'logged_out' ? '待登录' : '待处理'))}</span>`;
  const codexBtnLabel = state.setupBusy === 'codex' || state.setupBusy === 'all'
    ? '配置中…'
    : (codex.actionLabel || (codex.canMigrateMarketplace ? '迁移至持久目录' : '重新验证'));

  return `
    <div class="doctor-runtime">
      <div class="doctor-runtime-info">
        <strong><i class="doctor-dot ${rt.available ? 'ok' : 'warn'}"></i>${esc(rtTitle)}</strong>
        <small>${esc(rt.detail || '')}</small>
      </div>
      <div class="doctor-runtime-actions">
        <button type="button" class="sm-btn" data-action="doctor-refresh" ${busy ? 'disabled' : ''}>${icon('refresh')}${state.doctorBusy ? '检测中…' : '重新体检'}</button>
        ${setupTargets.length ? `<button type="button" class="primary sm-btn" data-action="setup-all" ${busy || !rt.available ? 'disabled' : ''}>${state.setupBusy === 'all' ? '正在配置…' : '一键配置全部'}</button>` : ''}
      </div>
    </div>
    <div class="doctor-cards">
      <div class="doctor-card">
        <div class="doctor-head">
          <span class="agent-mark">${icon('antigravity')}</span>
          <strong>Antigravity</strong>
          ${agyBadge}
          <span class="spacer"></span>
          <button type="button" class="${agy.actionLabel ? 'primary ' : ''}sm-btn" data-setup="antigravity" ${busy || !rt.available ? 'disabled' : ''}>${esc(agyBtnLabel)}</button>
        </div>
        <p class="doctor-summary">${esc(agy.summary)}</p>
        <div class="doctor-checks">
          ${checkRow(agy.clientDetected, '客户端目录', agy.clientDetected ? `已检测（${agy.clientDir}）` : `未检测到默认目录（${agy.clientDir}）`)}
          ${checkRow(agy.installed && agy.filesComplete && agy.upToDate, '插件版本', !agy.installed ? `未安装（随包 v${agy.bundledVersion}）` : `已装 v${agy.installedVersion || '?'}${agy.upToDate ? '（最新）' : ` → 可升级至 v${agy.bundledVersion}`}`)}
          ${checkRow(agy.nodeBinding.valid, '运行时与 Hook', agy.nodeBinding.detail)}
          ${checkRow(agy.connection.connected, '本地连通性', agy.connection.detail)}
        </div>
        ${feedbackHtml('antigravity')}
      </div>
      <div class="doctor-card">
        <div class="doctor-head">
          <span class="agent-mark">${icon('codex')}</span>
          <strong>Codex</strong>
          ${codexBadge}
          <span class="spacer"></span>
          ${codex.cli.found ? `<button type="button" class="${codex.actionLabel ? 'primary ' : ''}sm-btn" data-setup="codex" ${busy || !rt.available ? 'disabled' : ''}>${esc(codexBtnLabel)}</button>` : ''}
        </div>
        <p class="doctor-summary">${esc(codex.summary)}</p>
        <div class="doctor-checks">
          ${checkRow(codex.cli.found, 'Codex CLI', codex.cli.detail)}
          ${checkRow(codex.auth.state === 'logged_in', '账号登录', codex.auth.detail)}
          ${checkRow(codex.plugin.installed && codex.plugin.enabled && codex.plugin.upToDate && codex.marketplace.state !== 'broken', '插件与托管源', codex.plugin.installed ? `${codex.plugin.enabled ? '已启用' : '未启用'} v${codex.plugin.installedVersion || '?'} · ${codex.marketplace.detail}` : codex.marketplace.detail)}
          ${checkRow(codex.nodeBinding.valid, 'MCP 与 Hook', codex.nodeBinding.detail)}
        </div>
        ${feedbackHtml('codex')}
      </div>
    </div>`;
}

function updateOpenDoctorModal() {
  if (!doctorModalOpen || !$('modal').open) return;
  $('fields').innerHTML = renderDoctorDialogContent();
  $('close').disabled = $('cancel').disabled = !!state.setupBusy;
}

async function refreshDoctor({ silent = false } = {}) {
  if (panel || state.doctorBusy) return;
  state.doctorBusy = true;
  renderDoctorPill();
  updateOpenDoctorModal();
  try {
    const report = await api('agents/doctor');
    state.doctor = report;
    if (report?.agents?.antigravity?.connection) {
      state.agy = !!report.agents.antigravity.connection.connected || state.agy;
    }
  } catch (err) {
    if (!silent) toast(err.message);
  } finally {
    state.doctorBusy = false;
    renderDoctorPill();
    updateOpenDoctorModal();
  }
}

function openDoctorCenter() {
  if (panel) return;
  state.doctorFeedback = {};
  dialog('客户端连接体检与插件配置', renderDoctorDialogContent(), '', async () => {}, { readOnly: true, wide: true });
  void refreshDoctor({ silent: true });
}

async function executeAgentSetup(targets, key) {
  if (panel || state.setupBusy || !targets.length) return;
  state.setupBusy = key;
  $('error').textContent = '';
  updateOpenDoctorModal();
  try {
    const res = await api('agents/setup', { targets, migrateMarketplace: true });
    state.doctor = res.doctor || state.doctor;
    if (res.results?.antigravity) state.doctorFeedback.antigravity = res.results.antigravity;
    if (res.results?.codex) state.doctorFeedback.codex = res.results.codex;
    if (state.doctor?.agents?.antigravity?.connection?.connected) state.agy = true;
    renderDoctorPill();
    toast(res.ok ? '客户端插件配置已更新' : '部分客户端配置未完成，请查看卡片说明');
  } catch (err) {
    if (doctorModalOpen && $('modal').open) $('error').textContent = err.message;
    else toast(err.message);
  } finally {
    state.setupBusy = '';
    updateOpenDoctorModal();
  }
}

$('workspace').onclick = () => chooseProject(true);
if ($('doctor')) $('doctor').onclick = () => openDoctorCenter();
if ($('open-web')) {
  $('open-web').onclick = async () => {
    if (!panel?.openWeb || state.webOpening || state.busy) return;
    state.webOpening = true;
    updateComposer();
    try {
      const res = await panel.openWeb({
        treeId: state.tree?.treeId || '',
        nodeId: state.selected || state.activeNodeId || '',
      });
      toast(res?.launched ? '已启动本地服务并在浏览器打开网页导图' : '已在浏览器打开网页导图');
    } catch (err) {
      toast(err.message);
    } finally {
      state.webOpening = false;
      updateComposer();
    }
  };
}
$('new').onclick = () => state.demo ? openNotebookCreator() : editor();
$('refresh').onclick = () => panel ? panel.refresh(null, true) : state.project ? refresh({ force: true }) : init();
$('open-md').onclick = () => panel?.openMarkdown();
$('search').oninput = renderTree;
if ($('collapse-conclude')) $('collapse-conclude').onclick = () => closeConclude();
if ($('conclude-draft')) {
  $('conclude-draft').oninput = () => {
    if (state.concluding) state.concludeDirty = true;
  };
  $('conclude-draft').onkeydown = e => {
    if (!e.isComposing && e.keyCode !== 229 && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!e.repeat) void submitConclude(false);
    }
  };
}
if ($('conclude')) {
  $('conclude').onsubmit = e => {
    e.preventDefault();
    return submitConclude(false);
  };
}
if ($('conclude-save')) {
  $('conclude-save').onclick = e => {
    e.preventDefault();
    return submitConclude(false);
  };
}
if ($('conclude-skip')) {
  $('conclude-skip').onclick = () => submitConclude(true);
}
function closeComposer() {
  if (!state.composing || state.busy) return;
  state.composing = false;
  updateComposer();
  renderTree();
  $('tree').querySelector('.selected [data-fork]')?.focus();
}
$('collapse-compose').onclick = closeComposer;

function saveDraft() {
  if (!state.composing || !current()) return;
  const key = draftKey();
  const value = $('draft').value;
  if (value) {
    drafts.set(key, {
      value, requestId: requestId(), agent: state.agent, nodeOnly: $('node-only').checked,
      source: drafts.get(key)?.source ?? sourceKey(current()),
    });
  } else drafts.delete(key);
  notice();
  updateComposer();
}
$('draft').oninput = $('node-only').onchange = saveDraft;
$('draft').onkeydown = e => {
  if (!e.isComposing && e.keyCode !== 229 && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (!e.repeat && !$('launch').disabled) $('launch').click();
  }
};
$('launch').onclick = $('compose').onsubmit = async e => {
  e.preventDefault();
  if (!state.composing || $('launch').disabled || !current()) return;
  if (state.demo) {
    return openNotebookCreator($('draft').value.trim());
  }
  const parent = draftKey();
  const draft = drafts.get(parent);
  if (!draft) return;
  if (draft.source !== sourceKey(current())) {
    return notice('父节点的当前对话已变更。请核对后重新选择 Agent 再发送。');
  }
  const agent = state.agent;
  state.busy = true;
  notice(`正在为 ${current().displayCode} 创建 ${names[agent]} 对话。` +
    (agent === 'codex' ? '收到首轮回复后打开对话，最多等 15 秒。' : '正在联系 SessionTree 面板…'));
  updateComposer();
  try {
    const result = await changeTree('branch', {
      ...target(), agent, question: draft.value, requestId: draft.requestId, expectedSource: draft.source,
      nodeOnly: !$('node-only-option').hidden && $('node-only').checked,
    });
    drafts.delete(parent);
    if (draftKey() === parent) {
      state.composing = false;
      $('draft').value = '';
      notice();
      renderTree();
    }
    navigation(result.navigation);
  } catch (err) {
    if (err.rejected) draft.requestId = requestId();
    const message = err.rejected ? err.message : '连接中断。请先刷新查看是否已创建，再用原问题重试。';
    if (draftKey() === parent && state.composing) notice(message);
    else toast(message);
  } finally {
    state.busy = false;
    updateComposer();
  }
};

// Opening an existing conversation never takes the "switch Agent" creation path.
async function visitConversation(button, agent, historySessionId, restore = false) {
  button.disabled = true;
  try {
    const send = restore ? changeTree : api;
    const result = await send(restore ? 'restore' : 'open', { ...target(), agent, historySessionId });
    navigation(result.navigation);
  } catch (err) { toast(err.message); }
  finally { button.disabled = false; }
}

document.addEventListener('click', async event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  const d = btn.dataset;
  if (d.action === 'choose') return $('workspace').click();
  if (d.action === 'open-doctor') return openDoctorCenter();
  if (d.action === 'doctor-refresh') return refreshDoctor();
  if (d.action === 'setup-all') {
    const agy = state.doctor?.agents?.antigravity;
    const codex = state.doctor?.agents?.codex;
    const targets = [
      agy?.actionLabel ? 'antigravity' : '',
      codex?.cli?.found && codex?.actionLabel ? 'codex' : '',
    ].filter(Boolean);
    return executeAgentSetup(targets.length ? targets : ['antigravity', 'codex'], 'all');
  }
  if (d.setup) return executeAgentSetup([d.setup], d.setup);
  if (d.action === 'pick-folder') return pickLocalFolder(btn);
  if (d.action === 'new-notebook') return openNotebookCreator();
  if (d.action === 'view-demo' && !panel) return submitDialog({ demo: true });
  if (d.action === 'dismiss-onboarding') {
    state.onboarding = false;
    preference('onboardingDismissed', '1');
    renderOnboarding();
    return;
  }
  if (d.action === 'guide-fork') {
    const targetId = current()?.id || state.tree?.rootIds?.[0];
    if (!targetId) return;
    state.detailHidden = false;
    select(targetId, { reveal: true, compose: true });
    $('draft').focus();
    $('compose').scrollIntoView({ block: 'nearest' });
    return;
  }
  if (d.project) return submitDialog({ project: d.project });
  if (d.agent) {
    const draft = drafts.get(draftKey());
    state.agent = state.selectedAgent = d.agent;
    if (draft && (draft.agent !== d.agent || draft.source !== sourceKey(current()))) {
      draft.source = sourceKey(current());
      saveDraft();
    }
    preference('agent', state.agent);
    const [msg, linkLabel] = agentNoticeFor(state.agent);
    notice(msg, linkLabel);
    return updateComposer();
  }
  if ('status' in d) { state.status = d.status; return renderTree(); }
  if (d.fold) {
    if (state.collapsed.has(d.fold)) state.collapsed.delete(d.fold);
    else state.collapsed.add(d.fold);
    return renderTree();
  }
  if (d.select || d.fork || d.jump) {
    const id = d.select || d.fork || d.jump;
    if (state.busy || !state.tree?.nodes[id] || (d.jump && event.detail > 1)) return;
    const reopen = d.jump || (d.select && event.detail === 2 && id === state.selected && !state.detailHidden);
    if (d.fork && id === state.selected && state.composing) return closeComposer();
    state.detailHidden = false;
    const viewedAt = viewTime();
    select(id, { reveal: btn.classList.contains('parent'), compose: !!d.fork });
    rememberSelection(viewedAt);
    if (d.fork) {
      revealSelected();
      $('draft').focus();
      $('compose').scrollIntoView({ block: 'nearest' });
    }
    if (reopen) {
      const agent = bound(current())[0];
      // Selecting the node replaced the original row. Disable its live button during navigation.
      if (agent) return visitConversation($('tree').querySelector('.selected [data-jump]') || btn, agent);
    }
    return;
  }
  if (d.action === 'clear') { clearFilters(); return renderTree(); }
  if (d.action === 'new') return state.demo ? openNotebookCreator() : editor();
  const n = current();
  if (!n) return;
  if (d.setStatus) {
    if (state.demo) {
      return toast('示例课题仅供交互预览，新建或打开真实课题后即可自由编辑。');
    }
    const nextStatus = d.setStatus;
    if (state.concluding === nextStatus) return closeConclude();
    if (nextStatus === n.status) return;
    if ((nextStatus === 'resolved' || nextStatus === 'parked') && !(n.conclusionSummary || '').trim()) {
      return openConclude(nextStatus);
    }
    return applyQuickStatus(nextStatus, n.conclusionSummary || '');
  }
  if (d.action === 'dismiss') {
    closeConclude({ silent: true });
    state.detailHidden = true;
    state.composing = false;
    updateComposer();
    $('inspector').hidden = true;
    renderTree();
    $('canvas').focus();
    return;
  }
  if (state.demo && (d.action === 'edit' || d.action === 'delete')) {
    return toast('示例课题仅供交互预览，新建或打开真实课题后即可自由编辑。');
  }
  if (state.demo && d.switch) {
    return openNotebookCreator(n.question !== n.title ? n.question : '');
  }
  if (state.demo && d.action === 'copy') {
    const preview = [
      `[${n.displayCode}] ${n.title}`,
      `研究问题：${n.question}`,
      n.contextSummary ? `背景与约束：${n.contextSummary}` : '',
      n.conclusionSummary ? `当前结论：${n.conclusionSummary}` : '',
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(preview);
      toast('已复制示例节点上下文');
    } catch {
      dialog('复制续接上下文', `<p>按 Ctrl+C 复制下方内容。</p><textarea id="manual-copy" rows="8" readonly>${esc(preview)}</textarea>`, '');
      $('manual-copy').select();
    }
    return;
  }
  if (panel && d.file) return panel.openWorkspaceFile(state.project, d.file);
  if (panel && (d.action === 'bind' || d.action === 'attach')) {
    const data = { ...target(), conversationId: panel.unboundConversation };
    if (!data.conversationId) return toast('当前对话已经绑定，请刷新。');
    const attach = d.action === 'attach';
    return dialog(attach ? '将当前对话挂为子问题' : '绑定当前对话',
      `<p>${attach ? '父问题' : '目标问题'} ${esc(n.displayCode)} · ${esc(n.title)}</p>` +
      (attach ? '<label>标题<input name="title" required maxlength="180" placeholder="给子问题一个简短标题"></label>' : ''),
      attach ? '挂为子问题' : '确认绑定', input => changeTree(d.action, { ...data, ...input }));
  }
  if (d.switch) {
    const data = { ...target(), agent: d.switch, requestId: requestId(), expectedSource: sourceKey(n) };
    const source = active(n);
    const agentName = names[d.switch];
    return dialog(source ? `用 ${agentName} 接手当前问题？` : `新建 ${agentName} 对话`,
      source ? `<p>将在 ${agentName} 中新建对话，默认带入当前对话的摘要和节点资料。原对话会保留在历史中，后续分叉将从新对话开始。</p>` +
        '<label class="node-only"><input name="nodeOnly" type="checkbox">仅用节点资料，不带入对话摘要</label>'
        : '<p>根据节点资料新建对话，保留节点编号与状态。</p>',
      source ? '确认接手' : '新建并打开', async input => {
        try {
          const result = await changeTree('switch', { ...data, nodeOnly: !!input.nodeOnly });
          navigation(result.navigation);
        } catch (error) {
          if (error.rejected) data.requestId = requestId();
          throw error;
        }
      });
  }
  if (d.action === 'edit') return editor(n);
  if (d.action === 'delete') {
    const data = { ...target(), revision: state.tree.revision, parentId: n.parentId };
    return dialog('删除问题', `<p>确定删除「${esc(n.title)}」及其所有子问题？操作无法撤销，原始对话会保留。</p>`,
      '确认删除', async () => {
        await changeTree('delete', data);
      }, { danger: true });
  }
  if (d.open || d.session) return visitConversation(btn, d.open || d.host, d.session, d.action === 'restore');
  if (d.action === 'copy') {
    try {
      let manual = '';
      if (panel) manual = await panel.copy(state.tree, n);
      else {
        const { text } = await api('replay', target());
        try { await navigator.clipboard.writeText(text); } catch { manual = text; }
      }
      if (manual) {
        dialog('复制续接上下文', `<p>按 Ctrl+C 复制下方内容。</p><textarea id="manual-copy" rows="8" readonly>${esc(manual)}</textarea>`, '');
        $('manual-copy').select();
        return;
      }
      toast('已复制续接上下文');
    } catch (err) { toast(err.message); }
  }
});

for (const view of ['map', 'list']) $(view).onclick = () => {
  state.map = view === 'map';
  preference('view', view);
  renderTree();
  revealSelected();
};
for (const [id, delta] of [['in', 0.1], ['out', -0.1], ['reset', 0]]) $(id).onclick = () => {
  state.zoom = delta ? Math.max(0.4, Math.min(2, state.zoom + delta)) : 1;
  $('tree').style.zoom = state.zoom;
  $('reset').textContent = Math.round(state.zoom * 100) + '%';
  revealSelected();
};
const canvas = $('canvas');
canvas.onpointerdown = e => {
  if (!state.map || e.target.closest('button') || e.pointerType !== 'mouse') return;
  canvas.setPointerCapture(e.pointerId);
  const { scrollLeft, scrollTop } = canvas;
  canvas.onpointermove = move => canvas.scrollTo(scrollLeft + e.clientX - move.clientX, scrollTop + e.clientY - move.clientY);
  canvas.onlostpointercapture = () => { canvas.onpointermove = null; };
};
document.onkeydown = e => {
  if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !$('modal').open &&
      e.target !== $('search') && !state.busy) {
    if (state.concluding) {
      e.preventDefault();
      return closeConclude();
    }
    if (state.composing) {
      e.preventDefault();
      return closeComposer();
    }
  }
  if (e.key === '/' && !$('modal').open && !e.target.matches('input,textarea')) {
    e.preventDefault();
    $('search').focus();
  }
};

function normWorkspacePath(raw) {
  const path = String(raw || '').trim();
  if (/^[a-z]:[\\/]/i.test(path)) return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return path.replace(/\/+$/, '') || path;
}

function readSearchParam(raw, key) {
  if (typeof URLSearchParams === 'function') {
    return (new URLSearchParams(raw).get(key) || '').trim();
  }
  for (const part of raw.replace(/^\?/, '').split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, ' '));
    if (k === key) {
      return decodeURIComponent((eq < 0 ? '' : part.slice(eq + 1)).replace(/\+/g, ' ')).trim();
    }
  }
  return '';
}

function consumeLaunchParams() {
  const raw = globalThis.location?.search;
  if (!raw) return null;
  const openWorkspace = readSearchParam(raw, 'openWorkspace');
  const treeId = readSearchParam(raw, 'treeId');
  const nodeId = readSearchParam(raw, 'nodeId');
  if (!openWorkspace && !treeId && !nodeId) return null;
  try {
    const pathname = globalThis.location?.pathname || '/';
    const hash = globalThis.location?.hash || '';
    globalThis.history?.replaceState?.(null, '', pathname + hash);
  } catch { /* ignore when history API is unavailable */ }
  return { openWorkspace, treeId, nodeId };
}

async function init() {
  const launchTarget = consumeLaunchParams();
  $('workspace').disabled = $('new').disabled = $('refresh').disabled = true;
  let problem = '';
  let pendingPath = '';
  try {
    const { projects, remember, lastProject } = await api('projects');
    state.projects = projects;
    state.remember = remember;
    let item;
    if (launchTarget?.openWorkspace) {
      // A link can select a workspace registered by the launcher, never register one.
      const targetNorm = normWorkspacePath(launchTarget.openWorkspace);
      item = state.projects.find(p => normWorkspacePath(p.path) === targetNorm);
      if (!item) {
        pendingPath = launchTarget.openWorkspace;
        problem = '链接中的文件夹尚未添加。请核对路径后点击「打开路径」，或取消。';
      }
    } else {
      const first = remember ? lastProject : state.projects[0]?.id;
      if (first) {
        item = state.projects.find(p => p.id === first);
        if (!item) throw new Error('找不到上次的项目，请重新选择。');
      }
    }
    if (item) {
      await refresh({
        force: true,
        opening: item,
        revealId: launchTarget?.nodeId || undefined,
        expectedLaunchTreeId: launchTarget?.treeId || undefined,
      });
    } else if (!pendingPath && !state.projects.length) await enterDemoMode();
    else {
      $('sync').className = 'ready';
      $('sync').textContent = '已连接';
    }
  } catch (err) {
    $('sync').textContent = '同步失败';
    $('sync').className = 'offline';
    problem = '无法恢复项目，请重新选择。' + err.message;
  }
  $('workspace').disabled = $('refresh').disabled = false;
  if (!state.project && !state.demo) {
    renderTree();
    chooseProject(false, pendingPath);
    $('error').textContent = problem;
  }
  renderDoctorPill();
  void refreshDoctor({ silent: true });
}
function renderPanel(snap, revealId) {
  state.projects = (snap.knownWorkspaces || []).map(item => ({ ...item, id: item.path }));
  const workspace = snap.workspacePath || '';
  if (state.project !== workspace) {
    showProject({ id: workspace, name: snap.workspaceName || '选择项目', path: workspace });
  }
  $('sync').className = 'ready';
  $('sync').textContent = '已同步';
  $('new').disabled = !workspace || state.busy;
  if ($('open-web')) $('open-web').hidden = !panel.openWeb;
  $('open-md').hidden = !panel.markdownUri;
  $('tree-name').textContent = snap.tree?.title || '';
  $('tree-name').hidden = !snap.tree?.title;
  if (state.tree?.treeId !== snap.tree?.treeId) {
    state.selected = '';
    state.collapsed.clear();
  }
  state.tree = snap.tree;
  state.activeNodeId = snap.activeNodeId || '';
  state.agy = snap.endpointAvailable !== false;
  state.nativeForkAgents = agents;
  const reveal = state.tree?.nodes[revealId];
  const selected = current() || state.tree?.nodes[state.activeNodeId];
  select(reveal?.id || selected?.id || state.tree?.rootIds[0] || '', { reveal: !!reveal });
}

if (panel) {
  panel.start({
    render: renderPanel, toast,
    failed(error) {
      $('sync').className = 'offline';
      $('sync').textContent = '同步失败';
      toast(error.message);
    },
  });
} else {
  init();
  setInterval(() => { if (!document.hidden && !state.busy && state.project) refresh(); }, 2200);
}
