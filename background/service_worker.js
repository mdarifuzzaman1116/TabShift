// TabShift -- Background Service Worker (Manifest V3)
// Schedule-safe: scrolling and cycling only run within configured time windows.

const ALARM_PREFIX = 'tabshift_workspace_';
const CYCLE_ALARM  = 'tabshift_cycle';
const CHILD_CLOSE_ALARM = 'tabshift_child_close_';
// Stop alarms are named: ALARM_PREFIX + wsId + '_stop'

// Link Explorer: tracks per-parent-tab state for link exploration.
// Stored inside cycleState.linkExplorer = {
//   [parentTabId]: {
//     links: [{href, text}],    // all discovered links
//     nextIndex: 0,             // next link to open
//     childTabId: null,         // currently open child tab id
//     exhausted: false          // true when all links have been visited once
//   }
// }

// Returns true when right now falls inside this workspace's scheduled window.
// If the workspace has no schedule or no endHour, always returns true.
function isWithinSchedule(ws) {
  if (!ws.schedule || !ws.schedule.days || !ws.schedule.days.length) return true;
  const now = new Date();
  if (!ws.schedule.days.includes(now.getDay())) return false;
  const cur   = now.getHours() * 60 + now.getMinutes();
  const start = ws.schedule.hour * 60 + (ws.schedule.minute || 0);
  const end   = ws.schedule.endHour !== undefined
    ? ws.schedule.endHour * 60 + (ws.schedule.endMinute || 0)
    : 24 * 60;
  return cur >= start && cur < end;
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.sync.get(['workspaces','activeWorkspace']);
  if (!stored.workspaces) {
    await chrome.storage.sync.set({
      workspaces: [
        { id:'ws_1', name:'Work', color:'blue',
          urls:['https://mail.google.com','https://calendar.google.com'],
          schedule:{ days:[1,2,3,4,5], hour:9, minute:0, endHour:17, endMinute:0 },
          autoCycle:{ intervalSeconds:45 }, autoScroll:{ speed:50 } },
        { id:'ws_2', name:'Personal', color:'green',
          urls:['https://www.google.com'],
          schedule:{ days:[1,2,3,4,5], hour:17, minute:30, endHour:20, endMinute:30 },
          autoCycle:{ intervalSeconds:45 }, autoScroll:{ speed:50 } }
      ],
      activeWorkspace: null
    });
  }
  await registerAllAlarms();
  buildContextMenus();
  resumeAfterRestart();
});

chrome.runtime.onStartup.addListener(async () => {
  buildContextMenus();
  await registerAllAlarms();
  resumeAfterRestart();
});

function buildContextMenus() {
  chrome.contextMenus.removeAll(async () => {
    const { workspaces } = await chrome.storage.sync.get('workspaces');
    if (!workspaces || !workspaces.length) return;
    chrome.contextMenus.create({ id:'tabshift-parent', title:'Add to TabShift workspace', contexts:['all'] });
    for (const ws of workspaces) {
      chrome.contextMenus.create({ id:'tabshift-add-'+ws.id, parentId:'tabshift-parent', title:ws.name, contexts:['all'] });
    }
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!info.menuItemId.startsWith('tabshift-add-')) return;
  const wsId = info.menuItemId.replace('tabshift-add-','');
  const urlToAdd = info.linkUrl || (tab && tab.url) || info.pageUrl;
  if (!urlToAdd || !urlToAdd.startsWith('http')) return;
  const { workspaces } = await chrome.storage.sync.get('workspaces');
  const ws = workspaces && workspaces.find(w => w.id === wsId);
  if (!ws) return;
  if (!ws.urls) ws.urls = [];
  if (!ws.urls.includes(urlToAdd)) {
    ws.urls.push(urlToAdd);
    await chrome.storage.sync.set({ workspaces });
    chrome.notifications.create({ type:'basic', iconUrl:chrome.runtime.getURL('icons/icon48.png'), title:'TabShift', message:'Added to ' + ws.name });
  }
});

async function registerAllAlarms() {
  const all = await chrome.alarms.getAll();
  for (const a of all) {
    if (a.name.startsWith(ALARM_PREFIX)) await chrome.alarms.clear(a.name);
  }
  const { workspaces } = await chrome.storage.sync.get('workspaces');
  if (!workspaces) return;
  for (const ws of workspaces) {
    if (!ws.schedule) continue;
    scheduleWorkspaceAlarm(ws);
    scheduleCurrentStopAlarm(ws);
  }
}

