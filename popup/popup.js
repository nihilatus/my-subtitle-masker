(function initPopup() {
  'use strict';

  const Shared = globalThis.SubtitleMaskerShared;
  const CONTENT_SCRIPT_FILES = [
    'shared/defaults.js',
    'shared/text-detector-core.js',
    'shared/dbnet-postprocess.js',
    'shared/frame-scheduler.js',
    'content/video-tracker.js',
    'content/ai-backend.js',
    'content/subtitle-detector.js',
    'content/overlay.js',
    'content/content.js',
  ];

  const els = {
    statusDot: document.getElementById('statusDot'),
    siteName: document.getElementById('siteName'),
    enabledToggle: document.getElementById('enabledToggle'),
    controlsPanel: document.getElementById('controlsPanel'),
    blurRange: document.getElementById('blurRange'),
    blurValue: document.getElementById('blurValue'),
    opacityRange: document.getElementById('opacityRange'),
    opacityValue: document.getElementById('opacityValue'),
    radiusRange: document.getElementById('radiusRange'),
    radiusValue: document.getElementById('radiusValue'),
    tintGroup: document.getElementById('tintGroup'),
    smartDetectToggle: document.getElementById('smartDetectToggle'),
    smartSubcontrols: document.getElementById('smartSubcontrols'),
    detectModeBadge: document.getElementById('detectModeBadge'),
    detectModeGroup: document.getElementById('detectModeGroup'),
    sensitivityRange: document.getElementById('sensitivityRange'),
    sensitivityValue: document.getElementById('sensitivityValue'),
    sensHintLow: document.getElementById('sensHintLow'),
    sensHintHigh: document.getElementById('sensHintHigh'),
    smartStatusBar: document.getElementById('smartStatusBar'),
    smartStatusText: document.getElementById('smartStatusText'),
    lockedToggle: document.getElementById('lockedToggle'),
    hoverPeekToggle: document.getElementById('hoverPeekToggle'),
    hideWhenPausedToggle: document.getElementById('hideWhenPausedToggle'),
    resetBtn: document.getElementById('resetBtn'),
    unsupportedNotice: document.getElementById('unsupportedNotice'),
    unsupportedDetail: document.getElementById('unsupportedDetail'),
    retryConnectBtn: document.getElementById('retryConnectBtn'),
    disableAllBtn: document.getElementById('disableAllBtn'),
    enabledSitesCount: document.getElementById('enabledSitesCount'),
    enabledSitesList: document.getElementById('enabledSitesList'),
  };

  let activeTabId = null;
  let currentHostname = null;
  let currentHasVideo = false;
  let currentSmartStatus = 'idle';
  let currentBackendInfo = {
    mode: 'ai',
    provider: 'none',
    aiState: 'idle',
    latencyMs: 0,
    error: null,
  };
  let statusRefreshTimer = null;
  let currentSettings = Shared.normalizeSettings(Shared.DEFAULT_SETTINGS);

  function renderSmartStatus() {
    els.smartStatusBar.classList.remove('is-active', 'is-loading', 'is-warning');
    if (!currentSettings.enabled || !currentSettings.smartDetect) {
      els.smartStatusText.textContent = '已關閉';
      return;
    }

    if (currentSmartStatus === 'cors-blocked') {
      els.smartStatusBar.classList.add('is-warning');
      els.smartStatusText.textContent = '跨網域限制，已自動退回固定遮罩';
      return;
    }
    if (currentSmartStatus === 'drm-blocked') {
      els.smartStatusBar.classList.add('is-warning');
      els.smartStatusText.textContent = 'DRM 保護影片，已自動退回固定遮罩';
      return;
    }

    const isAi = currentSettings.detectMode === 'ai';
    if (isAi) {
      if (currentBackendInfo && currentBackendInfo.aiState === 'fallback') {
        els.smartStatusBar.classList.add('is-warning');
        els.smartStatusText.textContent = 'AI 載入異常，已自動退回純 CV 引擎';
        return;
      }
      if (currentBackendInfo && currentBackendInfo.aiState === 'loading') {
        els.smartStatusBar.classList.add('is-loading');
        els.smartStatusText.textContent = 'AI 模型載入暖機中（本地離線）...';
        return;
      }
      if (currentSmartStatus === 'active' && currentBackendInfo && currentBackendInfo.aiState === 'ready') {
        els.smartStatusBar.classList.add('is-active');
        const epLabel = currentBackendInfo.provider === 'webgpu' ? 'WebGPU' : 'CPU WASM';
        const msText =
          currentBackendInfo.latencyMs > 0 ? `・約 ${currentBackendInfo.latencyMs} ms` : '';
        els.smartStatusText.textContent = `AI (${epLabel}) 運作中${msText}`;
        return;
      }
      if (currentSmartStatus === 'active') {
        els.smartStatusBar.classList.add('is-loading');
        els.smartStatusText.textContent = 'AI 引擎初始化中...';
        return;
      }
      els.smartStatusText.textContent = currentHasVideo
        ? 'AI 待命中・播放影片後啟動 WebGPU 偵測'
        : 'AI 待命中・偵測到影片後自動啟動';
      return;
    }

    if (currentSmartStatus === 'active') {
      els.smartStatusBar.classList.add('is-active');
      els.smartStatusText.textContent = '純 CV 運作中・僅模糊有字區塊';
    } else {
      els.smartStatusText.textContent = currentHasVideo
        ? '純 CV 準備中・播放影片後即時貼合'
        : '純 CV 待命中・偵測到影片後自動啟動';
    }
  }

  function renderSiteStatus() {
    if (!currentHostname) return;
    if (!currentSettings.enabled) {
      els.statusDot.classList.remove('is-active');
      els.siteName.textContent = currentHasVideo
        ? `${currentHostname}・未啟用（已偵測影片）`
        : `${currentHostname}・未啟用（新網站預設關閉）`;
      return;
    }

    els.statusDot.classList.toggle('is-active', currentHasVideo);
    els.siteName.textContent = currentHasVideo
      ? `${currentHostname}・已啟用・已偵測影片`
      : `${currentHostname}・已啟用・尚未偵測到影片`;
  }

  function renderUI() {
    els.enabledToggle.checked = currentSettings.enabled;
    els.controlsPanel.classList.toggle('is-disabled', !currentSettings.enabled);

    els.blurRange.value = String(Math.round(currentSettings.blur));
    els.blurValue.textContent = `${Math.round(currentSettings.blur)} px`;

    const pct = Math.round(currentSettings.opacity * 100);
    els.opacityRange.value = String(pct);
    els.opacityValue.textContent = `${pct}%`;

    els.radiusRange.value = String(Math.round(currentSettings.borderRadius));
    els.radiusValue.textContent = `${Math.round(currentSettings.borderRadius)} px`;

    els.smartDetectToggle.checked = currentSettings.smartDetect;
    els.smartSubcontrols.hidden = !currentSettings.smartDetect;
    els.sensitivityRange.value = String(Math.round(currentSettings.detectSensitivity));
    els.sensitivityValue.textContent = String(Math.round(currentSettings.detectSensitivity));

    const isAi = currentSettings.detectMode === 'ai';
    els.detectModeBadge.textContent = isAi ? 'WebGPU AI' : '純 CV';
    els.sensHintLow.textContent = isAi ? '嚴格過濾' : '嚴格（少誤判）';
    els.sensHintHigh.textContent = isAi ? '寬鬆召回' : '寬鬆（高召回）';
    const modeBtns = els.detectModeGroup.querySelectorAll('.mode-btn');
    for (const btn of modeBtns) {
      btn.classList.toggle('is-active', btn.dataset.mode === currentSettings.detectMode);
    }

    els.lockedToggle.checked = currentSettings.locked;
    els.hoverPeekToggle.checked = currentSettings.hoverPeek;
    els.hideWhenPausedToggle.checked = currentSettings.hideWhenPaused;

    const swatches = els.tintGroup.querySelectorAll('.swatch');
    for (const btn of swatches) {
      btn.classList.toggle(
        'is-active',
        btn.dataset.color.toLowerCase() === currentSettings.tintColor.toLowerCase()
      );
    }

    renderSiteStatus();
    renderSmartStatus();
  }

  function showSupported() {
    els.enabledToggle.disabled = false;
    els.controlsPanel.hidden = false;
    els.unsupportedNotice.hidden = true;
    if (els.unsupportedDetail) {
      els.unsupportedDetail.hidden = true;
      els.unsupportedDetail.textContent = '';
    }
  }

  function showUnsupported(reason) {
    els.siteName.textContent = '無法套用此頁面';
    els.statusDot.classList.remove('is-active');
    els.enabledToggle.checked = false;
    els.enabledToggle.disabled = true;
    els.controlsPanel.hidden = true;
    els.unsupportedNotice.hidden = false;
    if (els.unsupportedDetail) {
      if (reason) {
        els.unsupportedDetail.textContent = `診斷訊息：${reason}`;
        els.unsupportedDetail.hidden = false;
      } else {
        els.unsupportedDetail.hidden = true;
        els.unsupportedDetail.textContent = '';
      }
    }
  }

  async function renderEnabledSites() {
    try {
      const all = await chrome.storage.local.get(null);
      const hosts = [];
      for (const [key, value] of Object.entries(all)) {
        if (key.startsWith('site:') && value && value.enabled === true) {
          hosts.push(key.slice('site:'.length));
        }
      }
      hosts.sort((a, b) => a.localeCompare(b));

      els.enabledSitesCount.textContent = String(hosts.length);
      els.enabledSitesList.textContent = '';

      if (hosts.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sites-empty';
        empty.textContent = '尚未啟用任何網站（新網站預設關閉）';
        els.enabledSitesList.appendChild(empty);
        return;
      }

      for (const host of hosts) {
        const row = document.createElement('div');
        row.className = 'site-row';

        const label = document.createElement('span');
        label.className = 'site-row-host';
        label.textContent = host;
        label.title = host;

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'site-row-remove';
        removeBtn.textContent = '✕';
        removeBtn.title = `停用 ${host} 的字幕遮罩`;
        removeBtn.dataset.host = host;

        row.append(label, removeBtn);
        els.enabledSitesList.appendChild(row);
      }
    } catch (err) {
      console.warn('[SubtitleMasker] Failed to list enabled sites:', err);
    }
  }

  async function disableSiteByHost(host) {
    const key = Shared.getSiteStorageKey(host);
    try {
      const stored = await chrome.storage.local.get(key);
      const prev = stored && stored[key] ? stored[key] : Shared.DEFAULT_SETTINGS;
      const next = Shared.normalizeSettings({ ...prev, enabled: false });
      await chrome.storage.local.set({ [key]: next });

      if (currentHostname && currentHostname.toLowerCase() === host.toLowerCase()) {
        currentSettings = next;
        renderUI();
        if (activeTabId !== null) {
          try {
            await chrome.tabs.sendMessage(activeTabId, {
              type: 'UPDATE_SETTINGS',
              patch: { enabled: false },
            });
          } catch (_) {
            // Synced via storage.onChanged
          }
        }
      }
      await renderEnabledSites();
    } catch (err) {
      console.warn('[SubtitleMasker] Failed to disable site:', err);
    }
  }

  async function applyPatch(patch) {
    currentSettings = Shared.normalizeSettings({ ...currentSettings, ...patch });
    renderUI();

    if (currentHostname) {
      const key = Shared.getSiteStorageKey(currentHostname);
      try {
        await chrome.storage.local.set({ [key]: currentSettings });
      } catch (err) {
        console.warn('[SubtitleMasker] Failed to persist settings:', err);
      }
    }

    if (activeTabId !== null) {
      try {
        const res = await chrome.tabs.sendMessage(activeTabId, {
          type: 'UPDATE_SETTINGS',
          patch,
        });
        if (res && typeof res.smartStatus === 'string') {
          currentSmartStatus = res.smartStatus;
        }
        if (res && res.backendInfo) {
          currentBackendInfo = res.backendInfo;
        }
        renderSmartStatus();
      } catch (_) {
        // Content script may not be listening in all frames; storage.onChanged still syncs
      }
    }

    if ('smartDetect' in patch || 'detectMode' in patch || 'enabled' in patch) {
      scheduleSmartStatusRefresh(0);
    }

    if ('enabled' in patch) {
      await renderEnabledSites();
    }
  }

  function scheduleSmartStatusRefresh(attempt = 0) {
    if (statusRefreshTimer !== null) {
      clearTimeout(statusRefreshTimer);
      statusRefreshTimer = null;
    }
    if (activeTabId === null || !currentSettings.enabled || !currentSettings.smartDetect) {
      currentSmartStatus = 'idle';
      renderSmartStatus();
      return;
    }
    const delayMs = attempt === 0 ? 350 : 750;
    statusRefreshTimer = setTimeout(async () => {
      statusRefreshTimer = null;
      if (activeTabId === null) return;
      let gotState = false;
      try {
        const st = await chrome.tabs.sendMessage(activeTabId, { type: 'GET_STATE' }, { frameId: 0 });
        if (st && typeof st.smartStatus === 'string' && st.smartStatus !== 'idle') {
          currentSmartStatus = st.smartStatus;
          if (st.backendInfo) currentBackendInfo = st.backendInfo;
          gotState = true;
        }
      } catch (_) {
        // Ignore and try ping below
      }
      if (!gotState) {
        try {
          const ping = await chrome.tabs.sendMessage(activeTabId, { type: 'PING_VIDEO' });
          if (ping && typeof ping.smartStatus === 'string') {
            currentSmartStatus = ping.smartStatus;
            if (ping.backendInfo) currentBackendInfo = ping.backendInfo;
          }
        } catch (_) {
          // Ignore
        }
      }
      renderSmartStatus();

      // Keep polling briefly while WebGPU AI model finishes initial warmup
      const stillWarming =
        currentSettings.detectMode === 'ai' &&
        currentBackendInfo &&
        (currentBackendInfo.aiState === 'loading' || currentBackendInfo.aiState === 'idle');
      if (stillWarming && attempt < 6) {
        scheduleSmartStatusRefresh(attempt + 1);
      }
    }, delayMs);
  }

  async function resetPosition() {
    await applyPatch({ rect: { ...Shared.DEFAULT_RECT } });
    if (activeTabId !== null) {
      try {
        await chrome.tabs.sendMessage(activeTabId, { type: 'RESET_POSITION' });
      } catch (_) {
        // Handled via storage sync
      }
    }
  }

  function bindEvents() {
    els.enabledToggle.addEventListener('change', () => {
      applyPatch({ enabled: els.enabledToggle.checked });
    });

    els.blurRange.addEventListener('input', () => {
      applyPatch({ blur: Number(els.blurRange.value) });
    });

    els.opacityRange.addEventListener('input', () => {
      applyPatch({ opacity: Number(els.opacityRange.value) / 100 });
    });

    els.radiusRange.addEventListener('input', () => {
      applyPatch({ borderRadius: Number(els.radiusRange.value) });
    });

    els.tintGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.swatch');
      if (!btn || !btn.dataset.color) return;
      applyPatch({ tintColor: btn.dataset.color });
    });

    els.smartDetectToggle.addEventListener('change', () => {
      applyPatch({ smartDetect: els.smartDetectToggle.checked });
    });

    els.detectModeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-btn');
      if (!btn || !btn.dataset.mode) return;
      if (btn.dataset.mode === currentSettings.detectMode) return;
      applyPatch({ detectMode: btn.dataset.mode });
    });

    els.sensitivityRange.addEventListener('input', () => {
      applyPatch({ detectSensitivity: Number(els.sensitivityRange.value) });
    });

    els.lockedToggle.addEventListener('change', () => {
      applyPatch({ locked: els.lockedToggle.checked });
    });

    els.hoverPeekToggle.addEventListener('change', () => {
      applyPatch({ hoverPeek: els.hoverPeekToggle.checked });
    });

    els.hideWhenPausedToggle.addEventListener('change', () => {
      applyPatch({ hideWhenPaused: els.hideWhenPausedToggle.checked });
    });

    els.resetBtn.addEventListener('click', () => {
      resetPosition();
    });

    els.enabledSitesList.addEventListener('click', (e) => {
      const btn = e.target.closest('.site-row-remove');
      if (!btn || !btn.dataset.host) return;
      disableSiteByHost(btn.dataset.host);
    });

    els.retryConnectBtn.addEventListener('click', () => {
      connectActiveTab();
    });

    els.disableAllBtn.addEventListener('click', async () => {
      try {
        const all = await chrome.storage.local.get(null);
        const updates = {};
        for (const [key, value] of Object.entries(all)) {
          if (key.startsWith('site:') && value && typeof value === 'object') {
            updates[key] = Shared.normalizeSettings({ ...value, enabled: false });
          }
        }
        if (Object.keys(updates).length > 0) {
          await chrome.storage.local.set(updates);
        }
        els.disableAllBtn.textContent = '已停用所有網站遮罩 ✓';
        els.disableAllBtn.disabled = true;
        await renderEnabledSites();
      } catch (err) {
        console.warn('[SubtitleMasker] Failed to disable all sites:', err);
      }
    });
  }

  async function queryTabState(tabId) {
    try {
      const topState = await chrome.tabs.sendMessage(tabId, { type: 'GET_STATE' }, { frameId: 0 });
      if (topState && topState.hostname) return topState;
    } catch (_) {
      // Fallback to any frame
    }
    const anyState = await chrome.tabs.sendMessage(tabId, { type: 'GET_STATE' });
    return anyState && anyState.hostname ? anyState : null;
  }

  async function tryInjectContentScripts(tabId) {
    if (!chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
      throw new Error('scripting API unavailable');
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: CONTENT_SCRIPT_FILES,
      });
    } catch (_) {
      // Retry main frame only in case a restricted subframe blocked allFrames injection
      await chrome.scripting.executeScript({
        target: { tabId },
        files: CONTENT_SCRIPT_FILES,
      });
    }
  }

  async function connectActiveTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || tab.id === undefined) {
        showUnsupported('找不到目前作用中的分頁');
        return;
      }
      activeTabId = tab.id;

      let state = null;
      let lastErr = null;
      try {
        state = await queryTabState(activeTabId);
      } catch (err) {
        lastErr = err;
      }

      // If content script isn't loaded yet (e.g. extension just reloaded without refreshing tab),
      // inject on demand using activeTab + scripting and retry.
      if (!state) {
        try {
          await tryInjectContentScripts(activeTabId);
          state = await queryTabState(activeTabId);
        } catch (injectErr) {
          lastErr = injectErr;
        }
      }

      if (!state || !state.hostname) {
        const msg = lastErr && lastErr.message ? lastErr.message : '';
        showUnsupported(msg);
        return;
      }

      currentHostname = state.hostname;
      currentSettings = Shared.normalizeSettings(state.settings);
      currentHasVideo = Boolean(state.hasVideo);
      currentSmartStatus = typeof state.smartStatus === 'string' ? state.smartStatus : 'idle';
      if (state.backendInfo) {
        currentBackendInfo = state.backendInfo;
      }

      if (!currentHasVideo || currentSmartStatus === 'idle') {
        try {
          const ping = await chrome.tabs.sendMessage(activeTabId, { type: 'PING_VIDEO' });
          if (ping && ping.hasVideo) {
            currentHasVideo = true;
            if (typeof ping.smartStatus === 'string' && ping.smartStatus !== 'idle') {
              currentSmartStatus = ping.smartStatus;
            }
            if (ping.backendInfo) {
              currentBackendInfo = ping.backendInfo;
            }
          }
        } catch (_) {
          // No iframe reported a video
        }
      }

      showSupported();
      renderUI();
      if (
        currentSettings.enabled &&
        currentSettings.smartDetect &&
        currentSettings.detectMode === 'ai' &&
        currentBackendInfo &&
        (currentBackendInfo.aiState === 'loading' || currentBackendInfo.aiState === 'idle')
      ) {
        scheduleSmartStatusRefresh(1);
      }
    } catch (err) {
      console.warn('[SubtitleMasker] Popup init failed:', err);
      showUnsupported(err && err.message ? err.message : String(err));
    }
  }

  async function init() {
    bindEvents();
    await renderEnabledSites();
    await connectActiveTab();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
