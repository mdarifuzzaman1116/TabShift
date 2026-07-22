// TabShift v2.2 -- Popup Script (null-safe loadState)
let state = { workspaces: [], activeWorkspace: null, cycleState: null };
let editingWorkspaceId = null;
const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

document.addEventListener('DOMContentLoaded', async () => {
  await loadState();
  renderWorkspaceList();
  bindEditorEvents();
  initScheduleToggle();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'WORKSPACE_SWITCHED') { state.activeWorkspace = msg.workspaceId; renderWorkspaceList(); setStatus('Switched to: ' + getWorkspaceName(msg.workspaceId)); }
  if (msg.type === 'WORKSPACE_STOPPED')  { state.activeWorkspace = null; state.cycleState = null; renderWorkspaceList(); setStatus('Workspace stopped.'); }
  if (msg.type === 'CYCLE_STATE_CHANGED') { state.cycleState = msg.active ? { workspaceId: msg.workspaceId } : null; renderWorkspaceList(); }
});

// null-safe: service worker may be sleeping on popup open
async function loadState() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (resp && typeof resp === 'object') { state = resp; }
  } catch (e) {
    console.warn('[TabShift] loadState error:', e);
  }
  if (!state || !state.workspaces) {
    state = { workspaces: [], activeWorkspace: null, cycleState: null };
  }
}

async function initScheduleToggle() {
  const { scheduleEnabled } = await chrome.storage.sync.get('scheduleEnabled');
  const cb = document.getElementById('toggle-schedule');
  if (!cb) return;
  cb.checked = scheduleEnabled !== false;
  cb.addEventListener('change', async () => {
    await chrome.storage.sync.set({ scheduleEnabled: cb.checked });
    await chrome.runtime.sendMessage({ type: 'SET_SCHEDULE', enabled: cb.checked });
    setStatus(cb.checked ? 'Schedule enabled.' : 'Schedule paused.');
  });
}

function getWorkspaceName(id) {
  const ws = state.workspaces.find(w => w.id === id);
  return ws ? ws.name : id;
}