// Schedule next START alarm and its companion STOP alarm for the same day.
function scheduleWorkspaceAlarm(ws) {
  const sch = ws.schedule;
  if (!sch) return;
  const hour = sch.hour; const minute = sch.minute || 0;
  const days = sch.days;
  const now = new Date(); const todayDay = now.getDay();
  let daysUntilNext = null;
  for (let offset = 0; offset <= 7; offset++) {
    const checkDay = (todayDay + offset) % 7;
    if (days.includes(checkDay)) {
      const candidate = new Date(now);
      candidate.setDate(now.getDate() + offset);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate > now) { daysUntilNext = offset; break; }
    }
  }
  if (daysUntilNext === null) return;
  const fireTime = new Date(now);
  fireTime.setDate(now.getDate() + daysUntilNext);
  fireTime.setHours(hour, minute, 0, 0);
  chrome.alarms.create(ALARM_PREFIX + ws.id, { when: fireTime.getTime() });
  // Companion STOP alarm for the same calendar day
  if (sch.endHour !== undefined) {
    const stopTime = new Date(fireTime);
    stopTime.setHours(sch.endHour, sch.endMinute || 0, 0, 0);
    if (stopTime > now) {
      chrome.alarms.create(ALARM_PREFIX + ws.id + '_stop', { when: stopTime.getTime() });
    }
  }
}

// If we are currently inside the schedule window, ensure a STOP alarm exists for today.
function scheduleCurrentStopAlarm(ws) {
  const sch = ws.schedule;
  if (!sch || sch.endHour === undefined) return;
  const now = new Date();
  const days = sch.days; const hour = sch.hour; const minute = sch.minute || 0;
  const endHour = sch.endHour; const endMinute = sch.endMinute || 0;
  if (!days.includes(now.getDay())) return;
  const cur   = now.getHours() * 60 + now.getMinutes();
  const start = hour * 60 + minute;
  const end   = endHour * 60 + endMinute;
  if (cur < start || cur >= end) return;
  const stopTime = new Date(now);
  stopTime.setHours(endHour, endMinute, 0, 0);
  chrome.alarms.get(ALARM_PREFIX + ws.id + '_stop', function(existing) {
    if (!existing) {
      chrome.alarms.create(ALARM_PREFIX + ws.id + '_stop', { when: stopTime.getTime() });
    }
  });
}

const MAX_TOTAL_TABS = 20;

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CYCLE_ALARM) { await cycleNextTab(); return; }

  // Child tab close alarm: tabshift_child_close_<tabId>
  if (alarm.name.startsWith(CHILD_CLOSE_ALARM)) {
    const childTabId = parseInt(alarm.name.replace(CHILD_CLOSE_ALARM, ''), 10);
    if (!isNaN(childTabId)) {
      await closeChildTab(childTabId);
    }
    return;
  }

  if (!alarm.name.startsWith(ALARM_PREFIX)) return;

  // STOP alarm
  if (alarm.name.endsWith('_stop')) {
    const wsId = alarm.name.slice(ALARM_PREFIX.length, alarm.name.length - '_stop'.length);
    const { cycleState } = await chrome.storage.local.get('cycleState');
    if (cycleState && cycleState.workspaceId === wsId) {
      console.log('[TabShift] Schedule end time reached, stopping workspace:', wsId);
      await stopCycling();
    }
    return;
  }

  // START alarm
  const { scheduleEnabled } = await chrome.storage.sync.get('scheduleEnabled');
  if (scheduleEnabled === false) return;
  const wsId = alarm.name.replace(ALARM_PREFIX, '');
  const { workspaces } = await chrome.storage.sync.get('workspaces');
  const ws = workspaces && workspaces.find(w => w.id === wsId);
  if (!ws) return;
  if (!ws.schedule.days.includes(new Date().getDay())) return;
  await switchToWorkspace(wsId);
  scheduleWorkspaceAlarm(ws);
});

// Send message to tab; auto-inject content script if not present.
async function sendScrollMsg(tabId, msg) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch(e) {
    try {
      const tab = await chrome.tabs.get(tabId).catch(function(){ return null; });
      if (!tab || !tab.url || !tab.url.startsWith('http')) return null;
      await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['content/content.js'] });
      await new Promise(function(r){ setTimeout(r, 200); });
    } catch(injectErr) {
      console.warn('[TabShift] inject failed for tab', tabId, injectErr.message);
      return null;
    }
  }
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch(e) {
    console.warn('[TabShift] sendScrollMsg failed for tab', tabId, e.message);
    return null;
  }
}

