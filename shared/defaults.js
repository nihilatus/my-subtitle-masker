(function initSubtitleMaskerShared(root) {
  'use strict';

  const MIN_MASK_WIDTH_RATIO = 0.05;
  const MIN_MASK_HEIGHT_RATIO = 0.03;

  const DEFAULT_RECT = Object.freeze({
    x: 0.12,
    y: 0.78,
    w: 0.76,
    h: 0.16,
  });

  const DETECT_MODES = Object.freeze(['ai', 'cv']);

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    blur: 12,
    opacity: 0.35,
    tintColor: '#000000',
    borderRadius: 8,
    locked: false,
    hoverPeek: true,
    hideWhenPaused: false,
    smartDetect: false,
    detectMode: 'ai',
    detectSensitivity: 55,
    rect: DEFAULT_RECT,
  });

  function getSiteStorageKey(hostname) {
    const clean = (hostname || 'default').trim().toLowerCase() || 'default';
    return `site:${clean}`;
  }

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
  }

  function clampRatioRect(rect) {
    const src = rect || DEFAULT_RECT;
    const w = clamp(Number(src.w), MIN_MASK_WIDTH_RATIO, 1);
    const h = clamp(Number(src.h), MIN_MASK_HEIGHT_RATIO, 1);
    const x = clamp(Number(src.x), 0, 1 - w);
    const y = clamp(Number(src.y), 0, 1 - h);
    return { x, y, w, h };
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
      blur: clamp(src.blur !== undefined ? Number(src.blur) : DEFAULT_SETTINGS.blur, 0, 30),
      opacity: clamp(src.opacity !== undefined ? Number(src.opacity) : DEFAULT_SETTINGS.opacity, 0, 1),
      tintColor: typeof src.tintColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(src.tintColor)
        ? src.tintColor
        : DEFAULT_SETTINGS.tintColor,
      borderRadius: clamp(
        src.borderRadius !== undefined ? Number(src.borderRadius) : DEFAULT_SETTINGS.borderRadius,
        0,
        24
      ),
      locked: typeof src.locked === 'boolean' ? src.locked : DEFAULT_SETTINGS.locked,
      hoverPeek: typeof src.hoverPeek === 'boolean' ? src.hoverPeek : DEFAULT_SETTINGS.hoverPeek,
      hideWhenPaused:
        typeof src.hideWhenPaused === 'boolean'
          ? src.hideWhenPaused
          : DEFAULT_SETTINGS.hideWhenPaused,
      smartDetect:
        typeof src.smartDetect === 'boolean'
          ? src.smartDetect
          : DEFAULT_SETTINGS.smartDetect,
      detectMode:
        typeof src.detectMode === 'string' && DETECT_MODES.includes(src.detectMode)
          ? src.detectMode
          : DEFAULT_SETTINGS.detectMode,
      detectSensitivity: clamp(
        src.detectSensitivity !== undefined
          ? Number(src.detectSensitivity)
          : DEFAULT_SETTINGS.detectSensitivity,
        20,
        90
      ),
      rect: clampRatioRect(src.rect),
    };
  }

  function hexToRgba(hex, alpha) {
    const clean = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#000000';
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    const a = clamp(Number(alpha), 0, 1);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }

  /**
   * Computes the actual rendered video picture rectangle inside a <video> element,
   * accounting for letterboxing/pillarboxing and CSS object-fit.
   *
   * @param {{ left: number, top: number, width: number, height: number }} elemRect
   * @param {number} videoWidth
   * @param {number} videoHeight
   * @param {string} [objectFit='contain']
   * @returns {{ left: number, top: number, width: number, height: number } | null}
   */
  function computeRenderedVideoRect(elemRect, videoWidth, videoHeight, objectFit = 'contain') {
    if (!elemRect || elemRect.width <= 0 || elemRect.height <= 0) {
      return null;
    }

    const fit = (objectFit || 'contain').toLowerCase();
    if (!videoWidth || !videoHeight || fit === 'fill') {
      return {
        left: elemRect.left,
        top: elemRect.top,
        width: elemRect.width,
        height: elemRect.height,
      };
    }

    const videoAspect = videoWidth / videoHeight;
    const elemAspect = elemRect.width / elemRect.height;

    let renderW = elemRect.width;
    let renderH = elemRect.height;

    if (fit === 'none') {
      renderW = videoWidth;
      renderH = videoHeight;
    } else if (fit === 'cover') {
      if (elemAspect > videoAspect) {
        renderW = elemRect.width;
        renderH = renderW / videoAspect;
      } else {
        renderH = elemRect.height;
        renderW = renderH * videoAspect;
      }
    } else {
      // 'contain' or 'scale-down' (standard HTML5 video default)
      if (fit === 'scale-down' && videoWidth <= elemRect.width && videoHeight <= elemRect.height) {
        renderW = videoWidth;
        renderH = videoHeight;
      } else if (elemAspect > videoAspect) {
        // Pillarbox (black bars on left & right)
        renderH = elemRect.height;
        renderW = renderH * videoAspect;
      } else {
        // Letterbox (black bars on top & bottom)
        renderW = elemRect.width;
        renderH = renderW / videoAspect;
      }
    }

    return {
      left: elemRect.left + (elemRect.width - renderW) / 2,
      top: elemRect.top + (elemRect.height - renderH) / 2,
      width: renderW,
      height: renderH,
    };
  }

  /**
   * Converts normalized ratio rect (0..1) relative to renderedRect into viewport pixels.
   */
  function ratioRectToPixels(ratioRect, renderedRect) {
    const r = clampRatioRect(ratioRect);
    return {
      left: renderedRect.left + r.x * renderedRect.width,
      top: renderedRect.top + r.y * renderedRect.height,
      width: r.w * renderedRect.width,
      height: r.h * renderedRect.height,
    };
  }

  /**
   * Converts viewport pixel rect back into normalized ratio rect (0..1) relative to renderedRect.
   */
  function pixelsToRatioRect(pixelRect, renderedRect) {
    if (!renderedRect || renderedRect.width <= 0 || renderedRect.height <= 0) {
      return { ...DEFAULT_RECT };
    }
    return clampRatioRect({
      x: (pixelRect.left - renderedRect.left) / renderedRect.width,
      y: (pixelRect.top - renderedRect.top) / renderedRect.height,
      w: pixelRect.width / renderedRect.width,
      h: pixelRect.height / renderedRect.height,
    });
  }

  const api = {
    MIN_MASK_WIDTH_RATIO,
    MIN_MASK_HEIGHT_RATIO,
    DETECT_MODES,
    DEFAULT_RECT,
    DEFAULT_SETTINGS,
    getSiteStorageKey,
    clamp,
    clampRatioRect,
    normalizeSettings,
    hexToRgba,
    computeRenderedVideoRect,
    ratioRectToPixels,
    pixelsToRatioRect,
  };

  root.SubtitleMaskerShared = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
