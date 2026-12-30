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
  map: preference('view') === 'map', zoom: 1, busy: false, agy: false, remember: false,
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
let stamp = '', generation = 0, refreshing = false, toastTimer;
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

function notice(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function navigation(result) {
  if (result?.message) toast(result.message);
}

function updateComposer() {
  const node = current();
  $('compose').hidden = !state.composing;
  $('collapse-compose').disabled = state.busy;
  const fork = node && bound(node).includes(state.agent);
  // A running server can serve newly built assets before its own restart.
  const unsupported = fork && !state.nativeForkAgents.includes(state.agent);
  const cross = !!node && !!active(node) && !fork;
  $('node-only-option').hidden = !cross;
  $('node-only').disabled = state.busy;
  $('branch-mode').textContent = fork ? '原生 Fork，继承父对话历史'
    : cross && !$('node-only').checked ? '压缩当前对话，在目标 Agent 新建对话' : '新建对话，带入节点资料';
  $('launch').disabled = !state.composing || state.busy || !node || unsupported || !$('draft').value.trim();
  $('launch-title').textContent = unsupported ? '请更新并重启网页服务以使用 Fork'
    : state.busy ? '正在创建对话…' : '创建并打开';
  $('draft').disabled = state.busy;
  for (const el of document.querySelectorAll('[data-agent]')) {
    el.setAttribute('aria-pressed', String(el.dataset.agent === state.agent));
    el.disabled = state.busy;
  }
  $('workspace').disabled = $('refresh').disabled = state.busy;
  $('new').disabled = state.busy || !state.project;
  $('detail').inert = $('tree').inert = state.busy;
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

function renderTree() {
  if (!state.project) {
    $('filters').innerHTML = '';
    $('canvas').classList.toggle('map', false);
    $('zoom').hidden = $('inspector').hidden = true;
    $('tree').innerHTML = `<div class="empty">${icon('folder')}<h2>打开一个项目</h2>
      <p>${panel ? '选择已有项目，或在 Antigravity 打开一个项目。' : '选择已有项目，或输入本机项目文件夹的绝对路径。'}</p>
      <button class="primary" data-action="choose">选择项目</button></div>`;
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
// Polling the same node preserves an open composer. Only an explicit fork opens a new one.
function select(id, { reveal = false, compose = state.composing && id === state.selected } = {}) {
  const node = state.tree?.nodes[id];
  state.composing = !!node && compose;
  const changed = state.selected !== id;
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

async function refresh({ force = false, revealId, opening, viewedAt, signal } = {}) {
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
    const requested = revealId || (opening ? lastNode : undefined);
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

let submitDialog;
function dialog(heading, fields, button, save, { danger = false, readOnly = false } = {}) {
  const modal = $('modal');
  const project = state.project;
  // A cancelled project read must not switch tabs or close a newer editor.
  // Mutations already submitted to the server are never cancelled.
  const controller = new AbortController();
  const { signal } = controller;
  modal.oncancel = event => {
    if ($('cancel').disabled) event.preventDefault();
    else controller.abort();
  };
  $('close').onclick = $('cancel').onclick = () => { controller.abort(); modal.close(); };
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
  modal.showModal();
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
    `<button type="button" data-project="${esc(p.id)}" aria-pressed="${state.project === p.id}">
    ${icon('folder')}<span>${esc(p.name)}${p.hasTree === false ? ' · 未建树' : ''}<small>${esc(p.path)}</small></span></button>`).join('');
}

async function chooseProject(reload) {
  if (panel) {
    const projects = projectButtons() || '<p>请在 Antigravity 中打开项目，或从网页版添加本机项目。</p>';
    return dialog('切换项目', `<div id="projects" class="projects">${projects}</div>`, '',
      ({ project }) => panel.choose(project), { readOnly: true });
  }
  const signal = dialog('切换项目', `<div id="projects" class="projects">${projectButtons()}</div>
    <label>打开本地项目<input required name="path" placeholder="输入项目文件夹的绝对路径"></label>`, '打开项目',
  async ({ project, path }, signal) => {
    const viewedAt = viewTime();
    if (project) return loadProject(project, viewedAt, signal);
    const result = await api('add-project', { path }, signal);
    if (signal.aborted) return;
    state.projects = result.projects;
    await loadProject(result.id, viewedAt, signal);
  }, { readOnly: true });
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
$('workspace').onclick = () => chooseProject(true);
$('new').onclick = () => editor();
$('refresh').onclick = () => panel ? panel.refresh(null, true) : state.project ? refresh({ force: true }) : init();
$('open-md').onclick = () => panel?.openMarkdown();
$('search').oninput = renderTree;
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
  if (d.project) return submitDialog({ project: d.project });
  if (d.agent) {
    const draft = drafts.get(draftKey());
    state.agent = state.selectedAgent = d.agent;
    if (draft && (draft.agent !== d.agent || draft.source !== sourceKey(current()))) {
      draft.source = sourceKey(current());
      saveDraft();
    }
    preference('agent', state.agent);
    notice(!state.agy && state.agent === 'antigravity' ? '暂未连接到 Antigravity，请检查插件。' : '');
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
  if (d.action === 'new') return editor();
  const n = current();
  if (!n) return;
  if (d.action === 'dismiss') {
    state.detailHidden = true;
    state.composing = false;
    updateComposer();
    $('inspector').hidden = true;
    renderTree();
    $('canvas').focus();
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
  if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !$('modal').open && state.composing &&
      e.target !== $('search') && !state.busy) {
    e.preventDefault();
    return closeComposer();
  }
  if (e.key === '/' && !$('modal').open && !e.target.matches('input,textarea')) {
    e.preventDefault();
    $('search').focus();
  }
};
async function init() {
  $('workspace').disabled = $('new').disabled = $('refresh').disabled = true;
  let problem = '';
  try {
    const { projects, remember, lastProject } = await api('projects');
    state.projects = projects;
    state.remember = remember;
    const first = remember ? lastProject : projects[0]?.id;
    if (first) await loadProject(first);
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
  if (!state.project) {
    renderTree();
    chooseProject(false);
    $('error').textContent = problem;
  }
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