// When user switches to ANY tab, start scroll if TabShift is running.
// Workspace-only schedule check still applies for workspace tabs.
// Non-workspace tabs (any http/https page) also get scroll when activated.
chrome.tabs.onActivated.addListener(async function(info) {
  var tabId = info.tabId;
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (!cycleState || !cycleState.scrollSpeed || cycleState.scrollSpeed <= 0) return;
  // Schedule enforcement only applies when this tab is in the active workspace.
  if (cycleState.tabIds && cycleState.tabIds.includes(tabId)) {
    const { workspaces } = await chrome.storage.sync.get('workspaces');
    const ws = workspaces && workspaces.find(w => w.id === cycleState.workspaceId);
    if (ws && ws.schedule && ws.schedule.endHour !== undefined && !isWithinSchedule(ws)) {
      console.log('[TabShift] Outside schedule window -- stopping.');
      await stopCycling();
      return;
    }
  }
  // Only scroll http/https pages (not chrome:// or extension pages)
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || !tab.url || !tab.url.startsWith('http')) return;
  } catch(e) { return; }
  setTimeout(async function() {
    const resumeY = (cycleState.scrollPositions && cycleState.scrollPositions[tabId]) || 0;
    await sendScrollMsg(tabId, { type: 'START_SCROLL', scrollY: resumeY, speed: cycleState.scrollSpeed });
  }, 300);
});

// When ANY tab finishes loading, re-send scroll if TabShift is running.
// This handles page refreshes and new navigations in already-open tabs.
chrome.tabs.onUpdated.addListener(async function(tabId, changeInfo, tab) {
  if (changeInfo.status !== 'complete') return;
  if (!tab || !tab.url || !tab.url.startsWith('http')) return;
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (!cycleState || !cycleState.scrollSpeed || cycleState.scrollSpeed <= 0) return;
  // Only re-scroll if this is the active tab (not a background tab loading)
  if (!tab.active) return;
  // Schedule check for workspace tabs
  if (cycleState.tabIds && cycleState.tabIds.includes(tabId)) {
    const { workspaces } = await chrome.storage.sync.get('workspaces');
    const ws = workspaces && workspaces.find(w => w.id === cycleState.workspaceId);
    if (ws && ws.schedule && ws.schedule.endHour !== undefined && !isWithinSchedule(ws)) {
      await stopCycling();
      return;
    }
  }
  const resumeY = (cycleState.scrollPositions && cycleState.scrollPositions[tabId]) || 0;
  await sendScrollMsg(tabId, { type: 'START_SCROLL', scrollY: resumeY, speed: cycleState.scrollSpeed });
});


// After extension reload or Chrome startup, re-send START_SCROLL to the
// currently active tab if there is a saved cycleState with scrollSpeed > 0.
// Also re-creates the CYCLE_ALARM if it was lost.
async function resumeAfterRestart() {
  await new Promise(function(r) { setTimeout(r, 1500); }); // let tabs settle
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (!cycleState || !cycleState.tabIds || !cycleState.tabIds.length) return;
  if (!cycleState.scrollSpeed || cycleState.scrollSpeed <= 0) return;
  // Re-create the cycle alarm if it was lost during reload
  const existingAlarm = await chrome.alarms.get(CYCLE_ALARM);
  if (!existingAlarm && cycleState.intervalSeconds) {
    chrome.alarms.create(CYCLE_ALARM, { delayInMinutes: cycleState.intervalSeconds / 60 });
    console.log('[TabShift] Re-created CYCLE_ALARM after restart');
  }
  // Re-send START_SCROLL to the currently active tab if it is in our workspace
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs && tabs[0];
    if (activeTab && cycleState.tabIds.includes(activeTab.id)) {
      const resumeY = (cycleState.scrollPositions && cycleState.scrollPositions[activeTab.id]) || 0;
      await sendScrollMsg(activeTab.id, { type: 'START_SCROLL', scrollY: resumeY, speed: cycleState.scrollSpeed });
      console.log('[TabShift] Resumed scroll on tab', activeTab.id, 'after restart');
    }
  } catch (e) {
    console.warn('[TabShift] resumeAfterRestart error:', e.message);
  }
}

