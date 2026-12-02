(function initMaskOverlay(root) {
  'use strict';

  const Shared = root.SubtitleMaskerShared;

  const OVERLAY_STYLES = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    .mask {
      position: absolute;
      display: none;
      pointer-events: auto;
      cursor: move;
      user-select: none;
      touch-action: none;
      backdrop-filter: blur(var(--sm-blur, 12px));
      -webkit-backdrop-filter: blur(var(--sm-blur, 12px));
      background-color: var(--sm-bg, rgba(0, 0, 0, 0.35));
      border-radius: var(--sm-radius, 8px);
      border: 1.5px dashed rgba(255, 255, 255, 0.42);
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
      transition: backdrop-filter 160ms ease, -webkit-backdrop-filter 160ms ease,
                  background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
    }

    .mask.is-visible {
      display: block;
    }

    .mask.is-interacting {
      transition: none;
      border-color: rgba(129, 140, 248, 0.95);
      box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.35), 0 8px 24px rgba(0, 0, 0, 0.35);
    }

    .mask.is-locked {
      pointer-events: none;
      border-color: transparent;
      box-shadow: none;
      cursor: default;
    }

    .mask.is-peeking {
      backdrop-filter: blur(0px);
      -webkit-backdrop-filter: blur(0px);
      background-color: rgba(0, 0, 0, 0.04);
    }

    /* Smart multi-box mode: outer .mask acts as ROI container, inner chips blur text only */
    .mask.is-smart-active {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      background-color: rgba(99, 102, 241, 0.06);
      border-color: rgba(129, 140, 248, 0.72);
      box-shadow: none;
    }

    .mask.is-smart-active.is-locked {
      background-color: transparent;
      border-color: transparent;
    }

    .mask.is-smart-active.is-peeking {
      background-color: rgba(99, 102, 241, 0.04);
    }

    .mask.is-smart-active.is-locked.is-peeking {
      background-color: transparent;
    }

    .roi-tag {
      position: absolute;
      top: 4px;
      left: 6px;
      display: none;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(129, 140, 248, 0.45);
      color: #c7d2fe;
      font-size: 10px;
      font-weight: 500;
      letter-spacing: 0.02em;
      pointer-events: none;
      user-select: none;
      z-index: 2;
    }

    .mask.is-smart-active:not(.is-locked) .roi-tag {
      display: inline-block;
    }

    .smart-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      border-radius: inherit;
      z-index: 1;
      display: none;
      contain: layout style;
    }

    .mask.is-smart-active .smart-layer {
      display: block;
    }

    /* Keeps Chromium's Skia backdrop-filter pass warm over <video> while blur > 0 so new
       subtitles never wait 2-3 frames for Windows DirectComposition hardware-overlay demotion. */
    .smart-compositor-warm {
      position: absolute;
      left: 0;
      top: 0;
      width: 4px;
      height: 4px;
      pointer-events: none;
      opacity: 0.01;
      background-color: rgba(0, 0, 0, 0.01);
      backdrop-filter: blur(1px);
      -webkit-backdrop-filter: blur(1px);
      transform: translateZ(0);
    }

    .mask.is-no-blur .smart-compositor-warm {
      display: none;
    }

    .smart-chip {
      position: absolute;
      pointer-events: none;
      border-radius: var(--sm-radius, 8px);
      backdrop-filter: blur(var(--sm-blur, 12px));
      -webkit-backdrop-filter: blur(var(--sm-blur, 12px));
      background-color: var(--sm-bg, rgba(0, 0, 0, 0.35));
      opacity: 0;
      visibility: hidden;
      transform: translateZ(0);
      transition: opacity 120ms ease, visibility 0ms linear 120ms;
      will-change: opacity;
    }

    .mask.is-no-blur .smart-chip {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }

    /* Zero transition on appearance so newly detected subtitles hit full blur on frame 0 */
    .smart-chip.is-active {
      opacity: 1;
      visibility: visible;
      transition: none;
    }

    .mask.is-peeking .smart-chip.is-active {
      backdrop-filter: blur(0px);
      -webkit-backdrop-filter: blur(0px);
      background-color: rgba(0, 0, 0, 0.04);
      transition: backdrop-filter 140ms ease, -webkit-backdrop-filter 140ms ease,
                  background-color 140ms ease;
    }

    .tb-badge {
      display: none;
      padding: 2px 6px;
      border-radius: 6px;
      background: rgba(245, 158, 11, 0.2);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: #fde68a;
      font-size: 10.5px;
      font-weight: 500;
      cursor: help;
    }

    .tb-badge.is-visible {
      display: inline-flex;
      align-items: center;
    }

    .mask.is-locked .handle {
      display: none;
    }

    /* 8-direction resize handles */
    .handle {
      position: absolute;
      z-index: 2;
      pointer-events: auto;
    }

    .handle-n  { top: -5px; left: 10px; right: 10px; height: 10px; cursor: ns-resize; }
    .handle-s  { bottom: -5px; left: 10px; right: 10px; height: 10px; cursor: ns-resize; }
    .handle-w  { left: -5px; top: 10px; bottom: 10px; width: 10px; cursor: ew-resize; }
    .handle-e  { right: -5px; top: 10px; bottom: 10px; width: 10px; cursor: ew-resize; }

    .handle-nw, .handle-ne, .handle-sw, .handle-se {
      width: 14px;
      height: 14px;
    }
    .handle-nw { top: -6px; left: -6px; cursor: nwse-resize; }
    .handle-ne { top: -6px; right: -6px; cursor: nesw-resize; }
    .handle-sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
    .handle-se { bottom: -6px; right: -6px; cursor: nwse-resize; }

    .handle-nw::after, .handle-ne::after, .handle-sw::after, .handle-se::after {
      content: "";
      position: absolute;
      inset: 3px;
      border-radius: 50%;
      background: #ffffff;
      border: 1.5px solid #6366f1;
      opacity: 0.85;
      transition: transform 120ms ease, opacity 120ms ease;
    }

    .handle-nw:hover::after, .handle-ne:hover::after,
    .handle-sw:hover::after, .handle-se:hover::after {
      transform: scale(1.25);
      opacity: 1;
    }

    /* Floating mini-toolbar (great for fullscreen adjustments) */
    .toolbar {
      position: absolute;
      display: none;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.88);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
      color: #f8fafc;
      font-size: 12px;
      pointer-events: auto;
      white-space: nowrap;
      user-select: none;
      z-index: 3;
    }

    .toolbar.is-visible {
      display: flex;
    }

    .tb-group {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .tb-label {
      color: #cbd5e1;
      font-size: 11px;
      font-weight: 500;
    }

    .tb-slider {
      width: 64px;
      height: 4px;
      accent-color: #818cf8;
      cursor: pointer;
    }

    .tb-divider {
      width: 1px;
      height: 16px;
      background: rgba(255, 255, 255, 0.16);
    }

    .tb-btn {
      appearance: none;
      border: 1px solid transparent;
      background: rgba(255, 255, 255, 0.08);
      color: #e2e8f0;
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .tb-btn:hover {
      background: rgba(255, 255, 255, 0.18);
      color: #ffffff;
    }

    .tb-btn.is-active {
      background: rgba(99, 102, 241, 0.35);
      border-color: rgba(129, 140, 248, 0.7);
      color: #ffffff;
    }

    /* Subtle auto-hiding unlock pill when locked */
    .unlock-pill {
      position: absolute;
      display: none;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.75);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 255, 255, 0.18);
      color: #e2e8f0;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      pointer-events: auto;
      user-select: none;
      opacity: 0;
      transition: opacity 220ms ease, background 120ms ease;
      z-index: 3;
    }

    .unlock-pill.is-mounted {
      display: inline-flex;
    }

    .unlock-pill.is-shown {
      opacity: 0.92;
    }

    .unlock-pill:hover {
      opacity: 1;
      background: rgba(99, 102, 241, 0.85);
      color: #ffffff;
    }
  `;

  const MAX_SMART_CHIPS = 8;

  class MaskOverlay {
    constructor(callbacks) {
      this.callbacks = callbacks;
      this.settings = Shared.normalizeSettings(Shared.DEFAULT_SETTINGS);
      this.renderedRect = null;
      this.fullscreenElement = null;
      this.isPlaying = false;
      this.isInteracting = false;
      this.isPeeking = false;
      this.smartStatus = 'idle';
      this.smartBoxes = [];
      this.smartChipEls = [];
      this.smartRenderRaf = null;
      this.pointerMoveRaf = null;
      this.lastPointer = null;
      this.unlockHideTimer = null;

      // Clean up any stale overlay hosts left behind by a previous extension reload
      try {
        const staleHosts = document.querySelectorAll('subtitle-masker-host');
        for (const stale of staleHosts) {
          stale.remove();
        }
      } catch (_) {
        // Ignore if DOM not ready
      }

      this.host = document.createElement('subtitle-masker-host');
      this.shadow = this.host.attachShadow({ mode: 'open' });

      this.buildDOM();
      this.mountToContainer(document.body || document.documentElement);
      this.attachEvents();
    }

    buildDOM() {
      const style = document.createElement('style');
      style.textContent = OVERLAY_STYLES;
      this.shadow.appendChild(style);

      // Mask element
      this.maskEl = document.createElement('div');
      this.maskEl.className = 'mask';
      this.maskEl.setAttribute('aria-label', '字幕模糊遮罩');

      // Smart multi-box layer, compositor warm-up sentinel, & pooled chip elements
      this.smartLayerEl = document.createElement('div');
      this.smartLayerEl.className = 'smart-layer';
      this.compositorWarmEl = document.createElement('div');
      this.compositorWarmEl.className = 'smart-compositor-warm';
      this.compositorWarmEl.setAttribute('aria-hidden', 'true');
      this.smartLayerEl.appendChild(this.compositorWarmEl);
      this.smartChipEls = [];
      for (let i = 0; i < MAX_SMART_CHIPS; i += 1) {
        const chip = document.createElement('div');
        chip.className = 'smart-chip';
        this.smartLayerEl.appendChild(chip);
        this.smartChipEls.push(chip);
      }
      this.maskEl.appendChild(this.smartLayerEl);

      // Subtle ROI label shown only while unlocked in smart mode
      this.roiTagEl = document.createElement('span');
      this.roiTagEl.className = 'roi-tag';
      this.roiTagEl.textContent = '智慧偵測區 (ROI)';
      this.maskEl.appendChild(this.roiTagEl);

      const dirs = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
      for (const dir of dirs) {
        const handle = document.createElement('div');
        handle.className = `handle handle-${dir}`;
        handle.dataset.dir = dir;
        this.maskEl.appendChild(handle);
      }

      // Floating mini-toolbar
      this.toolbarEl = document.createElement('div');
      this.toolbarEl.className = 'toolbar';

      this.blurSlider = this.createSliderGroup('模糊', 0, 30, 1, this.settings.blur, (val) => {
        this.emitPatch({ blur: val });
      });
      this.opacitySlider = this.createSliderGroup(
        '透明',
        0,
        100,
        1,
        Math.round(this.settings.opacity * 100),
        (val) => {
          this.emitPatch({ opacity: val / 100 });
        }
      );

      this.smartBtn = this.createButton('貼字', '智慧貼字偵測：僅模糊框內有字的地方', () => {
        this.emitPatch({ smartDetect: !this.settings.smartDetect });
      });
      this.fallbackBadgeEl = document.createElement('span');
      this.fallbackBadgeEl.className = 'tb-badge';
      this.fallbackBadgeEl.textContent = '受限退回';
      this.fallbackBadgeEl.title = '此影片受跨網域或 DRM 保護，已自動退回固定遮罩';

      this.peekBtn = this.createButton('偷看', '滑鼠懸停時暫時顯示原字幕', () => {
        this.emitPatch({ hoverPeek: !this.settings.hoverPeek });
      });
      this.lockBtn = this.createButton('鎖定', '鎖定遮罩，點擊穿透回影片', () => {
        this.emitPatch({ locked: true });
      });
      this.resetBtn = this.createButton('重設', '恢復預設字幕區位置', () => {
        this.emitPatch({ rect: { ...Shared.DEFAULT_RECT } });
      });
      this.hideBtn = this.createButton('隱藏', '暫時關閉遮罩', () => {
        this.emitPatch({ enabled: false });
      });

      this.toolbarEl.append(
        this.blurSlider.group,
        this.opacitySlider.group,
        this.createDivider(),
        this.smartBtn,
        this.fallbackBadgeEl,
        this.peekBtn,
        this.lockBtn,
        this.resetBtn,
        this.hideBtn
      );

      // Unlock pill (shown on mouse movement over video when locked)
      this.unlockPillEl = document.createElement('button');
      this.unlockPillEl.type = 'button';
      this.unlockPillEl.className = 'unlock-pill';
      this.unlockPillEl.textContent = '🔓 解鎖遮罩';
      this.unlockPillEl.title = '解鎖以調整字幕遮罩位置、大小與模糊度';

      this.shadow.append(this.maskEl, this.toolbarEl, this.unlockPillEl);
    }

    createSliderGroup(labelText, min, max, step, value, onInput) {
      const group = document.createElement('label');
      group.className = 'tb-group';

      const span = document.createElement('span');
      span.className = 'tb-label';
      span.textContent = labelText;

      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'tb-slider';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);
      input.addEventListener('input', () => onInput(Number(input.value)));

      group.append(span, input);
      return { group, input };
    }

    createButton(label, title, onClick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tb-btn';
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return btn;
    }

    createDivider() {
      const div = document.createElement('div');
      div.className = 'tb-divider';
      return div;
    }

    mountToContainer(container) {
      if (!container || this.host.parentElement === container) return;
      container.appendChild(this.host);
    }

    resolveMountTarget(fullscreenElement) {
      if (fullscreenElement && fullscreenElement.tagName !== 'VIDEO') {
        return fullscreenElement;
      }
      return document.body || document.documentElement;
    }

    attachEvents() {
      // Stop toolbar pointer events from triggering video clicks or mask drags
      this.toolbarEl.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.toolbarEl.addEventListener('click', (e) => e.stopPropagation());

      this.unlockPillEl.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.unlockPillEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.emitPatch({ locked: false });
      });

      // Drag and resize on mask
      this.maskEl.addEventListener('pointerdown', (e) => this.handlePointerDown(e));

      // Window-level pointermove for hover-to-peek (works even when locked/pointer-events:none)
      // and for auto-showing the unlock pill inside fullscreen
      this._boundPointerMove = (e) => {
        this.lastPointer = { x: e.clientX, y: e.clientY };
        if (this.pointerMoveRaf === null) {
          this.pointerMoveRaf = requestAnimationFrame(() => {
            this.pointerMoveRaf = null;
            this.processPointerHover();
          });
        }
      };
      window.addEventListener('pointermove', this._boundPointerMove, { passive: true });
    }

    destroy() {
      window.removeEventListener('pointermove', this._boundPointerMove);
      if (this.pointerMoveRaf !== null) cancelAnimationFrame(this.pointerMoveRaf);
      if (this.smartRenderRaf !== null) cancelAnimationFrame(this.smartRenderRaf);
      if (this.unlockHideTimer !== null) clearTimeout(this.unlockHideTimer);
      this.host.remove();
    }

    isSmartActive() {
      return Boolean(this.settings.smartDetect && this.smartStatus === 'active');
    }

    isSmartFallback() {
      return Boolean(
        this.settings.smartDetect &&
          (this.smartStatus === 'cors-blocked' || this.smartStatus === 'drm-blocked')
      );
    }

    updateSmartDetection({ status, boxes }) {
      const prevActive = this.isSmartActive();
      const prevFallback = this.isSmartFallback();
      this.smartStatus = status || 'idle';
      this.smartBoxes = Array.isArray(boxes) ? boxes : [];

      // Apply immediately (already called inside requestVideoFrameCallback/rAF before paint)
      // so new subtitles are blurred on the exact same vsync frame with zero spoiler flash.
      if (this.smartRenderRaf !== null) {
        cancelAnimationFrame(this.smartRenderRaf);
        this.smartRenderRaf = null;
      }
      if (prevActive !== this.isSmartActive() || prevFallback !== this.isSmartFallback()) {
        this.render();
      } else {
        this.renderSmartChips();
      }
      if (this.lastPointer) {
        this.processPointerHover();
      }
    }

    renderSmartChips() {
      const active = this.isSmartActive();
      const count = active ? Math.min(this.smartBoxes.length, this.smartChipEls.length) : 0;

      for (let i = 0; i < this.smartChipEls.length; i += 1) {
        const chip = this.smartChipEls[i];
        if (i < count) {
          const b = this.smartBoxes[i];
          chip.style.left = `${(b.x * 100).toFixed(2)}%`;
          chip.style.top = `${(b.y * 100).toFixed(2)}%`;
          chip.style.width = `${(b.w * 100).toFixed(2)}%`;
          chip.style.height = `${(b.h * 100).toFixed(2)}%`;
          chip.classList.add('is-active');
        } else {
          chip.classList.remove('is-active');
        }
      }
    }

    emitPatch(patch) {
      this.settings = Shared.normalizeSettings({ ...this.settings, ...patch });
      this.render();
      if (this.callbacks && typeof this.callbacks.onSettingsChange === 'function') {
        this.callbacks.onSettingsChange(this.settings);
      }
    }

    setSettings(newSettings) {
      this.settings = Shared.normalizeSettings(newSettings);
      this.render();
    }

    updateVideoLayout({ renderedRect, fullscreenElement, isPlaying }) {
      this.renderedRect = renderedRect;
      this.fullscreenElement = fullscreenElement;
      if (typeof isPlaying === 'boolean') {
        this.isPlaying = isPlaying;
      }

      const target = this.resolveMountTarget(fullscreenElement);
      this.mountToContainer(target);

      this.render();
    }

    handlePointerDown(e) {
      if (this.settings.locked || !this.renderedRect || e.button !== 0) return;

      e.preventDefault();
      e.stopPropagation();

      const handleDir = e.target && e.target.dataset ? e.target.dataset.dir : null;
      const mode = handleDir ? 'resize' : 'drag';

      const startX = e.clientX;
      const startY = e.clientY;
      const startPixels = Shared.ratioRectToPixels(this.settings.rect, this.renderedRect);
      const rendered = { ...this.renderedRect };

      this.isInteracting = true;
      this.setPeeking(false);
      this.maskEl.classList.add('is-interacting');
      if (this.callbacks && typeof this.callbacks.onInteractionChange === 'function') {
        this.callbacks.onInteractionChange(true);
      }

      const minW = Shared.MIN_MASK_WIDTH_RATIO * rendered.width;
      const minH = Shared.MIN_MASK_HEIGHT_RATIO * rendered.height;

      const onMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        let { left, top, width, height } = startPixels;

        if (mode === 'drag') {
          left += dx;
          top += dy;
        } else {
          if (handleDir.includes('e')) {
            width = Math.max(minW, startPixels.width + dx);
          }
          if (handleDir.includes('s')) {
            height = Math.max(minH, startPixels.height + dy);
          }
          if (handleDir.includes('w')) {
            const maxShift = startPixels.width - minW;
            const shift = Math.min(dx, maxShift);
            left = startPixels.left + shift;
            width = startPixels.width - shift;
          }
          if (handleDir.includes('n')) {
            const maxShift = startPixels.height - minH;
            const shift = Math.min(dy, maxShift);
            top = startPixels.top + shift;
            height = startPixels.height - shift;
          }
        }

        const nextRatio = Shared.pixelsToRatioRect({ left, top, width, height }, rendered);
        this.settings = Shared.normalizeSettings({ ...this.settings, rect: nextRatio });
        this.render();
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        this.isInteracting = false;
        this.maskEl.classList.remove('is-interacting');
        if (this.callbacks && typeof this.callbacks.onInteractionChange === 'function') {
          this.callbacks.onInteractionChange(false);
        }
        if (this.callbacks && typeof this.callbacks.onSettingsChange === 'function') {
          this.callbacks.onSettingsChange(this.settings);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    }

    processPointerHover() {
      if (!this.lastPointer || !this.renderedRect || !this.settings.enabled) {
        this.setPeeking(false);
        return;
      }

      const { x, y } = this.lastPointer;

      // 1. Hover-to-peek check (works in both locked and unlocked states, paused while dragging)
      if (this.settings.hoverPeek && !this.isInteracting) {
        const maskPx = Shared.ratioRectToPixels(this.settings.rect, this.renderedRect);
        if (this.isSmartActive()) {
          let insideChip = false;
          for (const b of this.smartBoxes) {
            const cLeft = maskPx.left + b.x * maskPx.width;
            const cTop = maskPx.top + b.y * maskPx.height;
            const cRight = cLeft + b.w * maskPx.width;
            const cBottom = cTop + b.h * maskPx.height;
            if (x >= cLeft && x <= cRight && y >= cTop && y <= cBottom) {
              insideChip = true;
              break;
            }
          }
          this.setPeeking(insideChip);
        } else {
          const insideMask =
            x >= maskPx.left &&
            x <= maskPx.left + maskPx.width &&
            y >= maskPx.top &&
            y <= maskPx.top + maskPx.height;
          this.setPeeking(insideMask);
        }
      } else {
        this.setPeeking(false);
      }

      // 2. Auto-show unlock pill when locked and moving mouse over the video area
      if (this.settings.locked) {
        const r = this.renderedRect;
        const insideVideo =
          x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
        if (insideVideo) {
          this.showUnlockPillTemporarily();
        }
      }
    }

    setPeeking(peeking) {
      if (this.isPeeking === peeking) return;
      this.isPeeking = peeking;
      this.maskEl.classList.toggle('is-peeking', peeking);
    }

    showUnlockPillTemporarily() {
      this.unlockPillEl.classList.add('is-shown');
      if (this.unlockHideTimer !== null) {
        clearTimeout(this.unlockHideTimer);
      }
      this.unlockHideTimer = setTimeout(() => {
        this.unlockHideTimer = null;
        this.unlockPillEl.classList.remove('is-shown');
      }, 2200);
    }

    render() {
      const hiddenByPause =
        Boolean(this.settings.hideWhenPaused) && !this.isPlaying && !this.isInteracting;
      const shouldShow = Boolean(this.settings.enabled && this.renderedRect && !hiddenByPause);
      this.maskEl.classList.toggle('is-visible', shouldShow);

      if (!shouldShow) {
        this.toolbarEl.classList.remove('is-visible');
        this.unlockPillEl.classList.remove('is-mounted', 'is-shown');
        this.setPeeking(false);
        return;
      }

      const hostRect = this.host.getBoundingClientRect();
      const px = Shared.ratioRectToPixels(this.settings.rect, this.renderedRect);
      const localLeft = px.left - hostRect.left;
      const localTop = px.top - hostRect.top;

      // Apply mask geometry and visual styles
      this.maskEl.style.left = `${localLeft}px`;
      this.maskEl.style.top = `${localTop}px`;
      this.maskEl.style.width = `${px.width}px`;
      this.maskEl.style.height = `${px.height}px`;
      this.maskEl.style.setProperty('--sm-blur', `${this.settings.blur}px`);
      this.maskEl.style.setProperty(
        '--sm-bg',
        Shared.hexToRgba(this.settings.tintColor, this.settings.opacity)
      );
      this.maskEl.style.setProperty('--sm-radius', `${this.settings.borderRadius}px`);
      this.maskEl.classList.toggle('is-locked', this.settings.locked);
      this.maskEl.classList.toggle('is-smart-active', this.isSmartActive());
      this.maskEl.classList.toggle('is-no-blur', this.settings.blur <= 0);
      this.renderSmartChips();

      // Sync toolbar controls
      this.blurSlider.input.value = String(Math.round(this.settings.blur));
      this.opacitySlider.input.value = String(Math.round(this.settings.opacity * 100));
      this.smartBtn.classList.toggle('is-active', this.settings.smartDetect);
      this.fallbackBadgeEl.classList.toggle('is-visible', this.isSmartFallback());
      this.peekBtn.classList.toggle('is-active', this.settings.hoverPeek);

      // Toolbar visibility & smart positioning (above mask, or below if too close to top)
      const showToolbar = !this.settings.locked;
      this.toolbarEl.classList.toggle('is-visible', showToolbar);
      if (showToolbar) {
        const tbWidth = this.toolbarEl.offsetWidth || 380;
        const tbHeight = this.toolbarEl.offsetHeight || 36;
        const centerX = localLeft + px.width / 2 - tbWidth / 2;
        const clampedX = Shared.clamp(centerX, 8, Math.max(8, hostRect.width - tbWidth - 8));
        const preferTop = localTop - tbHeight - 10;
        const finalTop = preferTop >= 8 ? preferTop : localTop + px.height + 10;

        this.toolbarEl.style.left = `${clampedX}px`;
        this.toolbarEl.style.top = `${Shared.clamp(finalTop, 8, Math.max(8, hostRect.height - tbHeight - 8))}px`;
      }

      // Unlock pill positioning (top-right corner of actual rendered video)
      this.unlockPillEl.classList.toggle('is-mounted', this.settings.locked);
      if (this.settings.locked) {
        const pillRight = this.renderedRect.left - hostRect.left + this.renderedRect.width - 12;
        const pillTop = this.renderedRect.top - hostRect.top + 12;
        const pillWidth = this.unlockPillEl.offsetWidth || 92;
        this.unlockPillEl.style.left = `${Math.max(8, pillRight - pillWidth)}px`;
        this.unlockPillEl.style.top = `${Math.max(8, pillTop)}px`;
      } else {
        this.unlockPillEl.classList.remove('is-shown');
      }
    }
  }

  root.SubtitleMaskerOverlay = MaskOverlay;
})(typeof globalThis !== 'undefined' ? globalThis : window);