function renderWorkspaceList() {
  const list = document.getElementById('workspace-list');
  if (!list) return;
  list.innerHTML = '';
  if (!state.workspaces || !state.workspaces.length) {
    list.innerHTML = '<div style="padding:18px 14px;color:#374151;font-size:12px;">No workspaces yet &mdash; click + to create one.</div>';
    return;
  }
  const cyclingWsId = state.cycleState ? state.cycleState.workspaceId : null;
  for (const ws of state.workspaces) {
    const isActive  = state.activeWorkspace === ws.id;
    const isCycling = cyclingWsId === ws.id;
    const card = document.createElement('div');
    card.className = 'workspace-card' + (isActive ? ' active' : '');
    let pillClass = 'ready', pillText = 'Ready';
    if (isCycling)      { pillClass = 'cycling'; pillText = 'Cycling'; }
    else if (isActive)  { pillClass = 'active';  pillText = 'Active';  }
    const pill = '<span class="status-pill ' + pillClass + '"><span class="status-dot"></span>' + pillText + '</span>';
    let actionBtn = '';
    if (!isActive)       actionBtn = '<button class="btn-action secondary btn-switch" data-id="' + ws.id + '">&#8594; Switch</button>';
    else if (isCycling)  actionBtn = '<button class="btn-action secondary btn-cycle stop-cycle" data-id="' + ws.id + '">&#9646; Pause</button>';
    else                 actionBtn = '<button class="btn-action primary btn-cycle start-cycle" data-id="' + ws.id + '">&#9654; Resume</button>';
    const stopBtn = isActive ? '<button class="btn-action warn btn-stop-workspace" data-id="' + ws.id + '" title="Stop">&#9209;</button>' : '';
    const tabCount = ws.urls ? ws.urls.length : 0;
    card.innerHTML =
      '<div class="card-header">' +
        '<div class="card-left">' +
          '<div class="ws-dot dot-' + (ws.color || 'blue') + '"></div>' +
          '<span class="ws-name">' + escHtml(ws.name) + '</span>' +
        '</div>' + pill +
      '</div>' +
      '<div class="card-meta">' + tabCount + ' tab' + (tabCount !== 1 ? 's' : '') + ' &middot; ' + formatSchedule(ws.schedule) + '</div>' +
      '<div class="card-actions">' + actionBtn +
        '<button class="btn-icon-sm btn-edit" data-id="' + ws.id + '" title="Edit">&#9998;</button>' +
        stopBtn +
      '</div>';
    list.appendChild(card);
  }
  list.querySelectorAll('.btn-switch').forEach(btn => {
    btn.addEventListener('click', async () => {
      // Request host permissions for this workspace's URLs before switching
      const ws = state.workspaces.find(w => w.id === btn.dataset.id);
      if (ws && ws.urls && ws.urls.length) {
        const origins = ws.urls.map(u => {
          try { const x = new URL(u); return x.origin + '/*'; } catch(e) { return null; }
        }).filter(Boolean);
        if (origins.length) {
          let granted = false;
          try { granted = await chrome.permissions.request({ origins }); } catch(e) {}
          if (!granted) { setStatus('Permission needed for workspace sites.'); return; }
        }
      }
      setStatus('Switching...');
      await chrome.runtime.sendMessage({ type: 'SWITCH_WORKSPACE', workspaceId: btn.dataset.id });
      state.activeWorkspace = btn.dataset.id;
      renderWorkspaceList();
      setStatus('Switched to: ' + getWorkspaceName(btn.dataset.id));
    });
  });
  list.querySelectorAll('.btn-cycle.start-cycle').forEach(btn => {
    btn.addEventListener('click', async () => {
      const ws = state.workspaces.find(w => w.id === btn.dataset.id);
      // Ensure host permissions are granted for this workspace
      if (ws && ws.urls && ws.urls.length) {
        const origins = ws.urls.map(u => {
          try { const x = new URL(u); return x.origin + '/*'; } catch(e) { return null; }
        }).filter(Boolean);
        if (origins.length) {
          let granted = false;
          try { granted = await chrome.permissions.request({ origins }); } catch(e) {}
          if (!granted) { setStatus('Permission needed for workspace sites.'); return; }
        }
      }
      const secs = (ws && ws.autoCycle) ? (ws.autoCycle.intervalSeconds || 45) : 45;
      const res = await chrome.runtime.sendMessage({ type: 'START_CYCLE', intervalSeconds: secs });
      if (res && res.ok) { state.cycleState = { workspaceId: btn.dataset.id }; renderWorkspaceList(); setStatus('Cycling every ' + secs + 's'); }
      else setStatus((res && res.error) || 'Could not start cycling');
    });
  });
  list.querySelectorAll('.btn-cycle.stop-cycle').forEach(btn => {
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'STOP_CYCLE' });
      state.cycleState = null;
      renderWorkspaceList();
      setStatus('Cycling paused.');
    });
  });
  list.querySelectorAll('.btn-stop-workspace').forEach(btn => {
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'STOP_WORKSPACE' });
      state.activeWorkspace = null;
      state.cycleState = null;
      renderWorkspaceList();
      setStatus('Workspace stopped.');
    });
  });
  list.querySelectorAll('.btn-edit').forEach(btn => {
    btn.addEventListener('click', () => openEditor(btn.dataset.id));
  });
}

