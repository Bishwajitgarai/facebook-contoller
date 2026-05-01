try {
  (function () {
    // Guard: only one instance per page load
    if (window.__fbUnfollowerActive) return;
    window.__fbUnfollowerActive = true;

    let isRunning       = false;
    let discovered      = new Map(); // name -> true (name is the key, from aria-label)
    let processed       = new Set(); // names attempted this session
    let unfollowedCount = 0;
    let currentRPM      = 12;
    let currentName     = '';
    let lastProgressTime = Date.now();

    // ── Helpers ────────────────────────────────────────────────────
    const ok    = () => { try { return !!(chrome?.runtime?.id); } catch { return false; } };
    const store = (d) => { if (ok()) try { chrome.storage.local.set(d); } catch {} };
    const send  = (m) => { if (ok()) try { chrome.runtime.sendMessage(m, () => chrome.runtime.lastError); } catch {} };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    // ── Status reporter ────────────────────────────────────────────
    function report(text, name, status, reason) {
      send({
        type: 'status',
        found: discovered.size,
        unfollowed: unfollowedCount,
        text,
        name: name || currentName,
        itemStatus: status,
        reason: reason || null
      });
      store({ foundIds: [...discovered.keys()], unfollowedCount });
    }

    // ── Restore unfollowed count across reloads ────────────────────
    chrome.storage.local.get(['isRunning', 'unfollowedCount', 'rpm'], (res) => {
      if (!ok()) return;
      if (res.unfollowedCount) unfollowedCount = res.unfollowedCount;
      if (res.rpm) currentRPM = parseInt(res.rpm);

      scanVisible();
      setInterval(() => { if (ok()) scanVisible(); }, 3000);

      if (res.isRunning) {
        // Auto-resume after reload: always clear processed so we re-attempt
        processed.clear();
        startUnfollowing();
      }
    });

    // ── Message listener ──────────────────────────────────────────
    try {
      if (ok()) chrome.runtime.onMessage.addListener((msg) => {
        if (!ok()) return;
        if (msg.action === 'start') {
          currentRPM = parseInt(msg.rpm) || currentRPM;
          processed.clear(); // ← CRITICAL: fresh start = no stale processed list
          store({ isRunning: true, processedIds: [] });
          startUnfollowing();
        } else if (msg.action === 'stop') {
          store({ isRunning: false });
          stopUnfollowing();
        } else if (msg.action === 'updateRPM') {
          currentRPM = parseInt(msg.rpm);
        }
      });
    } catch {}

    // ── Scan visible "More options for [Name]" buttons ────────────
    function scanVisible() {
      if (!ok()) return;
      document.querySelectorAll('div[aria-label^="More options for "][role="button"]').forEach(btn => {
        const name = btn.getAttribute('aria-label').replace('More options for ', '').trim();
        if (!name || discovered.has(name)) return;
        discovered.set(name, true);
        report('Scanning...', name, 'Found');
      });
    }

    // ── Start / Stop ──────────────────────────────────────────────
    async function startUnfollowing() {
      if (!ok() || isRunning) return;
      isRunning = true;
      lastProgressTime = Date.now();
      report('Scanning...', '', '');
      scrollLoop();
      processLoop();
      stallWatcher();
    }

    function stopUnfollowing() {
      isRunning = false;
      currentName = '';
      report('Stopped', '', '');
    }

    // ── Continuous scroll to reveal more people ───────────────────
    function scrollLoop() {
      if (!ok() || !isRunning) return;
      scanVisible();
      window.scrollBy({ top: 500, behavior: 'smooth' });
      setTimeout(scrollLoop, 4000);
    }

    // ── Main process loop: one person at a time ───────────────────
    async function processLoop() {
      if (!ok() || !isRunning) return;

      // Find a visible button whose name hasn't been processed yet
      const btns = document.querySelectorAll('div[aria-label^="More options for "][role="button"]');
      let target = null;
      for (const btn of btns) {
        const name = btn.getAttribute('aria-label').replace('More options for ', '').trim();
        if (name && !processed.has(name)) {
          target = { btn, name };
          break;
        }
      }

      if (!target) {
        report('⏳ Waiting for more users...', '', '');
        setTimeout(processLoop, 3000);
        return;
      }

      currentName = target.name;
      processed.add(target.name); // mark BEFORE attempting to avoid re-picking on fast loops

      report(`⏳ Unfollowing: ${currentName}`, currentName, 'Processing');

      const result = await clickUnfollow(target.name);

      if (result.success) {
        unfollowedCount++;
        lastProgressTime = Date.now();
        report(`✅ Unfollowed: ${currentName}`, currentName, 'Unfollowed');
      } else {
        report(`❌ Failed: ${currentName}`, currentName, 'Failed', result.reason);
      }

      // RPM throttle (minimum 2 s)
      const delay = Math.max(2000, (60000 / currentRPM) + Math.random() * 1000);
      setTimeout(processLoop, delay);
    }

    // ── Click sequence: More-options → Unfollow → Confirm ─────────
    async function clickUnfollow(name) {
      try {
        // Re-find the button fresh to avoid stale refs
        const btn = document.querySelector(`div[aria-label="More options for ${name}"][role="button"]`);
        if (!btn) return { success: false, reason: 'Button not visible — scrolled away' };

        btn.style.outline = '3px solid #00cfff';
        btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
        await sleep(700);

        // ① Native .click() — triggers React's event handlers
        btn.click();

        // ② Wait for the dialog/popover to appear and find Unfollow
        const unfollowEl = await waitForElement(isUnfollowBtn, 5000);
        btn.style.outline = '';

        if (!unfollowEl) {
          // Close anything that may have opened
          document.body.click();
          return { success: false, reason: 'Unfollow option did not appear in dialog' };
        }

        unfollowEl.click();
        await sleep(700);

        // ③ Handle optional second confirmation dialog
        const confirmEl = findConfirmBtn();
        if (confirmEl) {
          confirmEl.click();
          await sleep(500);
        }

        return { success: true, reason: null };

      } catch (e) {
        return { success: false, reason: 'Exception: ' + (e.message || 'unknown') };
      }
    }

    // ── Wait for a matching element to appear in DOM ──────────────
    function waitForElement(matchFn, timeout) {
      return new Promise((resolve) => {
        // Check immediately
        const immediate = matchFn();
        if (immediate) { resolve(immediate); return; }

        const observer = new MutationObserver(() => {
          const found = matchFn();
          if (found) { observer.disconnect(); clearTimeout(timer); resolve(found); }
        });
        observer.observe(document.body, { childList: true, subtree: true });

        const timer = setTimeout(() => {
          observer.disconnect();
          document.body.click(); // close open overlay
          resolve(null);
        }, timeout);
      });
    }

    // ── Find the "Unfollow" button after dialog opens ─────────────
    function isUnfollowBtn() {
      // Strategy 1: look in menuitems / dialog buttons
      const roles = document.querySelectorAll('[role="menuitem"], [role="dialog"] [role="button"], [role="menu"] [role="button"]');
      for (const el of roles) {
        const t = (el.innerText || '').trim();
        if (t === 'Unfollow' || t.startsWith('Unfollow ')) return el;
      }

      // Strategy 2: find any leaf span with text "Unfollow" and walk up to clickable
      const spans = document.querySelectorAll('span');
      for (const sp of spans) {
        if ((sp.innerText || '').trim() !== 'Unfollow') continue;
        // Walk up to find role=button or role=menuitem
        let p = sp.parentElement;
        while (p && p !== document.body) {
          const role = p.getAttribute('role');
          if (role === 'button' || role === 'menuitem' || role === 'option') return p;
          p = p.parentElement;
        }
        return sp; // fallback: click the span itself
      }
      return null;
    }

    // ── Find confirm-Unfollow button in a secondary dialog ────────
    function findConfirmBtn() {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      for (const d of dialogs) {
        const btns = d.querySelectorAll('[role="button"]');
        for (const b of btns) {
          if ((b.innerText || '').trim() === 'Unfollow') return b;
        }
      }
      return null;
    }

    // ── Stall watchdog: reload if stuck > 90 s ────────────────────
    function stallWatcher() {
      if (!ok() || !isRunning) return;
      if (Date.now() - lastProgressTime > 90000) {
        report('⚠ Stalled — auto-reloading...', '', '');
        store({ isRunning: true });
        setTimeout(() => { if (ok()) location.reload(); }, 1000);
        return;
      }
      setTimeout(stallWatcher, 15000);
    }

  })();
} catch (e) { /* silent */ }
