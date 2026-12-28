'use strict';

const $ = (id) => document.getElementById(id);
const icon = (name) => `<svg aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const esc = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const labels = { active: '进行中', resolved: '已解决', parked: '已搁置' };
const names = { codex: 'Codex', antigravity: 'Antigravity' };
const agents = Object.keys(names);
document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon); });
const state = {
  projects: [], project: '', tree: null, selected: '', collapsed: new Set(), status: '', nativeForkAgents: [],
  agent: localStorage.getItem('agent') === 'antigravity' ? 'antigravity' : 'codex',
  map: localStorage.getItem('view') === 'map', zoom: 1, busy: false, agy: false,
};
const drafts = new Map();
const draftKey = () => [state.project, state.tree?.treeId, state.selected].join('/');
const current = () => state.tree?.nodes[state.selected];
const target = () => ({ treeId: state.tree.treeId, nodeId: state.selected });
const active = (node) => node.sessions.find(s => s.status === 'active');
const sourceKey = node => {
  const s = active(node);
  return s ? s.agentType + ':' + s.sessionId : '';
};
const bound = (node) => agents.filter(a => active(node)?.agentType === a);
const status = (n) => `<span class="status ${n.status}">${icon(n.status)}${labels[n.status]}</span>`;
const action = (key, title, glyph) => `<button type="button" class="plain square" data-action="${key}" aria-label="${title}" title="${title}">${icon(glyph)}</button>`;
let stamp = '', generation = 0, toastTimer;

async function api(route, args = {}) {
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' },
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
  if (result.status === 'accepted') {
    notice();
    toast(result.message);
  } else notice(result.message);
}

function updateComposer() {
  const node = current();
  const fork = node && bound(node).includes(state.agent);
  // A running server can serve newly built assets before its own restart.
  const unsupported = fork && !state.nativeForkAgents.includes(state.agent);
  const cross = !!node && !!active(node) && !fork;
  $('node-only-option').hidden = !cross;
  $('node-only').disabled = state.busy;
  $('branch-mode').textContent = fork ? '原生 Fork，继承父对话历史'
    : cross && !$('node-only').checked ? '压缩当前对话，在目标 Agent 新建对话' : '新建对话，带入节点资料';
  $('launch').disabled = state.busy || !node || unsupported || !$('draft').value.trim();
  $('launch-title').textContent = unsupported ? '请更新并重启网页服务以使用 Fork'
    : state.busy ? '正在创建对话…' : '创建并切换';
  $('draft').disabled = state.busy;
  for (const el of document.querySelectorAll('[data-agent]')) {
    el.setAttribute('aria-pressed', String(el.dataset.agent === state.agent));
    el.disabled = state.busy;
  }
  $('workspace').disabled = $('new').disabled = $('refresh').disabled = state.busy;
  $('detail').inert = $('tree').inert = state.busy;
}

function renderDetail() {
  const n = current();
  $('inspector').hidden = !n;
  if (!n) return;
  const parent = state.tree.nodes[n.parentId];
  const block = (title, value) => value ? `<section><h3>${title}</h3><p>${esc(value)}</p></section>` : '';
  const open = bound(n).map(agent =>
    `<button data-open="${agent}" title="在 ${names[agent]} 中打开对话">${icon(agent)}打开 ${names[agent]}${icon('open')}</button>`).join('');
  const binding = active(n);
  const history = n.sessions.filter(s => s.status === 'historical').reverse();
  const historyHtml = history.map(s => {
    const name = names[s.agentType];
    const attrs = `data-host="${esc(s.agentType)}" data-session="${esc(s.sessionId)}"`;
    return `<div class="session-row"><span title="${esc(s.sessionId)}">${esc(name || s.agentType)} · ${esc(new Date(s.boundAt).toLocaleString())}</span>
      ${name ? `<button data-action="history" ${attrs}>查看</button><button data-action="restore" ${attrs}>恢复为当前</button>` : ''}</div>`;
  }).join('');
  const switchHtml = agents.filter(agent => agent !== binding?.agentType).map(agent =>
    `<button data-switch="${agent}">${binding ? '切换到 ' : '用 '}${names[agent]}${binding ? ' 续接' : ' 新建对话'}</button>`).join('');
  $('detail').innerHTML = `
    <div class="row actions"><code>${esc(n.displayCode)}</code>${status(n)}<span class="spacer"></span>
    ${action('copy', '复制续接上下文', 'copy')}${action('edit', '编辑问题', 'edit')}${action('delete', '删除问题', 'delete')}</div>
    ${parent ? `<button class="parent plain" data-select="${esc(parent.id)}">↑ 返回 ${esc(parent.displayCode)} · ${esc(parent.title)}</button>` : ''}
    <h2>${esc(n.title)}</h2>
    ${n.question !== n.title ? `<p>${esc(n.question)}</p>` : ''}
    <div class="row links">${open}${switchHtml}</div>
    ${history.length ? `<details><summary>历史对话 · ${history.length}</summary>${historyHtml}</details>` : ''}
    ${block(n.status === 'parked' ? '搁置原因' : '结论', n.conclusionSummary)}
    ${n.contextSummary ? `<details><summary>背景与约束</summary><p>${esc(n.contextSummary)}</p></details>` : ''}
    ${block('讨论笔记', n.notes.join('\n'))}
    ${block('关联文件', n.references.map(r => r.path).join('\n'))}`;
  $('parent').textContent = '父节点 ' + n.displayCode;
  updateComposer();
}

function renderTree() {
  const t = state.tree;
  const nodes = Object.values(t?.nodes || {});
  const query = $('search').value.trim().toLowerCase();
  const filtering = !!(state.status || query);
  const visible = new Set();
  for (const n of nodes) {
    if (state.status && n.status !== state.status) continue;
    if (query && ![n.title, n.question, n.displayCode, n.conclusionSummary, ...n.notes]
      .some(x => x.toLowerCase().includes(query))) continue;
    for (let p = n; p && !visible.has(p.id); p = t.nodes[p.parentId]) visible.add(p.id);
  }
  $('filters').innerHTML = ['', ...Object.keys(labels)].map(key => {
    const count = key ? nodes.filter(n => n.status === key).length : nodes.length;
    return `<button data-status="${key}" aria-pressed="${state.status === key}">${key ? icon(key) : ''}${labels[key] || '全部'} <span>${count}</span></button>`;
  }).join('');
  const map = state.map && nodes.length > 0;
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
    const info = n.conclusionSummary || (n.question === n.title ? '' : n.question);
    const agentIcons = bound(n).map(a => `<span title="${names[a]}">${icon(a)}</span>`).join('');
    return `<li>
      <div class="node ${state.selected === id ? 'selected' : ''}">
        ${hasChildren && !filtering ? `<button data-fold="${esc(id)}" class="plain fold" aria-label="${folded ? '展开' : '折叠'}子树">${icon(folded ? 'right' : 'down')}</button>` : '<i class="fold"></i>'}
        <button data-select="${esc(id)}" class="node-main" aria-current="${state.selected === id}" title="${esc(n.title)}">
          <span class="mark ${n.status}" title="${labels[n.status]}">${icon(n.status)}</span>
          <code>${esc(n.displayCode)}</code><span class="node-text"><strong>${esc(n.title)}</strong>${info ? `<small>${esc(info)}</small>` : ''}</span>
          <span class="bindings">${agentIcons}</span>
        </button>
        <button data-fork="${esc(id)}" class="plain square quick" title="从这里分叉" aria-label="从 ${esc(n.displayCode)} 分叉">${icon('branch')}</button>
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
function select(id, reveal = false) {
  const node = state.tree?.nodes[id];
  const changed = state.selected !== id;
  if (changed) {
    state.selected = node ? id : '';
    $('node-only').checked = false;
    $('draft').value = drafts.get(draftKey())?.value || '';
    $('detail').scrollTop = 0;
    notice();
  }
  if (reveal && node) {
    clearFilters();
    const seen = new Set();
    for (let p = node; p && !seen.has(p.id); p = state.tree.nodes[p.parentId]) {
      seen.add(p.id);
      state.collapsed.delete(p.parentId);
    }
  }
  renderTree();
  renderDetail();
  if (reveal) $('tree').querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

async function refresh(force = false, revealId) {
  const token = ++generation;
  try {
    const { tree, agy, nativeForkAgents = [] } = await api('tree');
    if (generation !== token) return;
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
    select(revealId || (tree?.nodes[state.selected] ? state.selected : tree?.rootIds[0] || ''), !!revealId);
  } catch (e) {
    if (token !== generation) return;
    $('sync').textContent = '同步失败';
    $('sync').className = 'offline';
    if (force) toast(e.message);
  }
}

async function loadProject(id) {
  const item = state.projects.find(p => p.id === id);
  if (!item) return;
  $('project').textContent = item.name;
  $('path').textContent = $('path').title = item.path;
  document.title = item.name + ' · SessionTree';
  state.project = id;
  state.tree = null;
  state.selected = '';
  stamp = '';
  $('draft').value = '';
  notice();
  state.collapsed.clear();
  clearFilters();
  select('');
  await refresh(true);
}

function dialog(heading, fields, button, save, danger = false) {
  const modal = $('modal');
  $('heading').textContent = heading;
  $('fields').innerHTML = fields;
  $('error').textContent = '';
  $('confirm').textContent = button;
  $('confirm').classList.toggle('danger', danger);
  $('form').onsubmit = async e => {
    e.preventDefault();
    if ($('confirm').disabled) return;
    $('confirm').disabled = true;
    try {
      await save(Object.fromEntries(new FormData(e.currentTarget)));
      modal.close();
    } catch (err) { $('error').textContent = err.message; }
    finally { $('confirm').disabled = false; }
  };
  modal.showModal();
}

function editor(n) {
  const original = n && { ...target(), updatedAt: n.updatedAt };
  dialog(n ? '编辑问题' : '新建根问题', `
    <label>标题<input name="title" required maxlength="180" value="${esc(n?.title)}" placeholder="给问题一个简短标题"></label>
    <label>完整问题<textarea name="question" rows="3" maxlength="16000" placeholder="留空时使用标题">${esc(n?.question)}</textarea></label>
    ${n ? `<label>状态<select name="status">${Object.entries(labels).map(([key, label]) =>
      `<option value="${key}" ${n.status === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>结论或搁置原因<textarea name="conclusion" rows="3" maxlength="32000">${esc(n.conclusionSummary)}</textarea></label>
      <label>追加笔记<textarea name="note" rows="2" maxlength="8000"></textarea></label>` : ''}`,
  n ? '保存更改' : '创建根问题', async input => {
    if (!input.title.trim()) throw new Error('请填写标题。');
    input.question = input.question.trim() || input.title;
    const result = await api(n ? 'edit' : 'root', { ...input, ...original });
    await refresh(true, result.nodeId);
  });
}

$('workspace').onclick = () => {
  dialog('切换项目', `<div class="projects">${state.projects.map(p =>
    `<button type="button" data-project="${p.id}" aria-pressed="${state.project === p.id}">
    ${icon('folder')}<span>${esc(p.name)}<small>${esc(p.path)}</small></span></button>`).join('')}</div>
    <label>打开本地项目<input required name="path" placeholder="输入项目文件夹的绝对路径"></label>`, '打开项目',
  async input => {
    const result = await api('add-project', input);
    state.projects = result.projects;
    await loadProject(result.id);
  });
};
$('close').onclick = $('cancel').onclick = () => $('modal').close();
$('new').onclick = () => editor();
$('refresh').onclick = () => refresh(true);
$('search').oninput = renderTree;
$('draft').oninput = () => {
  drafts.set(draftKey(), { value: $('draft').value, requestId: crypto.randomUUID() });
  notice();
  updateComposer();
};
$('node-only').onchange = () => {
  if (drafts.has(draftKey())) drafts.get(draftKey()).requestId = crypto.randomUUID();
  updateComposer();
};
$('draft').onkeydown = e => {
  if (!e.isComposing && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (!$('launch').disabled) $('compose').requestSubmit();
  }
};
$('compose').onsubmit = async e => {
  e.preventDefault();
  if ($('launch').disabled || !current()) return;
  const parent = draftKey();
  const draft = drafts.get(parent);
  if (!draft) return;
  const agent = state.agent;
  state.busy = true;
  notice(`正在为 ${current().displayCode} 创建 ${names[agent]} 对话。` +
    (agent === 'codex' ? '发送后等待首轮回复再切换，最多等 15 秒。' : '正在联系 SessionTree 面板…'));
  updateComposer();
  try {
    const result = await api('branch', {
      ...target(), agent, question: draft.value, requestId: draft.requestId, expectedSource: sourceKey(current()),
      nodeOnly: !$('node-only-option').hidden && $('node-only').checked,
    });
    drafts.delete(parent);
    $('draft').value = '';
    await refresh(true, result.nodeId);
    navigation(result.navigation);
  } catch (err) {
    if (err.rejected) draft.requestId = crypto.randomUUID();
    notice(err.rejected ? err.message : '连接中断。请先刷新查看是否已创建，再用原问题重试。');
  } finally {
    state.busy = false;
    updateComposer();
  }
};
document.addEventListener('click', async event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  const d = btn.dataset;
  if (d.project) { $('modal').close(); return loadProject(d.project); }
  if (d.agent) {
    if (d.agent !== state.agent && drafts.has(draftKey())) drafts.get(draftKey()).requestId = crypto.randomUUID();
    localStorage.setItem('agent', state.agent = d.agent);
    notice(!state.agy && state.agent === 'antigravity' ? '暂未连接到 Antigravity，请检查插件。' : '');
    return updateComposer();
  }
  if ('status' in d) { state.status = d.status; return renderTree(); }
  if (d.fold) {
    if (state.collapsed.has(d.fold)) state.collapsed.delete(d.fold);
    else state.collapsed.add(d.fold);
    return renderTree();
  }
  if (d.select || d.fork) {
    select(d.select || d.fork, btn.classList.contains('parent'));
    if (d.fork) $('draft').focus();
    return;
  }
  if (d.action === 'clear') { clearFilters(); return renderTree(); }
  if (d.action === 'new') return editor();
  const n = current();
  if (!n) return;
  if (d.switch) {
    const data = { ...target(), agent: d.switch, requestId: crypto.randomUUID(), expectedSource: sourceKey(n) };
    const source = active(n);
    return dialog((source ? '切换到 ' : '新建 ') + names[d.switch] + ' 对话',
      source ? '<p>将当前对话压缩后在同一节点续接。原对话保留在历史中。</p>' +
        '<label class="node-only"><input name="nodeOnly" type="checkbox">仅用节点资料</label>'
        : '<p>根据节点资料新建对话，保留节点编号与状态。</p>',
      '创建并切换', async input => {
        try {
          const result = await api('switch', { ...data, nodeOnly: !!input.nodeOnly });
          await refresh(true, result.nodeId);
          navigation(result.navigation);
        } catch (error) {
          if (error.rejected) data.requestId = crypto.randomUUID();
          throw error;
        }
      });
  }
  if (d.action === 'edit') return editor(n);
  if (d.action === 'delete') {
    const data = { ...target(), revision: state.tree.revision };
    return dialog('删除问题', `<p>确定删除「${esc(n.title)}」及其所有子问题？操作无法撤销，原始对话会保留。</p>`,
      '确认删除', async () => {
        const result = await api('delete', data);
        await refresh(true, result.nodeId);
      }, true);
  }
  try {
    if (d.action === 'copy') {
      const { text } = await api('replay', target());
      await navigator.clipboard.writeText(text);
      toast('已复制续接上下文');
    }
    if (d.open || d.session) {
      btn.disabled = true;
      const restore = d.action === 'restore';
      const result = await api(restore ? 'restore' : 'open', {
        ...target(), agent: d.open || d.host, historySessionId: d.session,
      });
      if (restore) await refresh(true, result.nodeId);
      navigation(result.navigation);
    }
  } catch (err) { toast(err.message); }
  finally { if (d.open || d.session) btn.disabled = false; }
});

for (const view of ['map', 'list']) $(view).onclick = () => {
  state.map = view === 'map';
  localStorage.setItem('view', view);
  renderTree();
  $('tree').querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};
for (const [id, delta] of [['in', 0.1], ['out', -0.1], ['reset', 0]]) $(id).onclick = () => {
  state.zoom = delta ? Math.max(0.4, Math.min(2, state.zoom + delta)) : 1;
  $('tree').style.zoom = state.zoom;
  $('reset').textContent = Math.round(state.zoom * 100) + '%';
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
  if (e.key === '/' && !$('modal').open && !e.target.matches('input,textarea')) {
    e.preventDefault();
    $('search').focus();
  }
};
async function init() {
  state.projects = (await api('projects')).projects;
  await loadProject(state.projects[0]?.id);
  setInterval(() => { if (!document.hidden && !state.busy && state.project) refresh(); }, 2200);
}
init().catch(err => toast(err.message));
