(function initVideoTracker(root) {
  'use strict';

  const Shared = root.SubtitleMaskerShared;
  const MIN_VIDEO_WIDTH = 120;
  const MIN_VIDEO_HEIGHT = 80;
  const HEARTBEAT_MS = 1000;

  function parseAlpha(colorStr) {
    if (!colorStr || colorStr === 'transparent') return 0;
    const match = colorStr.match(/rgba?\(([^)]+)\)/i);
    if (!match) return 0;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 4) return 1;
    const a = parseFloat(parts[3]);
    return Number.isFinite(a) ? a : 1;
  }

  function hasHiddenAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
        return true;
      }
      const style = getComputedStyle(cur);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        parseFloat(style.opacity) <= 0.01
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isPointShowingVideo(video, x, y) {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
      return false;
    }
    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) {
      if (el === video) return true;
      if (el.tagName === 'SUBTITLE-MASKER-HOST') continue;
      // Ignore elements inside our shadow host if ever returned
      if (el.closest && el.closest('subtitle-masker-host')) continue;

      const style = getComputedStyle(el);
      if (parseAlpha(style.backgroundColor) >= 0.85) {
        return false;
      }
    }
    return false;
  }

  function isVideoEffectivelyVisible(video) {
    if (!video || !video.isConnected) return false;
    if (document.hidden) return false;

    // Must have decoded video dimensions & frame data
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
      return false;
    }

    const rect = video.getBoundingClientRect();
    if (rect.width < MIN_VIDEO_WIDTH || rect.height < MIN_VIDEO_HEIGHT) {
      return false;
    }

    // Must intersect the visible viewport meaningfully
    const visLeft = Math.max(0, rect.left);
    const visRight = Math.min(window.innerWidth, rect.right);
    const visTop = Math.max(0, rect.top);
    const visBottom = Math.min(window.innerHeight, rect.bottom);
    if (visRight - visLeft < 60 || visBottom - visTop < 40) {
      return false;
    }

    if (hasHiddenAncestor(video)) {
      return false;
    }

    // Occlusion check across 3 sample points inside the visible portion of the video
    const w = visRight - visLeft;
    const h = visBottom - visTop;
    const samples = [
      [visLeft + w * 0.5, visTop + h * 0.4],
      [visLeft + w * 0.25, visTop + h * 0.5],
      [visLeft + w * 0.75, visTop + h * 0.5],
    ];
    return samples.some(([sx, sy]) => isPointShowingVideo(video, sx, sy));
  }

  class VideoTracker {
    constructor(onUpdate) {
      this.onUpdate = onUpdate;
      this.activeVideo = null;
      this.rafId = null;
      this.rescanScheduled = false;
      this.lastKey = '';
      this.lastHref = window.location.href;
      this.heartbeatTimer = null;
      this.destroyed = false;

      this._boundScheduleUpdate = () => this.scheduleUpdate();
      this._boundScheduleRescan = () => this.scheduleRescan();

      this.resizeObserver = new ResizeObserver(this._boundScheduleUpdate);
      this.mutationObserver = new MutationObserver(this._boundScheduleRescan);
    }

    start() {
      this.mutationObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });

      window.addEventListener('resize', this._boundScheduleUpdate, { passive: true });
      window.addEventListener('scroll', this._boundScheduleUpdate, { capture: true, passive: true });
      window.addEventListener('popstate', this._boundScheduleRescan);
      window.addEventListener('hashchange', this._boundScheduleRescan);
      document.addEventListener('visibilitychange', this._boundScheduleRescan);
      document.addEventListener('fullscreenchange', this._boundScheduleRescan);
      document.addEventListener('webkitfullscreenchange', this._boundScheduleRescan);
      document.addEventListener('play', this._boundScheduleRescan, true);
      document.addEventListener('loadeddata', this._boundScheduleRescan, true);

      // Lightweight heartbeat to catch SPA route/CSS-only visibility changes
      this.heartbeatTimer = setInterval(() => {
        if (this.destroyed) return;
        const hrefChanged = window.location.href !== this.lastHref;
        if (hrefChanged) {
          this.lastHref = window.location.href;
          this.scheduleRescan();
        } else if (this.activeVideo) {
          this.scheduleUpdate();
        }
      }, HEARTBEAT_MS);

      this.rescan();
    }

    destroy() {
      this.destroyed = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.heartbeatTimer !== null) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.detachVideoListeners(this.activeVideo);
      this.resizeObserver.disconnect();
      this.mutationObserver.disconnect();
      window.removeEventListener('resize', this._boundScheduleUpdate);
      window.removeEventListener('scroll', this._boundScheduleUpdate, { capture: true });
      window.removeEventListener('popstate', this._boundScheduleRescan);
      window.removeEventListener('hashchange', this._boundScheduleRescan);
      document.removeEventListener('visibilitychange', this._boundScheduleRescan);
      document.removeEventListener('fullscreenchange', this._boundScheduleRescan);
      document.removeEventListener('webkitfullscreenchange', this._boundScheduleRescan);
      document.removeEventListener('play', this._boundScheduleRescan, true);
      document.removeEventListener('loadeddata', this._boundScheduleRescan, true);
    }

    getFullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || null;
    }

    scheduleRescan() {
      if (this.destroyed) return;
      this.rescanScheduled = true;
      this.scheduleUpdate();
    }

    scheduleUpdate() {
      if (this.destroyed || this.rafId !== null) return;
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.destroyed) return;
        if (this.rescanScheduled) {
          this.rescanScheduled = false;
          this.rescan();
        } else {
          this.emitCurrentRect();
        }
      });
    }

    findPrimaryVideo() {
      const videos = Array.from(document.querySelectorAll('video'));
      if (videos.length === 0) return null;

      const fsEl = this.getFullscreenElement();
      let bestVideo = null;
      let bestScore = -1;

      for (const video of videos) {
        if (!isVideoEffectivelyVisible(video)) continue;

        const rect = video.getBoundingClientRect();
        const area = rect.width * rect.height;
        const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
        const inFullscreen = fsEl ? (fsEl === video || fsEl.contains(video)) : false;

        let score = area;
        if (isPlaying) score += 2_000_000;
        if (inFullscreen) score += 10_000_000;

        if (score > bestScore) {
          bestScore = score;
          bestVideo = video;
        }
      }

      return bestVideo;
    }

    attachVideoListeners(video) {
      if (!video) return;
      this.resizeObserver.observe(video);
      video.addEventListener('loadedmetadata', this._boundScheduleUpdate);
      video.addEventListener('loadeddata', this._boundScheduleRescan);
      video.addEventListener('resize', this._boundScheduleUpdate);
      video.addEventListener('play', this._boundScheduleRescan);
      video.addEventListener('playing', this._boundScheduleUpdate);
      video.addEventListener('pause', this._boundScheduleUpdate);
      video.addEventListener('ended', this._boundScheduleUpdate);
      video.addEventListener('emptied', this._boundScheduleRescan);
      video.addEventListener('abort', this._boundScheduleRescan);
    }

    detachVideoListeners(video) {
      if (!video) return;
      try {
        this.resizeObserver.unobserve(video);
      } catch (_) {
        // Ignore if element is already gone
      }
      video.removeEventListener('loadedmetadata', this._boundScheduleUpdate);
      video.removeEventListener('loadeddata', this._boundScheduleRescan);
      video.removeEventListener('resize', this._boundScheduleUpdate);
      video.removeEventListener('play', this._boundScheduleRescan);
      video.removeEventListener('playing', this._boundScheduleUpdate);
      video.removeEventListener('pause', this._boundScheduleUpdate);
      video.removeEventListener('ended', this._boundScheduleUpdate);
      video.removeEventListener('emptied', this._boundScheduleRescan);
      video.removeEventListener('abort', this._boundScheduleRescan);
    }

    rescan() {
      const nextVideo = this.findPrimaryVideo();
      if (nextVideo !== this.activeVideo) {
        this.detachVideoListeners(this.activeVideo);
        this.activeVideo = nextVideo;
        this.attachVideoListeners(this.activeVideo);
      }
      this.emitCurrentRect(true);
    }

    emitCurrentRect(force = false) {
      const fsEl = this.getFullscreenElement();
      const video = this.activeVideo;

      if (!video || !isVideoEffectivelyVisible(video)) {
        if (this.activeVideo && !this.activeVideo.isConnected) {
          this.detachVideoListeners(this.activeVideo);
          this.activeVideo = null;
        }
        const key = `none|${Boolean(fsEl)}`;
        if (force || key !== this.lastKey) {
          this.lastKey = key;
          this.onUpdate({
            video: null,
            renderedRect: null,
            fullscreenElement: fsEl,
            isPlaying: false,
          });
        }
        return;
      }

      const elemRect = video.getBoundingClientRect();
      const objectFit = getComputedStyle(video).objectFit || 'contain';
      const renderedRect = Shared.computeRenderedVideoRect(
        {
          left: elemRect.left,
          top: elemRect.top,
          width: elemRect.width,
          height: elemRect.height,
        },
        video.videoWidth,
        video.videoHeight,
        objectFit
      );

      if (!renderedRect) return;

      const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
      const key = [
        Math.round(renderedRect.left),
        Math.round(renderedRect.top),
        Math.round(renderedRect.width),
        Math.round(renderedRect.height),
        fsEl ? fsEl.tagName : 'doc',
        isPlaying ? '1' : '0',
      ].join('|');

      if (force || key !== this.lastKey) {
        this.lastKey = key;
        this.onUpdate({ video, renderedRect, fullscreenElement: fsEl, isPlaying });
      }
    }
  }

  root.SubtitleMaskerVideoTracker = VideoTracker;
})(typeof globalThis !== 'undefined' ? globalThis : window);
