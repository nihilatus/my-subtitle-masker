'use strict';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';
let creatingOffscreenPromise = null;

async function hasOffscreenDocument() {
  if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) {
    return;
  }
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = (async () => {
    try {
      if (await hasOffscreenDocument()) return;
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['DOM_PARSER'],
        justification: 'Run local ONNX Runtime WebGPU text detection for subtitle masking',
      });
    } finally {
      creatingOffscreenPromise = null;
    }
  })();

  await creatingOffscreenPromise;
}

async function forwardToOffscreen(message) {
  await ensureOffscreenDocument();
  return await chrome.runtime.sendMessage({
    ...message,
    target: 'offscreen',
  });
}

async function closeOffscreenIfOpen() {
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch (err) {
    console.warn('[SubtitleMasker SW] Failed to close offscreen document:', err);
  }
}

// Register listener synchronously at top level (MV3 requirement)
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  // Never intercept messages already targeted at the offscreen document
  if (message.target === 'offscreen') return false;

  if (
    message.type === 'AI_WARMUP' ||
    message.type === 'AI_DETECT_FRAME' ||
    message.type === 'AI_GET_STATUS'
  ) {
    (async () => {
      try {
        const res = await forwardToOffscreen(message);
        sendResponse(res || { ok: false, error: 'Empty response from offscreen engine' });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'AI_RELEASE') {
    (async () => {
      await closeOffscreenIfOpen();
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});