async function startCyclingWithTabs(workspaceId, tabIds, intervalSeconds, scrollSpeed) {
  await chrome.alarms.clear(CYCLE_ALARM);
  if (!tabIds || tabIds.length <= 1) { console.log('[TabShift] Not enough tabs to cycle.'); return; }
  const secs = Math.max(intervalSeconds || 45, 10);
  const spd  = typeof scrollSpeed === 'number' ? scrollSpeed : 0;
  await chrome.storage.local.set({
    cycleState: { workspaceId: workspaceId, tabIds: tabIds, currentIndex: 0,
      intervalSeconds: secs, scrollSpeed: spd, scrollPositions: {},
      originalTabIds: tabIds.slice(), linkExplorer: {} }
  });
  if (spd > 0) await sendScrollMsg(tabIds[0], { type:'START_SCROLL', scrollY:0, speed:spd });
  chrome.alarms.create(CYCLE_ALARM, { delayInMinutes: secs / 60 });
  chrome.runtime.sendMessage({ type:'CYCLE_STATE_CHANGED', active:true, workspaceId: workspaceId }).catch(function(){});
}

async function stopCycling() {
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (cycleState) {
    // Stop scrolling on current tab
    if (cycleState.scrollSpeed > 0 && cycleState.tabIds && cycleState.tabIds.length) {
      const curTabId = cycleState.tabIds[cycleState.currentIndex || 0];
      await sendScrollMsg(curTabId, { type:'STOP_SCROLL' });
    }
    // Close any open child tabs from Link Explorer and clear their close alarms
    if (cycleState.linkExplorer) {
      for (var parentId in cycleState.linkExplorer) {
        var entry = cycleState.linkExplorer[parentId];
        if (entry && entry.childTabId) {
          try { await chrome.alarms.clear(CHILD_CLOSE_ALARM + entry.childTabId); } catch (e) {}
          try { await chrome.tabs.remove(entry.childTabId); } catch (e) { /* already closed */ }
        }
      }
    }
  }
  await chrome.alarms.clear(CYCLE_ALARM);
  await chrome.storage.local.remove('cycleState');
  chrome.runtime.sendMessage({ type:'CYCLE_STATE_CHANGED', active:false }).catch(function(){});
}

// Close a child tab opened by Link Explorer and remove it from cycle state.
async function closeChildTab(childTabId) {
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (!cycleState) return;

  // Stop scroll on the child before closing
  try { await sendScrollMsg(childTabId, { type: 'STOP_SCROLL' }); } catch (e) {}

  // Close the tab
  try { await chrome.tabs.remove(childTabId); } catch (e) { /* already closed */ }
  console.log('[TabShift] Child tab closed by timer:', childTabId);

  // Remove from tabIds
  if (cycleState.tabIds) {
    var oldLen = cycleState.tabIds.length;
    cycleState.tabIds = cycleState.tabIds.filter(function(id) { return id !== childTabId; });
    // Adjust currentIndex if the removed tab was before or at it
    if (cycleState.tabIds.length < oldLen && cycleState.currentIndex >= cycleState.tabIds.length) {
      cycleState.currentIndex = 0;
    }
  }

  // Clear childTabId from the parent's linkExplorer entry
  if (cycleState.linkExplorer) {
    for (var parentId in cycleState.linkExplorer) {
      var entry = cycleState.linkExplorer[parentId];
      if (entry && entry.childTabId === childTabId) {
        entry.childTabId = null;
      }
    }
  }

  // Remove scroll position entry
  if (cycleState.scrollPositions) delete cycleState.scrollPositions[childTabId];

  await chrome.storage.local.set({ cycleState: cycleState });
}

// ---------------------------------------------------------------------------
// Link Explorer: extract links from a tab via content script
// ---------------------------------------------------------------------------
async function getLinksFromTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId).catch(function() { return null; });
    if (!tab || !tab.url || !tab.url.startsWith('http')) return [];
    // Ensure content script is injected (PING will inject if missing)
    await sendScrollMsg(tabId, { type: 'PING' });
    // Now request links via a promise-based listener
    return await new Promise(function(resolve) {
      var timeout = setTimeout(function() {
        chrome.runtime.onMessage.removeListener(handler);
        resolve([]);
      }, 3000);
      function handler(msg) {
        if (msg && msg.type === 'LINKS_RESULT') {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(handler);
          resolve(msg.links || []);
        }
      }
      chrome.runtime.onMessage.addListener(handler);
      chrome.tabs.sendMessage(tabId, { type: 'GET_LINKS' }).catch(function() {
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(handler);
        resolve([]);
      });
    });
  } catch (e) {
    console.warn('[TabShift] getLinksFromTab error:', e.message);
    return [];
  }
}