function formatSchedule(s) {
  if (!s) return 'No schedule';
  return s.days.map(d => DAY_NAMES[d]).join(', ') + ' @ ' + String(s.hour).padStart(2, '0') + ':' + String(s.minute).padStart(2, '0');
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bindEditorEvents() {
  const addBtn = document.getElementById('btn-add-workspace');
  if (addBtn) addBtn.addEventListener('click', () => openEditor(null));
  const cancelBtn = document.getElementById('btn-cancel-ws');
  if (cancelBtn) cancelBtn.addEventListener('click', closeEditor);
  const saveBtn = document.getElementById('btn-save-ws');
  if (saveBtn) saveBtn.addEventListener('click', saveWorkspace);
  const delBtn = document.getElementById('btn-delete-ws');
  if (delBtn) delBtn.addEventListener('click', deleteWorkspace);
  const importCurrent = document.getElementById('btn-import-current');
  if (importCurrent) importCurrent.addEventListener('click', async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab && tab.url && tab.url.startsWith('http')) { appendUrls([tab.url]); setStatus('Added current tab.'); }
    else setStatus('No valid URL.');
  });
  const importAll = document.getElementById('btn-import-all');
  if (importAll) importAll.addEventListener('click', async () => {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const urls = tabs.map(t => t.url).filter(u => u && u.startsWith('http'));
    if (urls.length) { appendUrls(urls); setStatus('Added ' + urls.length + ' tab(s).'); }
    else setStatus('No valid tabs.');
  });
  const linkExplorerCb = document.getElementById('ws-link-explorer');
  if (linkExplorerCb) linkExplorerCb.addEventListener('change', toggleLinkExplorerDetail);
  const linkReadUnit = document.getElementById('ws-link-read-unit');
  if (linkReadUnit) linkReadUnit.addEventListener('change', function() {
    var input = document.getElementById('ws-link-read-time');
    var oldVal = parseFloat(input.value) || 0;
    // Convert displayed value: switched TO min means old value was in sec
    if (this.value === 'min') {
      input.value = Math.max(1, Math.round(oldVal / 60));
    } else {
      input.value = Math.min(900, Math.round(oldVal * 60));
    }
    updateReadTimeConstraints();
  });
  document.querySelectorAll('.day-btn').forEach(btn => {
    btn.addEventListener('click', () => btn.classList.toggle('selected'));
  });
}

function appendUrls(newUrls) {
  const ta = document.getElementById('ws-urls');
  if (!ta) return;
  const existing = ta.value.trim().split('\n').map(u => u.trim()).filter(Boolean);
  const toAdd = newUrls.filter(u => !existing.includes(u));
  if (!toAdd.length) { setStatus('Already added.'); return; }
  ta.value = existing.concat(toAdd).join('\n');
}

function getLinkReadTimeSec() {
  var val = parseFloat(document.getElementById('ws-link-read-time').value) || 5;
  var unit = document.getElementById('ws-link-read-unit').value;
  var sec = unit === 'min' ? Math.round(val * 60) : Math.round(val);
  return Math.min(Math.max(sec, 30), 900);
}

function updateReadTimeConstraints() {
  var input = document.getElementById('ws-link-read-time');
  var unit = document.getElementById('ws-link-read-unit').value;
  if (unit === 'min') {
    input.min = 1; input.max = 15; input.step = 1;
  } else {
    input.min = 30; input.max = 900; input.step = 10;
  }
}

function toggleLinkExplorerDetail() {
  const cb = document.getElementById('ws-link-explorer');
  const detail = document.querySelector('.link-explorer-detail');
  if (detail) detail.style.display = cb && cb.checked ? 'flex' : 'none';
}

