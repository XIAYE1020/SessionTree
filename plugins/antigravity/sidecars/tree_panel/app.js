(() => {
  const $ = (id) => document.getElementById(id);

  // Sync light/dark theme from Antigravity host tokens written onto :root
  function syncTheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

  const sidecarFetch = (path, init) => {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    return f(path, init);
  };

  const rawSearch =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    location.search;
  const searchParams = new URLSearchParams(rawSearch);

  const currentConversationId = () =>
    window.sidecar?.conversationId ||
    searchParams.get('conversationId') ||
    state.snap?.conversationId ||
    '';
  const isEmbeddedInHostFrame = () => Boolean(window.parent && window.parent !== window);
  const canToggleConversation = () =>
    typeof window.sidecar?.ui?.toggleConversation === 'function' || isEmbeddedInHostFrame();

  async function readHostWorkspaceUris() {
    try {
      if (typeof window.sidecar?.getWorkspaceUris === 'function') {
        const res = await window.sidecar.getWorkspaceUris();
        if (Array.isArray(res)) return res.filter((u) => typeof u === 'string' && u.trim());
      }
    } catch {
      // ignore if unavailable
    }
    return [];
  }

  const state = {
    etag: '',
    uiBuildHash: '',
    selectedWorkspace: '',
    snap: null,
    selectedNodeId: '',
    collapsed: new Set(),
    statusFilter: 'all', // 'all' | 'active' | 'resolved' | 'parked' | 'deleted'
    searchQuery: '',
    editingConclusion: false,
    addingBranchChild: false,
    manualCopyText: '',
    confirmDeleteNodeId: '',
    busyAction: false,
  };

  /**
   * Copies text reliably inside Antigravity's cross-origin Sidecar iframe, where
   * Permissions-Policy omits `clipboard-write` and blocks `navigator.clipboard.writeText`
   * (crbug.com/414348233). Running `document.execCommand('copy')` synchronously during
   * the user's click gesture works without `clipboard-write` policy grants.
   */
  async function copyTextToClipboard(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) return true;
    } catch {
      // fall through to async Clipboard API when standalone
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // blocked by iframe Permissions-Policy
    }
    return false;
  }

  function buildReplayPromptFromTree(tree, node) {
    const ancestors = [];
    const visited = new Set();
    let curr = node;
    while (curr && curr.parentId && !visited.has(curr.parentId)) {
      visited.add(curr.parentId);
      const parent = tree.nodes[curr.parentId];
      if (!parent) break;
      ancestors.unshift(parent);
      curr = parent;
    }

    const children = (node.childIds || [])
      .map((id) => tree.nodes[id])
      .filter(Boolean);

    const lines = [];
    lines.push(`# 续接科研问题节点：[${node.displayCode}] ${node.title}`);
    lines.push('');
    lines.push(`- **所属课题树**：${tree.title}（节点当前状态：\`${node.status}\`）`);
    if (ancestors.length > 0) {
      const breadcrumb = [...ancestors, node]
        .map((n) => `[${n.displayCode}] ${n.title}`)
        .join(' → ');
      lines.push(`- **问题脉络**：${breadcrumb}`);
    }
    lines.push('');
    lines.push('## 核心问题');
    lines.push(node.question);
    lines.push('');

    if (node.contextSummary) {
      lines.push('## 背景与约束摘要');
      lines.push(node.contextSummary);
      lines.push('');
    }
    if (node.notes && node.notes.length > 0) {
      lines.push('## 既有讨论要点记录');
      for (const note of node.notes) {
        lines.push(`- ${note}`);
      }
      lines.push('');
    }
    if (node.conclusionSummary) {
      lines.push('## 当前已记录的结论 / 搁置说明');
      lines.push(node.conclusionSummary);
      lines.push('');
    }
    if (children.length > 0) {
      lines.push('## 下属子问题进展与结论');
      for (const child of children) {
        const icon =
          child.status === 'resolved'
            ? '🟢 已解决'
            : child.status === 'parked'
              ? '🟡 已搁置'
              : '🔵 进行中';
        const summary = child.conclusionSummary
          ? ` — 结论：${child.conclusionSummary}`
          : ' — （尚无定论）';
        lines.push(`- **[${child.displayCode}] ${child.title}**（${icon}）${summary}`);
      }
      lines.push('');
    }
    if (node.references && node.references.length > 0) {
      lines.push('## 关联文件与科研产物');
      for (const ref of node.references) {
        lines.push(`- \`${ref.path}\`${ref.label ? `：${ref.label}` : ''}`);
      }
      lines.push('');
    }
    lines.push('---');
    lines.push(
      `> 以上是从 \`.session-tree/tree.json\` 恢复的节点 \`[${node.displayCode}]\` 权威上下文，请基于这些上下文与已有子问题结论继续我们的讨论。`,
    );
    return lines.join('\n');
  }

  let toastTimer = 0;
  function showToast(msg, ms = 2600) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function switchConversation(convId) {
    if (!convId) return;
    if (typeof window.sidecar?.ui?.toggleConversation === 'function') {
      window.sidecar.ui.toggleConversation(convId);
      return;
    }
    if (isEmbeddedInHostFrame()) {
      window.parent.postMessage(
        {
          type: 'toggle-conversation',
          payload: { conversationId: convId },
        },
        '*',
      );
      return;
    }
    void copyTextToClipboard(`conversation://${convId}`);
    showToast('已复制对话跳转链接 conversation://' + convId.slice(0, 8));
  }

  function openWorkspaceFile(workspacePath, relPath) {
    if (!workspacePath || !relPath) return;
    const normWs = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const normRel = relPath.replace(/\\/g, '/').replace(/^\.?\//, '');
    const prefix = normWs.startsWith('/') ? 'file://' : 'file:///';
    const uri = `${prefix}${normWs}/${normRel}`;
    if (typeof window.sidecar?.ui?.toggleAuxPane === 'function') {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
      return;
    }
    if (isEmbeddedInHostFrame()) {
      window.parent.postMessage(
        {
          type: 'toggle-aux-pane',
          payload: { tabType: 'fileView', uri },
        },
        '*',
      );
      return;
    }
    void copyTextToClipboard(relPath);
    showToast('已复制文件路径: ' + relPath);
  }

  async function postJson(path, payload) {
    const res = await sidecarFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }

  // Pause polling when sidecar tab is collapsed (0x0 iframe)
  const isPaneHidden = () =>
    document.hidden || window.innerWidth === 0 || window.innerHeight === 0;

  let pollInFlight = false;
  let pollTimer = 0;
  const POLL_MS = 1600;

  async function pollTree({ forceReconcile = false, background = true } = {}) {
    if (pollInFlight) return;
    if (background && isPaneHidden()) {
      scheduleNextPoll();
      return;
    }
    pollInFlight = true;
    if (forceReconcile) $('btn-refresh').classList.add('spinning');

    try {
      const hostUris = await readHostWorkspaceUris();
      const qs = new URLSearchParams();
      const convId = currentConversationId();
      if (convId) qs.set('conversationId', convId);
      if (state.selectedWorkspace) qs.set('workspace', state.selectedWorkspace);
      if (hostUris.length > 0) qs.set('workspaceUris', hostUris.join('|'));
      if (state.etag && !forceReconcile) qs.set('etag', state.etag);
      if (forceReconcile) qs.set('forceReconcile', '1');

      const init = background && !forceReconcile
        ? { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } }
        : { method: 'GET' };

      const res = await sidecarFetch(`/api/tree?${qs.toString()}`, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const snap = await res.json();

      // Auto-reload persistent keep-alive iframe when UI static assets on disk are updated
      if (snap.uiBuildHash) {
        if (state.uiBuildHash && state.uiBuildHash !== snap.uiBuildHash) {
          window.location.reload();
          return;
        }
        state.uiBuildHash = snap.uiBuildHash;
      }

      if (!snap.unchanged) {
        const prevActive = state.snap?.activeNodeId;
        state.etag = snap.etag || '';
        state.snap = snap;

        if (snap.recentDetachedCount > 0) {
          showToast(`检测到 ${snap.recentDetachedCount} 个已删除对话，已自动解绑并保留节点结论`);
        }

        // Auto-select current active conversation's node on first load or when user switches conversations
        if (
          snap.activeNodeId &&
          (!state.selectedNodeId || (snap.activeNodeId !== prevActive && !state.editingConclusion))
        ) {
          state.selectedNodeId = snap.activeNodeId;
        }
        // Clear selection if node was deleted
        if (state.selectedNodeId && (!snap.tree || !snap.tree.nodes[state.selectedNodeId])) {
          state.selectedNodeId = '';
        }

        renderAll();
      } else if (forceReconcile) {
        showToast('问题树与会话状态已是最新');
      }
    } catch (err) {
      console.warn('[SessionTree Sidecar]', err);
    } finally {
      pollInFlight = false;
      $('btn-refresh').classList.remove('spinning');
      scheduleNextPoll();
    }
  }

  function scheduleNextPoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => pollTree({ background: true }), POLL_MS);
  }

  window.addEventListener('resize', () => {
    if (!isPaneHidden()) pollTree({ background: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (!isPaneHidden()) pollTree({ background: true });
  });

  // ---------------- Rendering ----------------

  function renderAll() {
    $('loading-state').classList.add('hidden');
    const snap = state.snap;
    if (!snap) return;

    renderWorkspaceSelect(snap);

    const mdBtn = $('btn-open-md');
    if (snap.markdownFileUri && window.sidecar?.ui?.toggleAuxPane) {
      mdBtn.classList.remove('hidden');
    } else {
      mdBtn.classList.add('hidden');
    }

    if (!snap.workspacePath) {
      $('filter-bar').classList.add('hidden');
      $('tree-list').classList.add('hidden');
      $('inspector').classList.add('hidden');
      const empty = $('empty-state');
      empty.classList.remove('hidden');
      empty.innerHTML =
        '<div>尚未识别到活动工作区</div>' +
        '<div>请在任意工作区对话中发送一条消息，或运行 <code>/tree init</code> 初始化问题树。</div>';
      return;
    }

    if (!snap.tree || snap.tree.rootIds.length === 0) {
      $('filter-bar').classList.add('hidden');
      $('tree-list').classList.add('hidden');
      $('inspector').classList.add('hidden');
      const empty = $('empty-state');
      empty.classList.remove('hidden');
      empty.innerHTML =
        `<div>当前工作区 <strong>${esc(snap.workspaceName)}</strong> 尚未创建科研问题树</div>` +
        `<div>点击右上角 <strong>+Root</strong> 一键创建，或在对话中输入 <code>/subq</code> 自动开启。</div>`;
      return;
    }

    $('empty-state').classList.add('hidden');
    $('filter-bar').classList.remove('hidden');
    $('tree-list').classList.remove('hidden');

    renderFilterChips(snap);
    renderTreeNodes(snap);
    renderInspector(snap);
  }

  function renderWorkspaceSelect(snap) {
    const sel = $('ws-select');
    const list = snap.knownWorkspaces || [];
    if (list.length === 0) {
      sel.innerHTML = '<option value="">未检测到工作区</option>';
      return;
    }
    sel.innerHTML = list
      .map((w) => {
        const selected = w.path === snap.workspacePath ? 'selected' : '';
        const suffix = w.hasTree ? ' 🌳' : '';
        return `<option value="${esc(w.path)}" title="${esc(w.path)}" ${selected}>${esc(w.name)}${suffix}</option>`;
      })
      .join('');
  }

  function renderFilterChips(snap) {
    const st = snap.stats || { total: 0, active: 0, resolved: 0, parked: 0, deletedSessionsNodeCount: 0 };
    const items = [
      { key: 'all', label: `全部 ${st.total}` },
      { key: 'active', label: `进行中 ${st.active}` },
      { key: 'resolved', label: `已解决 ${st.resolved}` },
      { key: 'parked', label: `已搁置 ${st.parked}` },
    ];
    if (st.deletedSessionsNodeCount > 0) {
      items.push({ key: 'deleted', label: `⚠️ 已删对话 ${st.deletedSessionsNodeCount}`, warn: true });
    }

    $('filter-chips').innerHTML = items
      .map(
        (it) =>
          `<button class="chip ${state.statusFilter === it.key ? 'active' : ''} ${it.warn ? 'warn' : ''}" data-filter="${it.key}">${esc(it.label)}</button>`,
      )
      .join('');
  }

  function nodeMatchesFilter(node, meta) {
    if (state.statusFilter === 'deleted') {
      if (!meta?.sessionDeleted) return false;
    } else if (state.statusFilter !== 'all') {
      if (node.status !== state.statusFilter) return false;
    }

    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      const hay = `${node.displayCode} ${node.title} ${node.question} ${node.conclusionSummary}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function subtreeHasMatch(tree, metaMap, nodeId) {
    const node = tree.nodes[nodeId];
    if (!node) return false;
    if (nodeMatchesFilter(node, metaMap[nodeId])) return true;
    return (node.childIds || []).some((cid) => subtreeHasMatch(tree, metaMap, cid));
  }

  function renderTreeNodes(snap) {
    const tree = snap.tree;
    const metaMap = snap.nodeUiMeta || {};
    const activeNodeId = snap.activeNodeId;

    function buildNodeHtml(nodeId) {
      const node = tree.nodes[nodeId];
      if (!node) return '';
      if (!subtreeHasMatch(tree, metaMap, nodeId)) return '';

      const meta = metaMap[nodeId] || {};
      const children = (node.childIds || []).filter((cid) => subtreeHasMatch(tree, metaMap, cid));
      const hasChildren = children.length > 0;
      const isCollapsed = state.collapsed.has(nodeId) && !state.searchQuery;
      const isCurrent = nodeId === activeNodeId;
      const isSelected = nodeId === state.selectedNodeId;

      const subline = node.conclusionSummary?.trim()
        ? `<div class="node-subline">${esc(node.status === 'parked' ? '搁置: ' : '结论: ')}${esc(node.conclusionSummary)}</div>`
        : '';

      const badges = [];
      if (isCurrent) badges.push('<span class="badge current">当前对话</span>');
      if (meta.sessionDeleted) badges.push('<span class="badge deleted" title="关联的 Antigravity 对话已被删除，节点与结论已保留">对话已删除</span>');

      const jumpBtn =
        meta.activeSessionId && !isCurrent
          ? `<button class="row-jump-btn" data-jump="${esc(meta.activeSessionId)}" title="切换到该节点关联的对话">切换</button>`
          : '';

      const childrenHtml =
        hasChildren && !isCollapsed
          ? `<div class="node-children">${children.map(buildNodeHtml).join('')}</div>`
          : '';

      return `
        <div class="node-group">
          <div class="node-row ${isCurrent ? 'is-current' : ''} ${isSelected ? 'is-selected' : ''}" data-node="${esc(node.id)}" data-conv="${esc(meta.activeSessionId || '')}">
            <div class="node-main">
              <button class="twisty ${hasChildren ? '' : 'leaf'}" data-toggle="${esc(node.id)}" title="折叠/展开">${isCollapsed ? '▸' : '▾'}</button>
              <span class="status-dot ${esc(node.status)}"></span>
              <span class="node-code">[${esc(node.displayCode)}]</span>
              <span class="node-title" title="${esc(node.title)}">${esc(node.title)}</span>
              ${badges.join('')}
              ${jumpBtn}
            </div>
            ${subline}
          </div>
          ${childrenHtml}
        </div>
      `;
    }

    const rootsHtml = tree.rootIds.map(buildNodeHtml).filter(Boolean).join('');
    $('tree-list').innerHTML =
      `<div class="tree-header-title"><span>${esc(tree.title)}</span><span>rev ${tree.revision}</span></div>` +
      (rootsHtml || '<div class="empty-state">没有符合当前筛选条件的节点</div>');
  }

  function renderInspector(snap) {
    const el = $('inspector');
    const node = state.selectedNodeId && snap.tree ? snap.tree.nodes[state.selectedNodeId] : null;
    if (!node) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');

    const meta = (snap.nodeUiMeta || {})[node.id] || {};
    const isCurrent = node.id === snap.activeNodeId;
    const childCount = (node.childIds || []).length;
    const activeConv = currentConversationId();
    const currentConvUnbound = Boolean(activeConv && !snap.activeNodeId);

    const deletedBanner = meta.sessionDeleted
      ? `<div class="alert-banner">⚠️ 原关联对话已被你删除，但该节点的问题、背景与结论已完整保留。可点击下方<strong>「一键新建续接对话」</strong>恢复讨论。</div>`
      : '';

    const conclusionBlock = state.editingConclusion
      ? `<textarea id="edit-conclusion-input" class="field textarea" rows="3" placeholder="输入沉淀结论或搁置说明...">${esc(node.conclusionSummary || '')}</textarea>
         <div class="form-actions">
           <button id="btn-save-conclusion" class="btn primary">保存结论</button>
           <button id="btn-cancel-conclusion" class="btn">取消</button>
         </div>`
      : `<div class="insp-body">${esc(node.conclusionSummary || '（尚未沉淀结论）')}</div>`;

    const refsBlock =
      node.references && node.references.length > 0
        ? `<div class="insp-section">
             <div class="insp-label">关联科研产物</div>
             <div class="ref-list">
               ${node.references
                 .map(
                   (r) =>
                     `<button class="ref-pill" data-ref-path="${esc(r.path)}" title="在侧边栏预览 ${esc(r.path)}">📄 ${esc(r.label || r.path)}</button>`,
                 )
                 .join('')}
             </div>
           </div>`
        : '';

    let primaryConvBtn = '';
    if (meta.activeSessionId) {
      primaryConvBtn = isCurrent
        ? `<button class="btn" disabled>💬 当前正在此对话中</button>`
        : `<button class="btn primary" data-action="jump" data-conv="${esc(meta.activeSessionId)}">💬 切换到此对话</button>`;
    } else {
      primaryConvBtn = `<button class="btn primary" data-action="resume" data-node="${esc(node.id)}" ${state.busyAction ? 'disabled' : ''}>💬 一键新建续接对话</button>`;
      if (currentConvUnbound) {
        primaryConvBtn += ` <button class="btn" data-action="bind-here" data-node="${esc(node.id)}">🔗 绑定当前对话</button>`;
      }
    }

    const attachBranchBtn = currentConvUnbound
      ? `<button class="btn" data-action="toggle-branch-here" data-node="${esc(node.id)}">🌿 将当前对话挂为子问题</button>`
      : '';

    const branchHereDrawer =
      state.addingBranchChild && currentConvUnbound
        ? `<div class="insp-section">
             <div class="insp-label">将当前打开的对话挂载为 [${esc(node.displayCode)}] 的子问题</div>
             <input id="branch-here-title" class="field" type="text" placeholder="输入子问题简短标题..." />
             <div class="form-actions">
               <button id="btn-submit-branch-here" class="btn primary">挂载为子问题</button>
               <button id="btn-cancel-branch-here" class="btn">取消</button>
             </div>
           </div>`
        : '';

    const confirmingDelete = state.confirmDeleteNodeId === node.id;
    const deleteBtn = confirmingDelete
      ? `<button class="btn danger confirming" data-action="confirm-delete" data-node="${esc(node.id)}">确认删除 [${esc(node.displayCode)}]${childCount > 0 ? ` 及 ${childCount} 个子节点` : ''}?</button>
         <button class="btn" data-action="cancel-delete">取消</button>`
      : `<button class="btn danger" data-action="ask-delete" data-node="${esc(node.id)}">🗑️ 删除节点</button>`;

    el.innerHTML = `
      <div class="insp-head">
        <div class="insp-title">[${esc(node.displayCode)}] ${esc(node.title)}</div>
        <button id="btn-close-insp" class="close-btn" title="收起详情">✕</button>
      </div>

      <div class="status-Segment">
        <button class="seg-btn ${node.status === 'active' ? 'active' : ''}" data-set-status="active">🔵 进行中</button>
        <button class="seg-btn ${node.status === 'resolved' ? 'active' : ''}" data-set-status="resolved">🟢 已解决</button>
        <button class="seg-btn ${node.status === 'parked' ? 'active' : ''}" data-set-status="parked">🟡 已搁置</button>
      </div>

      ${deletedBanner}

      <div class="insp-section">
        <div class="insp-label">核心问题</div>
        <div class="insp-body">${esc(node.question)}</div>
      </div>

      ${
        node.contextSummary
          ? `<div class="insp-section">
               <div class="insp-label">父问题背景与约束</div>
               <div class="insp-body">${esc(node.contextSummary)}</div>
             </div>`
          : ''
      }

      <div class="insp-section">
        <div class="insp-label">
          <span>${node.status === 'parked' ? '搁置原因与切入点' : '沉淀结论摘要'}</span>
          ${!state.editingConclusion ? '<button id="btn-edit-conclusion" class="link-btn">编辑</button>' : ''}
        </div>
        ${conclusionBlock}
      </div>

      ${refsBlock}

      ${branchHereDrawer}

      ${
        state.manualCopyText
          ? `<div class="insp-section">
               <div class="insp-label">
                 <span>重放上下文（请按 Ctrl+C 复制）</span>
                 <button id="btn-close-manual-copy" class="link-btn">关闭</button>
               </div>
               <textarea id="manual-copy-box" class="field textarea" rows="4" readonly>${esc(state.manualCopyText)}</textarea>
             </div>`
          : ''
      }

      <div class="insp-actions">
        ${primaryConvBtn}
        ${attachBranchBtn}
        <button class="btn" data-action="copy-replay" data-node="${esc(node.id)}" title="复制该节点的完整问题、背景与子问题结论 Prompt，可粘贴到新对话或其他 AI 工具（Claude Code / Codex / Cursor 等）中续接讨论">📋 复制重放上下文</button>
        ${deleteBtn}
      </div>
    `;
  }

  // ---------------- Event Handlers ----------------

  $('ws-select').addEventListener('change', (e) => {
    state.selectedWorkspace = e.target.value;
    state.etag = '';
    state.selectedNodeId = '';
    pollTree({ forceReconcile: true, background: false });
  });

  $('btn-refresh').addEventListener('click', () => {
    if (!window.sidecar && isEmbeddedInHostFrame()) {
      window.location.reload();
      return;
    }
    pollTree({ forceReconcile: true, background: false });
  });

  $('btn-open-md').addEventListener('click', () => {
    const uri = state.snap?.markdownFileUri;
    if (uri && window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
    }
  });

  $('btn-new-root').addEventListener('click', () => {
    $('create-root-drawer').classList.toggle('hidden');
    if (!$('create-root-drawer').classList.contains('hidden')) {
      $('root-title-input').focus();
    }
  });

  $('btn-cancel-root').addEventListener('click', () => {
    $('create-root-drawer').classList.add('hidden');
  });

  $('btn-submit-root').addEventListener('click', async () => {
    const ws = state.snap?.workspacePath;
    if (!ws) {
      showToast('当前未定位到活动工作区');
      return;
    }
    const title = $('root-title-input').value.trim();
    const question = $('root-question-input').value.trim() || title;
    const bindCurrent = $('root-bind-current').checked;
    if (!title) {
      showToast('请输入根问题标题');
      return;
    }
    try {
      const res = await postJson('/api/create-root', {
        workspacePath: ws,
        title,
        question,
        bindCurrent,
        conversationId: currentConversationId(),
      });
      if (!res.ok) throw new Error(res.error || '创建失败');
      $('root-title-input').value = '';
      $('root-question-input').value = '';
      $('create-root-drawer').classList.add('hidden');
      showToast('已创建根问题节点');
      state.etag = '';
      await pollTree({ forceReconcile: false, background: false });
    } catch (err) {
      showToast(err.message || '创建失败');
    }
  });

  $('filter-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.statusFilter = btn.dataset.filter;
    renderAll();
  });

  $('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value.trim();
    renderAll();
  });

  $('tree-list').addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-toggle]');
    if (toggleBtn) {
      e.stopPropagation();
      const id = toggleBtn.dataset.toggle;
      if (state.collapsed.has(id)) state.collapsed.delete(id);
      else state.collapsed.add(id);
      renderTreeNodes(state.snap);
      return;
    }

    const jumpBtn = e.target.closest('[data-jump]');
    if (jumpBtn) {
      e.stopPropagation();
      switchConversation(jumpBtn.dataset.jump);
      return;
    }

    const row = e.target.closest('.node-row');
    if (row) {
      state.selectedNodeId = row.dataset.node;
      state.editingConclusion = false;
      state.addingBranchChild = false;
      state.manualCopyText = '';
      state.confirmDeleteNodeId = '';
      renderTreeNodes(state.snap);
      renderInspector(state.snap);
    }
  });

  $('tree-list').addEventListener('dblclick', (e) => {
    const row = e.target.closest('.node-row');
    if (row && row.dataset.conv) {
      switchConversation(row.dataset.conv);
    }
  });

  $('inspector').addEventListener('click', async (e) => {
    if (e.target.closest('#btn-close-insp')) {
      state.selectedNodeId = '';
      state.editingConclusion = false;
      state.confirmDeleteNodeId = '';
      renderTreeNodes(state.snap);
      renderInspector(state.snap);
      return;
    }

    if (e.target.closest('#btn-close-manual-copy')) {
      state.manualCopyText = '';
      renderInspector(state.snap);
      return;
    }

    if (e.target.closest('#btn-edit-conclusion')) {
      state.editingConclusion = true;
      renderInspector(state.snap);
      $('edit-conclusion-input')?.focus();
      return;
    }

    if (e.target.closest('#btn-cancel-conclusion')) {
      state.editingConclusion = false;
      renderInspector(state.snap);
      return;
    }

    if (e.target.closest('#btn-cancel-branch-here')) {
      state.addingBranchChild = false;
      renderInspector(state.snap);
      return;
    }

    if (e.target.closest('#btn-submit-branch-here')) {
      const title = $('branch-here-title')?.value?.trim() || '';
      const ws = state.snap?.workspacePath;
      if (!ws || !state.selectedNodeId || !title) {
        showToast('请输入子问题标题');
        return;
      }
      try {
        const res = await postJson('/api/branch-current', {
          workspacePath: ws,
          parentNodeRef: state.selectedNodeId,
          title,
          question: title,
          contextSummary: '从父对话分叉（Fork / 手动新建挂载）',
          conversationId: currentConversationId(),
        });
        if (!res.ok) throw new Error(res.error || '挂载失败');
        state.addingBranchChild = false;
        state.etag = '';
        showToast('已将当前对话挂入问题树');
        await pollTree({ background: false });
      } catch (err) {
        showToast(err.message || '挂载失败');
      }
      return;
    }

    if (e.target.closest('#btn-save-conclusion')) {
      const val = $('edit-conclusion-input')?.value ?? '';
      const ws = state.snap?.workspacePath;
      if (!ws || !state.selectedNodeId) return;
      try {
        const res = await postJson('/api/update-node', {
          workspacePath: ws,
          nodeRef: state.selectedNodeId,
          conclusionSummary: val,
        });
        if (!res.ok) throw new Error(res.error || '保存失败');
        state.editingConclusion = false;
        state.etag = '';
        showToast('结论已更新至 tree.json 与 TREE.md');
        await pollTree({ background: false });
      } catch (err) {
        showToast(err.message || '保存失败');
      }
      return;
    }

    const statusBtn = e.target.closest('[data-set-status]');
    if (statusBtn) {
      const newStatus = statusBtn.dataset.setStatus;
      const ws = state.snap?.workspacePath;
      if (!ws || !state.selectedNodeId) return;
      try {
        const res = await postJson('/api/update-node', {
          workspacePath: ws,
          nodeRef: state.selectedNodeId,
          status: newStatus,
        });
        if (!res.ok) throw new Error(res.error || '状态更新失败');
        state.etag = '';
        await pollTree({ background: false });
      } catch (err) {
        showToast(err.message || '状态更新失败');
      }
      return;
    }

    const refBtn = e.target.closest('[data-ref-path]');
    if (refBtn) {
      openWorkspaceFile(state.snap?.workspacePath, refBtn.dataset.refPath);
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    const ws = state.snap?.workspacePath;

    if (action === 'jump') {
      switchConversation(actionBtn.dataset.conv);
      return;
    }

    if (action === 'bind-here') {
      if (!ws) return;
      try {
        const res = await postJson('/api/bind-session', {
          workspacePath: ws,
          nodeRef: actionBtn.dataset.node,
          conversationId: currentConversationId(),
        });
        if (!res.ok) throw new Error(res.error || '绑定失败');
        state.etag = '';
        showToast('已将当前对话绑定到该节点');
        await pollTree({ background: false });
      } catch (err) {
        showToast(err.message || '绑定失败');
      }
      return;
    }

    if (action === 'toggle-branch-here') {
      state.addingBranchChild = !state.addingBranchChild;
      renderInspector(state.snap);
      if (state.addingBranchChild) $('branch-here-title')?.focus();
      return;
    }

    if (action === 'resume') {
      if (!ws || state.busyAction) return;
      state.busyAction = true;
      renderInspector(state.snap);
      showToast('正在基于节点上下文创建新的续接对话...');
      try {
        const res = await postJson('/api/resume-node', {
          workspacePath: ws,
          nodeRef: actionBtn.dataset.node,
          conversationId: currentConversationId(),
          autoSendPrompt: true,
        });
        if (!res.ok) throw new Error(res.error || '创建续接对话失败');
        state.etag = '';
        await pollTree({ background: false });
        if (res.newSessionId) {
          switchConversation(res.newSessionId);
        }
      } catch (err) {
        showToast(err.message || '创建续接对话失败');
      } finally {
        state.busyAction = false;
        if (state.snap) renderInspector(state.snap);
      }
      return;
    }

    if (action === 'copy-replay') {
      const tree = state.snap?.tree;
      const targetNode = tree?.nodes?.[actionBtn.dataset.node];
      if (!tree || !targetNode) return;

      // Build synchronously in-memory so `document.execCommand('copy')` runs
      // immediately inside the live user click gesture without network latency.
      const replayPrompt = buildReplayPromptFromTree(tree, targetNode);
      const copied = await copyTextToClipboard(replayPrompt);
      if (copied) {
        state.manualCopyText = '';
        showToast('已复制节点完整重放上下文 Prompt');
      } else {
        state.manualCopyText = replayPrompt;
        renderInspector(state.snap);
        const box = $('manual-copy-box');
        if (box) {
          box.focus();
          box.select();
        }
        showToast('当前环境限制自动写入剪贴板，已展开文本框供 Ctrl+C 复制');
      }
      return;
    }

    if (action === 'ask-delete') {
      state.confirmDeleteNodeId = actionBtn.dataset.node;
      renderInspector(state.snap);
      return;
    }

    if (action === 'cancel-delete') {
      state.confirmDeleteNodeId = '';
      renderInspector(state.snap);
      return;
    }

    if (action === 'confirm-delete') {
      if (!ws) return;
      const nodeId = actionBtn.dataset.node;
      try {
        const res = await postJson('/api/delete-node', {
          workspacePath: ws,
          nodeRef: nodeId,
        });
        if (!res.ok) throw new Error(res.error || '删除失败');
        state.confirmDeleteNodeId = '';
        state.selectedNodeId = '';
        state.etag = '';
        showToast('已从问题树中移除该节点');
        await pollTree({ background: false });
      } catch (err) {
        showToast(err.message || '删除失败');
      }
    }
  });

  // Initial load
  pollTree({ forceReconcile: true, background: false });
})();
