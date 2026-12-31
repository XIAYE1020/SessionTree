(() => {
  const $ = (id) => document.getElementById(id);

  const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');

  // Sync light/dark theme from Antigravity host tokens written onto :root
  function syncTheme() {
    const probe = document.createElement('span');
    // Normalize host colors (including OKLCH and display-p3) before reading RGB values.
    const background = `var(--background, ${systemTheme?.matches ? '#15191c' : '#fff'})`;
    probe.style.cssText = `position:absolute;visibility:hidden;color:color-mix(in srgb, ${background}, transparent 0%)`;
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
    attributeFilter: ['style', 'class'],
  });
  systemTheme?.addEventListener('change', syncTheme);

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
    reveal: null,
    sequence: 0,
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

  // The shared UI owns all selection, editing and navigation controls.
  let ui;
  const showToast = message => ui.toast(message);

  async function switchConversation(convId) {
    if (!convId) return;
    if (typeof window.sidecar?.ui?.toggleConversation === 'function') {
      try {
        const switched = await window.sidecar.ui.toggleConversation(convId);
        if (switched !== false) return true;
      } catch {
        // Fall through to the iframe bridge, without repeating the create request.
      }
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
    const copied = await copyTextToClipboard(`conversation://${convId}`);
    showToast(copied ? '已复制对话链接' : '无法自动打开对话，请在 Antigravity 中手动打开。');
  }

  // A web launch may arrive while the tree is hidden or has no workspace.
  async function receiveWebSwitch() {
    try {
      if (!window.sidecar?.ui?.toggleConversation && !isEmbeddedInHostFrame()) return;
      const response = await sidecarFetch('/api/web-switch', {
        method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' },
      });
      const { request } = await response.json();
      if (!request) return;
      const accepted = await switchConversation(request.sessionId);
      if (accepted) {
        // Reopening the current chat from the web should also leave manual browsing.
        followConversation();
        void pollTree({ background: false });
      }
      await postJson('/api/web-switch-result', { key: request.key, accepted: accepted === true });
    } catch {
      // The host may dispose the iframe as soon as it switches to the destination.
    } finally {
      setTimeout(receiveWebSwitch, 1100);
    }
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

  function followConversation() {
    if (!state.selectedWorkspace) return;
    state.selectedWorkspace = '';
    state.etag = '';
  }

  // Antigravity can reuse an iframe per conversation. When the user returns,
  // its conversationId is unchanged even though the pane was hidden in between.
  let offscreen = false;
  const isPaneHidden = () =>
    offscreen || document.hidden || window.innerWidth === 0 || window.innerHeight === 0;

  let pollInFlight = false;
  let refreshPending = false;
  let pollTimer = 0;
  const POLL_MS = 1600;

  async function pollTree({ forceReconcile = false, background = true } = {}) {
    if (pollInFlight) {
      if (!background) refreshPending = true;
      return;
    }
    if (background && isPaneHidden()) {
      followConversation();
      scheduleNextPoll();
      return;
    }
    pollInFlight = true;
    const sequence = state.sequence;
    if (forceReconcile) $('refresh').classList.add('spinning');

    try {
      const hostUris = await readHostWorkspaceUris();
      const qs = new URLSearchParams();
      const convId = currentConversationId();
      if (convId !== state.snap?.conversationId) followConversation();
      const selectedWorkspace = state.selectedWorkspace;
      if (convId) qs.set('conversationId', convId);
      if (selectedWorkspace) qs.set('workspace', selectedWorkspace);
      if (hostUris.length > 0) qs.set('workspaceUris', hostUris.join('|'));
      if (state.etag && !forceReconcile) qs.set('etag', state.etag);
      if (forceReconcile) qs.set('forceReconcile', '1');

      const init = background && !forceReconcile
        ? { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } }
        : { method: 'GET' };

      const res = await sidecarFetch(`/api/tree?${qs.toString()}`, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const snap = await res.json();
      if (sequence !== state.sequence || convId !== currentConversationId() || selectedWorkspace !== state.selectedWorkspace) {
        refreshPending = true;
        return;
      }

      // Auto-reload persistent keep-alive iframe when UI static assets on disk are updated
      if (snap.uiBuildHash) {
        if (state.uiBuildHash && state.uiBuildHash !== snap.uiBuildHash) {
          window.location.reload();
          return;
        }
        state.uiBuildHash = snap.uiBuildHash;
      }

      if (!snap.unchanged) {
        state.etag = snap.etag || '';
        const previous = state.snap;
        state.snap = snap;
        const focus = state.reveal;
        state.reveal = null;
        const requested = focus && focus.workspacePath === snap.workspacePath &&
          (!focus.treeId || focus.treeId === snap.tree?.treeId) && focus.nodeId;
        const follow = previous?.workspacePath !== snap.workspacePath || previous?.activeNodeId !== snap.activeNodeId;
        ui.render(snap, requested || (follow ? snap.activeNodeId : undefined));
        if (snap.recentDetachedCount > 0) showToast('已解绑已删除的对话，保留节点和结论。');
      }
    } catch (err) {
      state.etag = '';
      ui.failed(err);
      console.warn('[SessionTree Sidecar]', err);
    } finally {
      pollInFlight = false;
      $('refresh').classList.remove('spinning');
      if (refreshPending) {
        refreshPending = false;
        void pollTree({ forceReconcile: !state.etag, background: false });
      } else {
        scheduleNextPoll();
      }
    }
  }

  function scheduleNextPoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => pollTree({ background: true }), POLL_MS);
  }

  function paneVisibilityChanged() {
    if (isPaneHidden()) followConversation();
    else void pollTree({ background: true });
  }
  function watchVisibility() {
    window.addEventListener('resize', paneVisibilityChanged);
    document.addEventListener('visibilitychange', paneVisibilityChanged);
    if (window.IntersectionObserver) {
      new IntersectionObserver((entries) => {
        for (const entry of entries) {
          offscreen = !entry.isIntersecting;
          paneVisibilityChanged();
        }
      }).observe(document.documentElement);
    }
  }

  // Never apply a pre-mutation poll to a new workspace or a freshly created node.
  function refresh(focus, forceReconcile = false) {
    state.sequence++;
    state.reveal = focus;
    state.etag = '';
    return pollTree({ forceReconcile, background: false });
  }

  async function invoke(route, { project: workspacePath, treeId, nodeId, ...input }) {
    if (!workspacePath || workspacePath !== state.snap?.workspacePath ||
        (treeId && treeId !== state.snap.tree?.treeId)) {
      throw new Error('项目或问题树已变更，请重新选择问题。');
    }
    const target = { workspacePath, treeId, nodeRef: nodeId };
    const conversationId = currentConversationId();
    if (input.conversationId && input.conversationId !== conversationId) {
      throw new Error('当前对话已变更，请重新选择要绑定的对话。');
    }

    let result;
    switch (route) {
      case 'root':
        result = await postJson('/api/create-root', {
          workspacePath, title: input.title, question: input.question,
          bindCurrent: !!input.bindCurrent, conversationId,
        });
        break;
      case 'edit':
        result = await postJson('/api/update-node', {
          ...target, title: input.title, question: input.question, status: input.status,
          conclusionSummary: input.conclusion, appendNote: input.note, updatedAt: input.updatedAt,
        });
        break;
      case 'delete':
        result = await postJson('/api/delete-node', { ...target, revision: input.revision });
        break;
      case 'bind':
        result = await postJson('/api/bind-session', { ...target, conversationId });
        break;
      case 'attach':
        result = await postJson('/api/branch-current', {
          workspacePath, treeId, parentNodeRef: nodeId, title: input.title, conversationId,
          contextSummary: '从父对话分叉（Fork / 手动新建挂载）',
        });
        break;
      case 'branch':
        result = await postJson('/api/branch-subquestion', {
          workspacePath, treeId, parentNodeRef: nodeId, question: input.question,
          agent: input.agent, expectedSource: input.expectedSource, nodeOnly: input.nodeOnly,
        });
        break;
      case 'summarize':
        result = await postJson('/api/summarize-node', target);
        if (!result.ok) return { summary: '', agent: null, hasSession: false };
        return {
          summary: result.summary || '',
          agent: result.agent || null,
          hasSession: !!result.hasSession,
        };
      case 'switch':
      case 'open':
      case 'restore':
        result = await postJson('/api/session', {
          ...target, action: route, agent: input.agent, sessionId: input.historySessionId,
          expectedSource: input.expectedSource, nodeOnly: input.nodeOnly,
        });
        break;
      default:
        throw new Error('未知操作。');
    }
    if (!result.ok) throw Object.assign(new Error(result.error || '操作失败'), { rejected: true });
    if (result.agent === 'antigravity' && result.newSessionId) void switchConversation(result.newSessionId);
    return {
      nodeId: route === 'delete' ? input.parentId : result.nodeId || result.data?.node?.id || nodeId,
      treeId: result.data?.treeId || treeId,
      navigation: result.navigation,
    };
  }

  globalThis.sessionTreePanel = {
    start(callbacks) {
      ui = callbacks;
      watchVisibility();
      setTimeout(receiveWebSwitch, 300);
      void refresh(null, true);
    },
    refresh, invoke, openWorkspaceFile,
    choose(workspacePath) {
      state.selectedWorkspace = workspacePath;
      return refresh(null, true);
    },
    get unboundConversation() {
      return state.snap?.activeNodeId || state.snap?.historicalNodeId ? '' : currentConversationId();
    },
    get markdownUri() {
      return window.sidecar?.ui?.toggleAuxPane && state.snap?.markdownFileUri;
    },
    openMarkdown() {
      if (this.markdownUri) window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: this.markdownUri });
    },
    async openWeb(selection) {
      const workspacePath = state.snap?.workspacePath || state.selectedWorkspace || '';
      const res = await postJson('/api/open-web', {
        workspacePath,
        treeId: selection?.treeId || state.snap?.tree?.treeId || '',
        nodeId: selection?.nodeId || state.snap?.activeNodeId || '',
      });
      if (!res.ok) throw new Error(res.error || '未能打开本地网页导图。');
      return res;
    },
    async copy(tree, node) {
      // Use the live click gesture in the cross-origin host. Return text for manual copy on failure.
      const text = buildReplayPromptFromTree(tree, node);
      return await copyTextToClipboard(text) ? '' : text;
    },
  };
})();