// Open the next link for a parent tab's link explorer state.
// readTimeSec controls how long the child tab stays open before auto-closing.
// Returns the updated linkExplorer entry, or null if no links.
async function openNextExplorerLink(parentTabId, explorerEntry, cycleState, readTimeSec) {
  if (!explorerEntry || !explorerEntry.links || !explorerEntry.links.length) return null;

  // If there is still an open child tab, skip -- let the timer close it
  if (explorerEntry.childTabId) {
    try {
      await chrome.tabs.get(explorerEntry.childTabId);
      // Child still alive, don't open another one yet
      return explorerEntry;
    } catch (e) {
      // Tab is gone (manually closed or timer already fired), clean up
      if (cycleState.tabIds) {
        cycleState.tabIds = cycleState.tabIds.filter(function(id) { return id !== explorerEntry.childTabId; });
      }
      explorerEntry.childTabId = null;
    }
  }

  // Global tab cap check
  try {
    var allTabs = await chrome.tabs.query({ currentWindow: true });
    if (allTabs.length >= MAX_TOTAL_TABS) {
      console.log('[TabShift] Tab cap reached (' + allTabs.length + '/' + MAX_TOTAL_TABS + '), skipping child tab');
      return explorerEntry;
    }
  } catch (e) {}

  // Get next link
  var idx = explorerEntry.nextIndex || 0;
  if (idx >= explorerEntry.links.length) {
    idx = 0;
    explorerEntry.exhausted = true;
    console.log('[TabShift] All links visited, looping back to first link');
  }

  var link = explorerEntry.links[idx];
  explorerEntry.nextIndex = idx + 1;
  console.log('[TabShift] Link Explorer: opening link', (idx + 1), 'of', explorerEntry.links.length, ':', link.text);

  // Open the link in a new tab (next to parent)
  try {
    var parentTab = await chrome.tabs.get(parentTabId).catch(function() { return null; });
    var newTab = await chrome.tabs.create({
      url: link.href,
      active: false,
      index: parentTab ? parentTab.index + 1 : undefined
    });
    explorerEntry.childTabId = newTab.id;

    // Add child tab to the workspace tab group if parent is in one
    if (parentTab && parentTab.groupId && parentTab.groupId !== -1) {
      try {
        await chrome.tabs.group({ tabIds: [newTab.id], groupId: parentTab.groupId });
      } catch (e) {
        console.warn('[TabShift] Could not add child to group:', e.message);
      }
    }

    // Insert child tab right after parent in the cycle order
    var parentPos = cycleState.tabIds.indexOf(parentTabId);
    if (parentPos !== -1) {
      cycleState.tabIds.splice(parentPos + 1, 0, newTab.id);
    } else {
      cycleState.tabIds.push(newTab.id);
    }

    // Schedule auto-close alarm for this child tab
    var closeSec = readTimeSec || 300;
    chrome.alarms.create(CHILD_CLOSE_ALARM + newTab.id, { delayInMinutes: closeSec / 60 });
    console.log('[TabShift] Link Explorer opened:', link.text, '-> tab', newTab.id, '(closes in', closeSec + 's)');
    return explorerEntry;
  } catch (e) {
    console.warn('[TabShift] Failed to open explorer link:', e.message);
    return explorerEntry;
  }
}

