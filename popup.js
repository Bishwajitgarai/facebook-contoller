let activities = [];
let failCount = 0;

function ts() {
  return new Date().toLocaleTimeString('en-US', { hour12: false });
}

function addLine(who, state, cls, reason) {
  const log = document.getElementById('termLog');
  const el = document.createElement('div');
  el.className = `log-line ${cls}`;

  let sym = '·';
  if (cls === 'ok')   sym = '✓';
  if (cls === 'fail') sym = '✗';
  if (cls === 'info') sym = 'ℹ';
  if (cls === 'proc') sym = '▶';

  el.innerHTML = `
    <span class="ts">${ts()}</span>
    <span class="sym">${sym}</span>
    <span class="who">${who}</span>
    <span class="state">${state}</span>
    ${reason ? `<span class="reason"> ← ${reason}</span>` : ''}
  `;

  log.appendChild(el);
  log.scrollTop = log.scrollHeight;

  // Keep max 100 lines
  while (log.children.length > 100) log.removeChild(log.firstChild);

  // Persist
  activities.unshift({ who, state, cls, reason: reason || null, t: ts() });
  if (activities.length > 80) activities.pop();
  chrome.storage.local.set({ log: activities });
}

function setNow(text) {
  const bar = document.getElementById('nowBar');
  bar.innerHTML = `<span>$</span> ${text}`;
}

function updateUI(found, unfollowed, text, name, status, reason) {
  document.getElementById('foundCount').innerText = found || 0;
  document.getElementById('unfollowCount').innerText = unfollowed || 0;

  const startBtn = document.getElementById('startBtn');
  const stopBtn  = document.getElementById('stopBtn');

  if (text) {
    if (text.includes('Running') || text.includes('Unfollowing') || text.includes('Scanning') || text.includes('Waiting')) {
      startBtn.disabled = true;
      stopBtn.disabled = false;
    } else if (text.includes('Stopped') || text.includes('Ready') || text.includes('idle')) {
      startBtn.disabled = false;
      stopBtn.disabled = true;
    }
    setNow(text.replace(/[⏳✅❌]/g, '').trim());
  }

  if (name && status) {
    const prevFirst = activities[0];
    const isDupe = prevFirst && prevFirst.who === name && prevFirst.state === status;
    if (isDupe) return;

    if (status === 'Unfollowed') {
      addLine(name, 'UNFOLLOWED', 'ok', null);
    } else if (status === 'Found') {
      addLine(name, 'found', 'info', null);
    } else if (status === 'Failed') {
      failCount++;
      document.getElementById('failCount').innerText = failCount;
      addLine(name, 'FAILED', 'fail', reason || 'unknown reason');
    } else if (status === 'Processing') {
      addLine(name, 'processing...', 'proc', null);
    }
  }
}

// ── Restore state ──
chrome.storage.local.get(['isRunning', 'unfollowedCount', 'foundIds', 'rpm', 'log', 'failCount'], (result) => {
  if (result.log) {
    activities = result.log;
    const log = document.getElementById('termLog');
    log.innerHTML = '';
    activities.slice().reverse().forEach(a => {
      addLine(a.who, a.state, a.cls, a.reason);
    });
  }
  if (result.failCount) {
    failCount = result.failCount;
    document.getElementById('failCount').innerText = failCount;
  }

  const found = result.foundIds ? result.foundIds.length : 0;
  const unfollowed = result.unfollowedCount || 0;
  const running = result.isRunning;
  if (result.rpm) document.getElementById('rpmSelect').value = result.rpm;

  document.getElementById('foundCount').innerText = found;
  document.getElementById('unfollowCount').innerText = unfollowed;

  if (running) {
    document.getElementById('startBtn').disabled = true;
    document.getElementById('stopBtn').disabled = false;
    setNow('running — resume in progress');
  }
});

// ── Message pipe ──
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'status') {
    updateUI(message.found, message.unfollowed, message.text, message.name, message.itemStatus, message.reason);
  }
});

// ── RPM change ──
document.getElementById('rpmSelect').addEventListener('change', (e) => {
  const rpm = e.target.value;
  chrome.storage.local.set({ rpm });
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0] && tabs[0].url.includes('facebook.com')) {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'updateRPM', rpm }, () => chrome.runtime.lastError);
    }
  });
});

// ── Start ──
document.getElementById('startBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url.includes('facebook.com')) {
    addLine('ERROR', 'Not on Facebook!', 'fail', null);
    return;
  }
  const rpm = document.getElementById('rpmSelect').value;
  chrome.storage.local.set({ isRunning: true, rpm, failCount: 0 });
  failCount = 0;
  document.getElementById('failCount').innerText = 0;
  document.getElementById('startBtn').disabled = true;
  document.getElementById('stopBtn').disabled = false;
  setNow('starting scan...');
  addLine('system', 'START — RPM=' + rpm, 'info', null);
  chrome.tabs.sendMessage(tab.id, { action: 'start', rpm }, () => chrome.runtime.lastError);
});

// ── Stop ──
document.getElementById('stopBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.storage.local.set({ isRunning: false });
  document.getElementById('startBtn').disabled = false;
  document.getElementById('stopBtn').disabled = true;
  setNow('stopped by user');
  addLine('system', 'STOPPED', 'fail', null);
  if (tab && tab.url.includes('facebook.com')) {
    chrome.tabs.sendMessage(tab.id, { action: 'stop' }, () => chrome.runtime.lastError);
  }
});

// ── Clear log ──
document.getElementById('clearLogBtn').addEventListener('click', () => {
  activities = [];
  failCount = 0;
  chrome.storage.local.set({ log: [], failCount: 0 });
  document.getElementById('failCount').innerText = 0;
  document.getElementById('termLog').innerHTML = '';
  addLine('system', 'log cleared', 'info', null);
});
