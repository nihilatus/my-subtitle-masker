(function initSubtitleMaskerContent(root) {
  'use strict';

  if (root.__subtitleMaskerInitialized) return;
  root.__subtitleMaskerInitialized = true;

  const Shared = root.SubtitleMaskerShared;
  const VideoTracker = root.SubtitleMaskerVideoTracker;
  const MaskOverlay = root.SubtitleMaskerOverlay;
  const DetectorMod = root.SubtitleMaskerDetector;

  function resolveSiteHostname() {
    try {
      if (window !== window.top && document.referrer) {
        const refHost = new URL(document.referrer).hostname;
        if (refHost) return refHost;
      }
    } catch (_) {
      // Fallback to current frame hostname
    }
    return window.location.hostname || 'local-file';
  }

  function isExtensionContextValid() {
    try {
      return Boolean(chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  const siteHostname = resolveSiteHostname();
  const storageKey = Shared.getSiteStorageKey(siteHostname);

  let currentSettings = Shared.normalizeSettings(Shared.DEFAULT_SETTINGS);
  let overlay = null;
  let tracker = null;
  let detector = null;
  let activeVideo = null;
  let hasActiveVideo = false;
  let currentSmartStatus = 'idle';
  let currentBackendInfo = {
    mode: 'ai',
    provider: 'none',
    aiState: 'idle',
    latencyMs: 0,
    error: null,
  };
  let saveTimer = null;
  let contextGuardTimer = null;
  let tornDown = false;

  function syncDetector() {
    if (!detector) return;
    detector.update({
      video: activeVideo,
      settings: currentSettings,
    });
  }

  function activate() {
    if (!ensureAlive() || overlay || tracker) return;

    overlay = new MaskOverlay({
      onSettingsChange(nextSettings) {
        if (!ensureAlive()) return;
        currentSettings = Shared.normalizeSettings(nextSettings);
        scheduleSave(currentSettings);
        if (!currentSettings.enabled) {
          deactivate();
        } else {
          syncDetector();
        }
      },
      onInteractionChange(interacting) {
        if (detector) {
          detector.setInteractionPaused(interacting);
        }
      },
    });
    overlay.setSettings(currentSettings);

    if (DetectorMod && typeof DetectorMod.SubtitleDetectorController === 'function') {
      detector = new DetectorMod.SubtitleDetectorController(({ status, boxes, backendInfo }) => {
        if (!ensureAlive()) return;
        currentSmartStatus = status || 'idle';
        if (backendInfo) {
          currentBackendInfo = backendInfo;
        }
        if (overlay) {
          overlay.updateSmartDetection({ status: currentSmartStatus, boxes });
        }
      });
    }

    tracker = new VideoTracker(({ video, renderedRect, fullscreenElement, isPlaying }) => {
      if (!ensureAlive()) return;
      activeVideo = video && renderedRect ? video : null;
      hasActiveVideo = Boolean(activeVideo);
      if (overlay) {
        overlay.updateVideoLayout({ renderedRect, fullscreenElement, isPlaying });
      }
      syncDetector();
    });
    tracker.start();

    if (contextGuardTimer === null) {
      contextGuardTimer = setInterval(() => {
        ensureAlive();
      }, 2000);
    }
  }

  function deactivate() {
    if (contextGuardTimer !== null) {
      clearInterval(contextGuardTimer);
      contextGuardTimer = null;
    }
    if (detector) {
      detector.destroy();
      detector = null;
    }
    if (tracker) {
      tracker.destroy();
      tracker = null;
    }
    if (overlay) {
      overlay.destroy();
      overlay = null;
    }
    activeVideo = null;
    hasActiveVideo = false;
    currentSmartStatus = 'idle';
    currentBackendInfo = {
      mode: currentSettings.detectMode || 'ai',
      provider: 'none',
      aiState: 'idle',
      latencyMs: 0,
      error: null,
    };
  }

  function syncActivation() {
    if (currentSettings.enabled) {
      if (!overlay || !tracker) {
        activate();
      } else {
        overlay.setSettings(currentSettings);
        syncDetector();
      }
    } else {
      deactivate();
    }
  }

  function teardown() {
    if (tornDown) return;
    tornDown = true;
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    deactivate();
    root.__subtitleMaskerInitialized = false;
  }

  function ensureAlive() {
    if (tornDown) return false;
    if (!isExtensionContextValid()) {
      teardown();
      return false;
    }
    return true;
  }

  function detectVideoQuick() {
    if (tracker) return hasActiveVideo;
    return Boolean(document.querySelector('video'));
  }

  function scheduleSave(settings) {
    if (!ensureAlive()) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      if (!ensureAlive()) return;
      try {
        await chrome.storage.local.set({ [storageKey]: settings });
      } catch (err) {
        if (!isExtensionContextValid()) {
          teardown();
        } else {
          console.warn('[SubtitleMasker] Failed to save settings:', err);
        }
      }
    }, 200);
  }

  async function loadInitialSettings() {
    if (!ensureAlive()) return;
    try {
      const stored = await chrome.storage.local.get(storageKey);
      if (stored && stored[storageKey]) {
        currentSettings = Shared.normalizeSettings(stored[storageKey]);
      } else {
        currentSettings = Shared.normalizeSettings(Shared.DEFAULT_SETTINGS);
      }
      syncActivation();
    } catch (err) {
      if (!isExtensionContextValid()) {
        teardown();
      } else {
        console.warn('[SubtitleMasker] Failed to load settings:', err);
      }
    }
  }

  // Sync changes from popup or other tabs of the same site
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (!ensureAlive()) return;
    if (areaName !== 'local' || !changes[storageKey]) return;
    const next = changes[storageKey].newValue;
    currentSettings = Shared.normalizeSettings(next || Shared.DEFAULT_SETTINGS);
    syncActivation();
  });

  // Handle direct messages from popup
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!ensureAlive() || !message || typeof message.type !== 'string') return false;

    if (message.type === 'GET_STATE') {
      sendResponse({
        hostname: siteHostname,
        hasVideo: detectVideoQuick(),
        smartStatus: currentSmartStatus,
        backendInfo: currentBackendInfo,
        settings: currentSettings,
      });
      return false;
    }

    if (message.type === 'PING_VIDEO') {
      if (detectVideoQuick()) {
        sendResponse({
          hasVideo: true,
          smartStatus: currentSmartStatus,
          backendInfo: currentBackendInfo,
        });
      }
      return false;
    }

    if (message.type === 'UPDATE_SETTINGS') {
      (async () => {
        try {
          currentSettings = Shared.normalizeSettings({
            ...currentSettings,
            ...(message.patch || {}),
          });
          syncActivation();
          await chrome.storage.local.set({ [storageKey]: currentSettings });
          sendResponse({
            ok: true,
            settings: currentSettings,
            smartStatus: currentSmartStatus,
            backendInfo: currentBackendInfo,
          });
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'RESET_POSITION') {
      (async () => {
        try {
          currentSettings = Shared.normalizeSettings({
            ...currentSettings,
            rect: { ...Shared.DEFAULT_RECT },
          });
          syncActivation();
          await chrome.storage.local.set({ [storageKey]: currentSettings });
          sendResponse({ ok: true, settings: currentSettings });
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        }
      })();
      return true;
    }

    return false;
  });

  loadInitialSettings();
})(typeof globalThis !== 'undefined' ? globalThis : window);