async function cycleNextTab() {
  const { cycleState } = await chrome.storage.local.get('cycleState');
  if (!cycleState) return;
  const tabIds = cycleState.tabIds; const currentIndex = cycleState.currentIndex;
  const intervalSeconds = cycleState.intervalSeconds; const workspaceId = cycleState.workspaceId;
  const scrollSpeed = cycleState.scrollSpeed;
  const scrollPositions = cycleState.scrollPositions;
  const currentTabId = tabIds[currentIndex];
  const nextIndex    = (currentIndex + 1) % tabIds.length;
  const nextTabId    = tabIds[nextIndex];
  var savedPositions = scrollPositions || {};

  // Initialize linkExplorer state if not present
  if (!cycleState.linkExplorer) cycleState.linkExplorer = {};
  // Track which tabs are the original workspace tabs (not child tabs)
  if (!cycleState.originalTabIds) cycleState.originalTabIds = tabIds.slice();

  if (scrollSpeed > 0) {
    const res = await sendScrollMsg(currentTabId, { type:'STOP_SCROLL' });
    if (res && res.scrollY !== undefined) savedPositions[currentTabId] = res.scrollY;
  }

  // --- Link Explorer ---
  // Only runs if the workspace has linkExplorer enabled.
  const { workspaces: wsListForExplorer } = await chrome.storage.sync.get('workspaces');
  const wsForExplorer = wsListForExplorer && wsListForExplorer.find(w => w.id === workspaceId);
  var linkExplorerEnabled = wsForExplorer && wsForExplorer.linkExplorer && wsForExplorer.linkExplorer.enabled;
  var linkReadTimeSec = (wsForExplorer && wsForExplorer.linkExplorer && wsForExplorer.linkExplorer.readTimeSec) || 300;

  if (linkExplorerEnabled) {
    var isParentTab = cycleState.originalTabIds.indexOf(currentTabId) !== -1;
    var isChildTab = !isParentTab;

    // When LEAVING a CHILD tab: close it immediately (it had its full cycle interval)
    if (isChildTab) {
      // Clear any pending close alarm for this child
      try { await chrome.alarms.clear(CHILD_CLOSE_ALARM + currentTabId); } catch (e) {}
      try { await chrome.tabs.remove(currentTabId); } catch (e) {}
      console.log('[TabShift] Child tab closed after cycle interval:', currentTabId);
      cycleState.tabIds = cycleState.tabIds.filter(function(id) { return id !== currentTabId; });
      if (cycleState.scrollPositions) delete cycleState.scrollPositions[currentTabId];
      // Clear childTabId from parent's explorer entry
      for (var pid in cycleState.linkExplorer) {
        if (cycleState.linkExplorer[pid] && cycleState.linkExplorer[pid].childTabId === currentTabId) {
          cycleState.linkExplorer[pid].childTabId = null;
        }
      }
      // After removing current tab, currentIndex now points to the next tab already
      // so we don't need to advance -- just recalculate
    }

    // When LEAVING a PARENT tab: open the next child link
    if (isParentTab) {
      var explorer = cycleState.linkExplorer[currentTabId];
      if (!explorer) {
        var links = await getLinksFromTab(currentTabId);
        if (links.length > 0) {
          explorer = { links: links, nextIndex: 0, childTabId: null, exhausted: false };
          cycleState.linkExplorer[currentTabId] = explorer;
          console.log('[TabShift] Link Explorer: found', links.length, 'links on tab', currentTabId);
        }
      }
      if (explorer && explorer.links && explorer.links.length > 0) {
        explorer = await openNextExplorerLink(currentTabId, explorer, cycleState, linkReadTimeSec);
        if (explorer) cycleState.linkExplorer[currentTabId] = explorer;
      }
    }
  }

  // Recalculate next index since tabIds may have changed:
  // - Child tab removed at currentIndex -> next tab shifted down to currentIndex
  // - New child tab inserted after parent -> next tab is at currentIndex + 1
  if (!cycleState.tabIds.length) { await stopCycling(); return; }
  var childWasRemoved = linkExplorerEnabled
    && cycleState.originalTabIds
    && cycleState.originalTabIds.indexOf(currentTabId) === -1;
  var newNextIndex;
  if (childWasRemoved) {
    // Child was removed from array, next tab shifted down to currentIndex
    newNextIndex = currentIndex % cycleState.tabIds.length;
  } else {
    newNextIndex = (currentIndex + 1) % cycleState.tabIds.length;
  }
  var newNextTabId = cycleState.tabIds[newNextIndex];

  try {
    await chrome.tabs.update(newNextTabId, { active:true });
    cycleState.currentIndex    = newNextIndex;
    cycleState.scrollPositions = savedPositions;
    await chrome.storage.local.set({ cycleState: cycleState });
  } catch(e) {
    console.warn('[TabShift] Tab gone, refreshing list:', e.message);
    const { workspaces } = await chrome.storage.sync.get('workspaces');
    const ws = workspaces && workspaces.find(w => w.id === workspaceId);
    if (!ws) { await stopCycling(); return; }
    const groups   = await chrome.tabGroups.query({ title: ws.name });
    const allTabs  = await chrome.tabs.query({ currentWindow: true });
    const freshIds = allTabs.filter(t => groups.some(g => g.id === t.groupId)).map(t => t.id);
    if (freshIds.length <= 1) { await stopCycling(); return; }
    cycleState.tabIds = freshIds; cycleState.currentIndex = 0;
    // Preserve originalTabIds -- only keep ones that still exist
    cycleState.originalTabIds = (cycleState.originalTabIds || []).filter(function(id) {
      return freshIds.indexOf(id) !== -1;
    });
    await chrome.storage.local.set({ cycleState: cycleState });
    try { await chrome.tabs.update(freshIds[0], { active:true }); } catch(_) {}
  }
  if (scrollSpeed > 0) {
    const resumeY = savedPositions[newNextTabId] || 0;
    await sendScrollMsg(newNextTabId, { type:'START_SCROLL', scrollY:resumeY, speed:scrollSpeed });
  }
  chrome.alarms.create(CYCLE_ALARM, { delayInMinutes: intervalSeconds / 60 });
}