function openEditor(wsId) {
  editingWorkspaceId = wsId;
  const panel = document.getElementById('editor-panel');
  if (!panel) return;
  panel.classList.remove('hidden');
  const deleteBtn = document.getElementById('btn-delete-ws');
  if (wsId) {
    const ws = state.workspaces.find(w => w.id === wsId);
    if (!ws) return;
    document.getElementById('editor-title').textContent = 'Edit workspace';
    document.getElementById('ws-name').value = ws.name;
    document.getElementById('ws-color').value = ws.color || 'blue';
    document.getElementById('ws-urls').value = (ws.urls || []).join('\n');
    document.getElementById('ws-cycle-interval').value = (ws.autoCycle && ws.autoCycle.intervalSeconds) ? ws.autoCycle.intervalSeconds : 45;
    document.getElementById('ws-scroll-speed').value = (ws.autoScroll && ws.autoScroll.speed != null) ? ws.autoScroll.speed : 0;
    document.getElementById('ws-link-explorer').checked = !!(ws.linkExplorer && ws.linkExplorer.enabled);
    var storedSec = (ws.linkExplorer && ws.linkExplorer.readTimeSec) ? ws.linkExplorer.readTimeSec : 300;
    if (storedSec >= 60 && storedSec % 60 === 0) {
      document.getElementById('ws-link-read-time').value = storedSec / 60;
      document.getElementById('ws-link-read-unit').value = 'min';
    } else {
      document.getElementById('ws-link-read-time').value = storedSec;
      document.getElementById('ws-link-read-unit').value = 'sec';
    }
    updateReadTimeConstraints();
    toggleLinkExplorerDetail();
    const h = String((ws.schedule && ws.schedule.hour != null) ? ws.schedule.hour : 9).padStart(2, '0');
    const m = String((ws.schedule && ws.schedule.minute != null) ? ws.schedule.minute : 0).padStart(2, '0');
    document.getElementById('ws-time').value = h + ':' + m;
    document.querySelectorAll('.day-btn').forEach(btn => {
      const days = (ws.schedule && ws.schedule.days) ? ws.schedule.days : [];
      btn.classList.toggle('selected', days.includes(Number(btn.dataset.day)));
    });
    if (deleteBtn) deleteBtn.classList.remove('hidden');
  } else {
    document.getElementById('editor-title').textContent = 'New workspace';
    document.getElementById('ws-name').value = '';
    document.getElementById('ws-color').value = 'blue';
    document.getElementById('ws-urls').value = '';
    document.getElementById('ws-time').value = '09:00';
    document.getElementById('ws-cycle-interval').value = 45;
    document.getElementById('ws-scroll-speed').value = 0;
    document.getElementById('ws-link-explorer').checked = false;
    document.getElementById('ws-link-read-time').value = 5;
    document.getElementById('ws-link-read-unit').value = 'min';
    updateReadTimeConstraints();
    toggleLinkExplorerDetail();
    document.querySelectorAll('.day-btn').forEach(btn => {
      btn.classList.toggle('selected', Number(btn.dataset.day) >= 1 && Number(btn.dataset.day) <= 5);
    });
    if (deleteBtn) deleteBtn.classList.add('hidden');
  }
}

function closeEditor() {
  const panel = document.getElementById('editor-panel');
  if (panel) panel.classList.add('hidden');
  editingWorkspaceId = null;
}

async function saveWorkspace() {
  const name = document.getElementById('ws-name').value.trim();
  if (!name) { setStatus('Enter a name.'); return; }
  const timeParts = document.getElementById('ws-time').value.split(':');
  const hour = Number(timeParts[0]);
  const minute = Number(timeParts[1]);
  const days = Array.from(document.querySelectorAll('.day-btn.selected')).map(b => Number(b.dataset.day));
  const wsData = {
    id: editingWorkspaceId || ('ws_' + Date.now()),
    name: name,
    color: document.getElementById('ws-color').value,
    urls: document.getElementById('ws-urls').value.trim().split('\n').map(u => u.trim()).filter(u => u.startsWith('http')),
    schedule: { hour: hour, minute: minute, days: days },
    autoCycle: { intervalSeconds: Math.max(parseInt(document.getElementById('ws-cycle-interval').value) || 45, 10) },
    autoScroll: { speed: parseFloat(document.getElementById('ws-scroll-speed').value) || 0 },
    linkExplorer: {
      enabled: document.getElementById('ws-link-explorer').checked,
      readTimeSec: getLinkReadTimeSec()
    }
  };
  if (editingWorkspaceId) {
    const idx = state.workspaces.findIndex(w => w.id === editingWorkspaceId);
    if (idx >= 0) state.workspaces[idx] = wsData;
  } else {
    state.workspaces.push(wsData);
  }
  await chrome.runtime.sendMessage({ type: 'SAVE_WORKSPACES', workspaces: state.workspaces });
  closeEditor();
  renderWorkspaceList();
  setStatus('Saved: ' + name);
}

async function deleteWorkspace() {
  if (!editingWorkspaceId || !confirm('Delete this workspace?')) return;
  state.workspaces = state.workspaces.filter(w => w.id !== editingWorkspaceId);
  if (state.activeWorkspace === editingWorkspaceId) state.activeWorkspace = null;
  await chrome.runtime.sendMessage({ type: 'SAVE_WORKSPACES', workspaces: state.workspaces });
  closeEditor();
  renderWorkspaceList();
  setStatus('Deleted.');
}

function setStatus(msg) {
  const bar = document.getElementById('status-bar');
  if (!bar) return;
  bar.textContent = msg;
  setTimeout(() => { if (bar) bar.textContent = 'Ready'; }, 3000);
}