async function switchToWorkspace(targetId) {
  await stopCycling();
  const { workspaces } = await chrome.storage.sync.get(['workspaces','activeWorkspace']);
  if (!workspaces) return;
  const target = workspaces.find(w => w.id === targetId);
  if (!target) return;
  const result = await openWorkspaceTabs(target);
  const groupId = result.groupId; const tabIds = result.tabIds;
  await closeOtherTabs(groupId);
  await chrome.storage.sync.set({ activeWorkspace: targetId });
  if (tabIds.length > 1) {
    const secs = (target.autoCycle && target.autoCycle.intervalSeconds) || 45;
    const spd  = (target.autoScroll && target.autoScroll.speed) || 0;
    await startCyclingWithTabs(targetId, tabIds, secs, spd);
  }
  chrome.notifications.create({ type:'basic', iconUrl:chrome.runtime.getURL('icons/icon48.png'),
    title:'TabShift', message:'Switched to: ' + target.name });
  chrome.runtime.sendMessage({ type:'WORKSPACE_SWITCHED', workspaceId:targetId }).catch(function(){});
}

async function closeOtherTabs(keepGroupId) {
  try {
    const allTabs = await chrome.tabs.query({ currentWindow:true });
    const toClose = allTabs.filter(t => t.groupId !== keepGroupId).map(t => t.id).filter(Boolean);
    if (toClose.length) await chrome.tabs.remove(toClose);
  } catch(e) { console.warn('[TabShift] closeOtherTabs:', e.message); }
}

async function closeWorkspaceTabs(workspaceId, workspaces) {
  try {
    const ws = workspaces && workspaces.find(w => w.id === workspaceId);
    if (!ws) return;
    const tabs   = await chrome.tabs.query({ currentWindow:true });
    const groups = await chrome.tabGroups.query({ title:ws.name });
    var toClose  = [];
    if (groups.length) {
      const gIds = groups.map(g=>g.id);
      toClose = tabs.filter(t=>gIds.includes(t.groupId));
    }
    const urlMatched = tabs.filter(t => t.groupId===-1 && ws.urls && ws.urls.some(u=>t.url && t.url.startsWith(u)));
    toClose = Array.from(new Set([...toClose, ...urlMatched]));
    const ids = toClose.map(t=>t.id).filter(Boolean);
    if (ids.length) {
      const all = await chrome.tabs.query({ currentWindow:true });
      if (all.length - ids.length < 1) await chrome.tabs.create({ url:'chrome://newtab', active:false });
      await chrome.tabs.remove(ids);
    }
  } catch(e) { console.warn('[TabShift] closeWorkspaceTabs:', e.message); }
}

async function openWorkspaceTabs(ws) {
  if (!ws.urls || !ws.urls.length) return { groupId:-1, tabIds:[] };
  const newTabIds = [];
  for (const url of ws.urls) {
    const tab = await chrome.tabs.create({ url: url, active:false });
    newTabIds.push(tab.id);
  }
  if (!newTabIds.length) return { groupId:-1, tabIds:[] };
  const groupId = await chrome.tabs.group({ tabIds:newTabIds });
  await chrome.tabGroups.update(groupId, { title:ws.name, color:ws.color||'blue', collapsed:false });
  await chrome.tabs.update(newTabIds[0], { active:true });
  return { groupId: groupId, tabIds: newTabIds };
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'cycle-workspace') return;
  const { workspaces, activeWorkspace } = await chrome.storage.sync.get(['workspaces','activeWorkspace']);
  if (!workspaces || !workspaces.length) return;
  const idx  = workspaces.findIndex(w => w.id === activeWorkspace);
  const next = workspaces[(idx + 1) % workspaces.length];
  await switchToWorkspace(next.id);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SWITCH_WORKSPACE') {
    switchToWorkspace(message.workspaceId).then(() => sendResponse({ ok:true }));
    return true;
  }
  if (message.type === 'SAVE_WORKSPACES') {
    chrome.storage.sync.set({ workspaces:message.workspaces }).then(async () => {
      await registerAllAlarms(); await buildContextMenus(); sendResponse({ ok:true });
    });
    return true;
  }
  if (message.type === 'GET_STATE') {
    Promise.all([
      chrome.storage.sync.get(['workspaces','activeWorkspace','scheduleEnabled']),
      chrome.storage.local.get('cycleState')
    ]).then(([sync, local]) => sendResponse(Object.assign({}, sync, { cycleState: local.cycleState || null })));
    return true;
  }
  if (message.type === 'SET_SCHEDULE') {
    if (message.enabled) { registerAllAlarms().then(() => sendResponse({ ok:true })); }
    else {
      chrome.alarms.getAll().then(async (all) => {
        for (const a of all) { if (a.name.startsWith(ALARM_PREFIX)) await chrome.alarms.clear(a.name); }
        sendResponse({ ok:true });
      });
    }
    return true;
  }
  if (message.type === 'START_CYCLE') {
    (async () => {
      const { activeWorkspace, workspaces } = await chrome.storage.sync.get(['activeWorkspace','workspaces']);
      const ws = workspaces && workspaces.find(w => w.id === activeWorkspace);
      if (!ws) { sendResponse({ ok:false, error:'No active workspace' }); return; }
      const groups  = await chrome.tabGroups.query({ title:ws.name });
      const allTabs = await chrome.tabs.query({ currentWindow:true });
      const wsTabs  = allTabs.filter(t => groups.some(g => g.id === t.groupId));
      if (wsTabs.length <= 1) { sendResponse({ ok:false, error:'Need at least 2 tabs to cycle' }); return; }
      const secs = message.intervalSeconds || (ws.autoCycle && ws.autoCycle.intervalSeconds) || 45;
      const spd  = (ws.autoScroll && ws.autoScroll.speed) || 0;
      await startCyclingWithTabs(activeWorkspace, wsTabs.map(t=>t.id), secs, spd);
      sendResponse({ ok:true });
    })();
    return true;
  }
  if (message.type === 'STOP_CYCLE') {
    stopCycling().then(() => sendResponse({ ok:true }));
    return true;
  }
  if (message.type === 'STOP_WORKSPACE') {
    (async () => {
      await stopCycling();
      const { workspaces, activeWorkspace } = await chrome.storage.sync.get(['workspaces','activeWorkspace']);
      if (activeWorkspace) await closeWorkspaceTabs(activeWorkspace, workspaces);
      await chrome.storage.sync.set({ activeWorkspace:null });
      chrome.runtime.sendMessage({ type:'WORKSPACE_STOPPED' }).catch(function(){});
      sendResponse({ ok:true });
    })();
    return true;
  }
  if (message.type === 'START_SCROLL_TAB') {
    (async () => {
      const speed = typeof message.speed === 'number' ? message.speed : 50;
      const tabs  = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab   = tabs && tabs[0];
      if (!tab) { sendResponse({ ok: false, error: 'No active tab' }); return; }
      await sendScrollMsg(tab.id, { type: 'START_SCROLL', scrollY: 0, speed: speed });
      sendResponse({ ok: true, tabId: tab.id });
    })();
    return true;
  }
  if (message.type === 'STOP_SCROLL_TAB') {
    (async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab  = tabs && tabs[0];
      if (!tab) { sendResponse({ ok: false }); return; }
      await sendScrollMsg(tab.id, { type: 'STOP_SCROLL' });
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (message.type === 'GET_CYCLE_STATE') {
    chrome.storage.local.get('cycleState').then(function(data) {
      sendResponse({ cycleState: data.cycleState || null });
    });
    return true;
  }
});
