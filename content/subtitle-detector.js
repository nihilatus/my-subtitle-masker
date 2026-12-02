(function initSubtitleDetector(root) {
  'use strict';

  const Core = root.SubtitleMaskerTextDetectorCore;
  const SchedulerMod = root.SubtitleMaskerFrameScheduler;
  const AiBackendMod = root.SubtitleMaskerAiBackend;
  const RAF_FALLBACK_INTERVAL_MS = 24;
  const DRM_BLACK_FRAME_THRESHOLD = 14;
  const DRM_REPROBE_INTERVAL_MS = 2000;
  const CV_MAX_CANVAS_WIDTH = 320;
  const CV_MAX_CANVAS_HEIGHT = 128;
  const AI_MAX_CANVAS_WIDTH = 480;
  const AI_MAX_CANVAS_HEIGHT = 160;
  const MIN_CANVAS_WIDTH = 80;
  const MIN_CANVAS_HEIGHT = 24;

  function roundToMultiple(value, multiple) {
    return Math.max(multiple, Math.round(value / multiple) * multiple);
  }

  /**
   * Default zero-dependency computer vision backend.
   * Future AI backends (e.g., ONNX Runtime Web / DBNet) only need to implement:
   *   detect(imageData, options) -> { boxes: NormalizedRect[], stats } (sync or Promise)
   */
  class HeuristicTextBackend {
    constructor() {
      this.name = 'heuristic-cv';
      this.scratch = {};
    }

    detect(imageData, options) {
      return Core.detectTextBoxes(imageData, {
        sensitivity: options.sensitivity,
        scratch: this.scratch,
      });
    }
  }

  class SubtitleDetectorController {
    constructor(onResult, options = {}) {
      this.onResult = onResult;
      this.heuristicBackend = options.backend || new HeuristicTextBackend();
      this.aiBackend = null;
      this.backend = this.heuristicBackend;
      this.detectMode = 'cv';
      this.backendInfo = {
        mode: 'cv',
        provider: 'cv',
        aiState: 'idle',
        latencyMs: 0,
        error: null,
      };
      this.tracker = new Core.SubtitleTemporalTracker({
        holdMs: options.holdMs !== undefined ? options.holdMs : 320,
      });
      this.scheduler =
        SchedulerMod && typeof SchedulerMod.AdaptiveFrameScheduler === 'function'
          ? new SchedulerMod.AdaptiveFrameScheduler()
          : null;

      this.video = null;
      this.settings = null;
      this.enabled = false;
      this.pausedForInteraction = false;
      this.destroyed = false;

      // Status: 'idle' | 'active' | 'cors-blocked' | 'drm-blocked'
      this.status = 'idle';
      this.lastBoxes = [];
      this.lastBoxChangeAt = 0;
      this.lastSampleAt = 0;
      this.lastFallbackTime = -1;
      this.inFlight = false;
      this.pendingScan = false;

      // DRM black-frame detection state
      this.hasSeenNonBlackFrame = false;
      this.consecutiveBlackFrames = 0;
      this.lastBlackVideoTime = -1;
      this.drmReprobeTimer = null;

      // Scheduling handles
      this.rvfcHandle = null;
      this.rafHandle = null;

      // Reusable offscreen sampling canvas (never added to DOM)
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      this.probeCanvas = document.createElement('canvas');
      this.probeCanvas.width = 16;
      this.probeCanvas.height = 16;
      this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });

      this._boundOnVideoEvent = () => this.triggerImmediateScan();
      this._boundOnSeeked = () => {
        this.tracker.reset();
        if (this.aiBackend) this.aiBackend.reset();
        if (this.scheduler) this.scheduler.reset();
        this.lastFallbackTime = -1;
        this.triggerImmediateScan();
      };
      this._boundOnVisibility = () => {
        if (document.hidden) {
          this.stopLoop();
        } else if (this.shouldRunLoop()) {
          this.startLoop();
          this.triggerImmediateScan();
        }
      };

      document.addEventListener('visibilitychange', this._boundOnVisibility);
    }

    /**
     * Swap the detection backend at runtime (e.g., plug in an ONNX/WebGPU AI model).
     */
    setBackend(backend) {
      if (!backend || typeof backend.detect !== 'function') return;
      this.backend = backend;
      this.tracker.reset();
      this.triggerImmediateScan();
    }

    getStatus() {
      return this.status;
    }

    getBackendInfo() {
      return { ...this.backendInfo };
    }

    syncBackendForMode(mode) {
      const targetMode = mode === 'ai' && AiBackendMod && typeof AiBackendMod.AiWebGpuTextBackend === 'function'
        ? 'ai'
        : 'cv';

      if (targetMode === this.detectMode && this.backend) {
        if (targetMode === 'ai' && this.aiBackend && this.enabled) {
          this.aiBackend.warmup();
        }
        return false;
      }

      this.detectMode = targetMode;
      if (targetMode === 'ai') {
        if (!this.aiBackend) {
          this.aiBackend = new AiBackendMod.AiWebGpuTextBackend({
            fallbackBackend: this.heuristicBackend,
            onMetaChange: (meta) => {
              if (this.destroyed || this.detectMode !== 'ai') return;
              this.backendInfo = { ...meta };
              this.emit(this.status, this.lastBoxes);
            },
          });
        }
        this.backend = this.aiBackend;
        this.backendInfo = this.aiBackend.getMeta();
        if (this.enabled) {
          this.aiBackend.warmup();
        }
      } else {
        this.backend = this.heuristicBackend;
        this.backendInfo = {
          mode: 'cv',
          provider: 'cv',
          aiState: 'idle',
          latencyMs: 0,
          error: null,
        };
      }

      this.tracker.reset();
      if (this.aiBackend) this.aiBackend.reset();
      this.pendingScan = false;
      return true;
    }

    setInteractionPaused(paused) {
      const next = Boolean(paused);
      if (this.pausedForInteraction === next) return;
      this.pausedForInteraction = next;
      if (next) {
        this.stopLoop();
      } else if (this.shouldRunLoop()) {
        this.tracker.reset();
        this.startLoop();
        this.triggerImmediateScan();
      }
    }

    update({ video, settings }) {
      if (this.destroyed) return;

      const prevVideo = this.video;
      const prevSmart = this.enabled;
      const prevRect = this.settings ? this.settings.rect : null;
      const prevSens = this.settings ? this.settings.detectSensitivity : null;

      this.settings = settings;
      this.enabled = Boolean(settings && settings.enabled && settings.smartDetect);
      const modeChanged = this.syncBackendForMode(
        settings && settings.detectMode ? settings.detectMode : 'ai'
      );

      if (video !== prevVideo) {
        this.detachVideo(prevVideo);
        this.video = video || null;
        this.attachVideo(this.video);
        this.resetVideoState();
      }

      if (!this.enabled || !this.video) {
        this.stopLoop();
        this.clearDrmReprobe();
        this.tracker.reset();
        this.setStatusAndEmit('idle', []);
        return;
      }

      const rectChanged =
        prevRect &&
        settings.rect &&
        (Math.abs(prevRect.x - settings.rect.x) > 0.001 ||
          Math.abs(prevRect.y - settings.rect.y) > 0.001 ||
          Math.abs(prevRect.w - settings.rect.w) > 0.001 ||
          Math.abs(prevRect.h - settings.rect.h) > 0.001);
      const sensChanged = prevSens !== settings.detectSensitivity;

      if (!prevSmart || video !== prevVideo || rectChanged || modeChanged) {
        this.tracker.reset();
        if (this.aiBackend) this.aiBackend.reset();
      }

      if (this.status === 'cors-blocked') {
        this.emit('cors-blocked', []);
        return;
      }

      if (this.status === 'drm-blocked') {
        this.emit('drm-blocked', []);
        this.scheduleDrmReprobe();
        return;
      }

      if (this.shouldRunLoop()) {
        this.startLoop();
      }
      if (!prevSmart || video !== prevVideo || rectChanged || sensChanged || modeChanged) {
        this.triggerImmediateScan();
      }
    }

    destroy() {
      this.destroyed = true;
      this.stopLoop();
      this.clearDrmReprobe();
      this.detachVideo(this.video);
      this.video = null;
      document.removeEventListener('visibilitychange', this._boundOnVisibility);
      this.tracker.reset();
    }

    resetVideoState() {
      this.status = 'idle';
      this.lastBoxes = [];
      this.lastBoxChangeAt = 0;
      this.hasSeenNonBlackFrame = false;
      this.consecutiveBlackFrames = 0;
      this.lastBlackVideoTime = -1;
      this.lastFallbackTime = -1;
      this.tracker.reset();
      if (this.scheduler) this.scheduler.reset();
      this.clearDrmReprobe();
    }

    attachVideo(video) {
      if (!video) return;
      video.addEventListener('play', this._boundOnVideoEvent);
      video.addEventListener('playing', this._boundOnVideoEvent);
      video.addEventListener('pause', this._boundOnVideoEvent);
      video.addEventListener('loadeddata', this._boundOnVideoEvent);
      video.addEventListener('seeked', this._boundOnSeeked);
    }

    detachVideo(video) {
      if (!video) return;
      video.removeEventListener('play', this._boundOnVideoEvent);
      video.removeEventListener('playing', this._boundOnVideoEvent);
      video.removeEventListener('pause', this._boundOnVideoEvent);
      video.removeEventListener('loadeddata', this._boundOnVideoEvent);
      video.removeEventListener('seeked', this._boundOnSeeked);
    }

    shouldRunLoop() {
      return (
        !this.destroyed &&
        this.enabled &&
        Boolean(this.video) &&
        !document.hidden &&
        !this.pausedForInteraction &&
        this.status !== 'cors-blocked' &&
        this.status !== 'drm-blocked'
      );
    }

    startLoop() {
      if (this.rvfcHandle !== null || this.rafHandle !== null) return;
      if (!this.shouldRunLoop()) return;
      this.scheduleNextFrame();
    }

    stopLoop() {
      if (this.rvfcHandle !== null && this.video && typeof this.video.cancelVideoFrameCallback === 'function') {
        try {
          this.video.cancelVideoFrameCallback(this.rvfcHandle);
        } catch (_) {
          // Ignore if video detached
        }
      }
      this.rvfcHandle = null;
      if (this.rafHandle !== null) {
        cancelAnimationFrame(this.rafHandle);
        this.rafHandle = null;
      }
    }

    scheduleNextFrame() {
      if (!this.shouldRunLoop()) return;

      if (this.video && typeof this.video.requestVideoFrameCallback === 'function') {
        this.rvfcHandle = this.video.requestVideoFrameCallback((_now, metadata) => {
          this.rvfcHandle = null;
          if (!this.shouldRunLoop()) return;
          const now = performance.now();
          const mediaTime = metadata && typeof metadata.mediaTime === 'number' ? metadata.mediaTime : null;
          // Never skip frames while waiting for a new sentence or right after a line changes
          const forceStride1 =
            this.lastBoxes.length === 0 || now - this.lastBoxChangeAt < 280;
          if (!this.scheduler || this.scheduler.shouldSample(now, mediaTime, { forceStride1 })) {
            this.sampleOnce(now);
          }
          this.scheduleNextFrame();
        });
      } else {
        this.rafHandle = requestAnimationFrame(() => {
          this.rafHandle = null;
          if (!this.shouldRunLoop()) return;
          const now = performance.now();
          const curTime = this.video.currentTime;
          if (
            !this.video.paused &&
            curTime !== this.lastFallbackTime &&
            now - this.lastSampleAt >= RAF_FALLBACK_INTERVAL_MS
          ) {
            this.lastFallbackTime = curTime;
            this.sampleOnce(now);
          }
          this.scheduleNextFrame();
        });
      }
    }

    triggerImmediateScan() {
      if (!this.shouldRunLoop()) return;
      this.sampleOnce(performance.now());
      this.startLoop();
    }

    clearDrmReprobe() {
      if (this.drmReprobeTimer !== null) {
        clearTimeout(this.drmReprobeTimer);
        this.drmReprobeTimer = null;
      }
    }

    scheduleDrmReprobe() {
      if (this.destroyed || this.drmReprobeTimer !== null || !this.enabled || !this.video) return;
      this.drmReprobeTimer = setTimeout(() => {
        this.drmReprobeTimer = null;
        if (this.destroyed || !this.enabled || !this.video || this.status !== 'drm-blocked') return;
        if (document.hidden || this.video.readyState < 2) {
          this.scheduleDrmReprobe();
          return;
        }
        const probe = this.isFullVideoAllBlack(this.video);
        if (probe === 'cors') {
          this.setStatusAndEmit('cors-blocked', []);
          return;
        }
        if (probe === false) {
          // Video became non-black (e.g., finished a dark intro) -> recover to active!
          this.hasSeenNonBlackFrame = true;
          this.consecutiveBlackFrames = 0;
          this.setStatusAndEmit('active', []);
          this.startLoop();
          this.triggerImmediateScan();
        } else {
          this.scheduleDrmReprobe();
        }
      }, DRM_REPROBE_INTERVAL_MS);
    }

    isFullVideoAllBlack(video) {
      if (!this.probeCtx || !video.videoWidth || !video.videoHeight) return false;
      try {
        this.probeCtx.drawImage(video, 0, 0, 16, 16);
        const img = this.probeCtx.getImageData(0, 0, 16, 16);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i] > 6 || d[i + 1] > 6 || d[i + 2] > 6) {
            return false;
          }
        }
        return true;
      } catch (err) {
        if (err && err.name === 'SecurityError') return 'cors';
        return false;
      }
    }

    sampleOnce(nowMs) {
      if (!this.video || !this.settings || !this.ctx) return;
      if (this.inFlight) {
        this.pendingScan = true;
        return;
      }
      if (this.video.readyState < 2 || !this.video.videoWidth || !this.video.videoHeight) return;

      this.inFlight = true;
      this.pendingScan = false;
      this.lastSampleAt = nowMs;

      try {
        const vw = this.video.videoWidth;
        const vh = this.video.videoHeight;
        const rect = this.settings.rect;

        const sx = Math.max(0, Math.min(vw - 1, Math.floor(rect.x * vw)));
        const sy = Math.max(0, Math.min(vh - 1, Math.floor(rect.y * vh)));
        const sw = Math.max(8, Math.min(vw - sx, Math.round(rect.w * vw)));
        const sh = Math.max(8, Math.min(vh - sy, Math.round(rect.h * vh)));

        const maxCanvasW = this.detectMode === 'ai' ? AI_MAX_CANVAS_WIDTH : CV_MAX_CANVAS_WIDTH;
        const maxCanvasH = this.detectMode === 'ai' ? AI_MAX_CANVAS_HEIGHT : CV_MAX_CANVAS_HEIGHT;

        const targetW = roundToMultiple(
          Math.min(maxCanvasW, Math.max(MIN_CANVAS_WIDTH, sw)),
          Core.CELL_SIZE
        );
        const proportionalH = (targetW * sh) / sw;
        const targetH = roundToMultiple(
          Math.min(maxCanvasH, Math.max(MIN_CANVAS_HEIGHT, proportionalH)),
          Core.CELL_SIZE
        );

        if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
          this.canvas.width = targetW;
          this.canvas.height = targetH;
        }

        this.ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, targetW, targetH);

        let imageData;
        try {
          imageData = this.ctx.getImageData(0, 0, targetW, targetH);
        } catch (err) {
          if (err && err.name === 'SecurityError') {
            this.stopLoop();
            this.setStatusAndEmit('cors-blocked', []);
            this.inFlight = false;
            return;
          }
          throw err;
        }

        const maybePromise = this.backend.detect(imageData, {
          sensitivity: this.settings.detectSensitivity,
          canvas: this.canvas,
        });

        // Synchronous fast-path: finishes BEFORE browser paints the current rVFC frame (0-frame latency!)
        if (maybePromise && typeof maybePromise.then === 'function') {
          this.finishAsyncDetection(maybePromise, nowMs);
          return;
        }

        this.handleDetectionResult(maybePromise, nowMs);
        this.inFlight = false;
      } catch (err) {
        this.inFlight = false;
        console.debug('[SubtitleMasker] Frame sample skipped:', err);
      }
    }

    async finishAsyncDetection(promise, nowMs) {
      try {
        const result = await promise;
        this.handleDetectionResult(result, nowMs);
      } catch (err) {
        console.debug('[SubtitleMasker] Async frame sample skipped:', err);
      } finally {
        this.inFlight = false;
        if (this.pendingScan && this.shouldRunLoop()) {
          this.pendingScan = false;
          this.sampleOnce(performance.now());
        }
      }
    }

    handleDetectionResult(result, nowMs) {
      if (this.destroyed || !this.enabled || !result) return;

      // Track DRM all-black condition only if we have NEVER seen non-black pixels on this video
      if (result.stats && result.stats.isAllBlack) {
        if (!this.hasSeenNonBlackFrame && this.video && !this.video.paused) {
          const curTime = this.video.currentTime;
          if (curTime !== this.lastBlackVideoTime) {
            this.lastBlackVideoTime = curTime;
            this.consecutiveBlackFrames += 1;
          }
          if (this.consecutiveBlackFrames >= DRM_BLACK_FRAME_THRESHOLD) {
            const fullBlack = this.isFullVideoAllBlack(this.video);
            if (fullBlack === true) {
              this.stopLoop();
              this.setStatusAndEmit('drm-blocked', []);
              this.scheduleDrmReprobe();
              return;
            }
            if (fullBlack === false) {
              this.hasSeenNonBlackFrame = true;
              this.consecutiveBlackFrames = 0;
            }
          }
        }
      } else {
        this.hasSeenNonBlackFrame = true;
        this.consecutiveBlackFrames = 0;
      }

      if (result.meta) {
        this.backendInfo = { ...result.meta };
      }

      const smoothedBoxes = this.tracker.update(result.boxes, nowMs);
      if (this.hasBoxLayoutChanged(this.lastBoxes, smoothedBoxes)) {
        this.lastBoxChangeAt = nowMs;
      }
      this.setStatusAndEmit('active', smoothedBoxes);
    }

    hasBoxLayoutChanged(prevBoxes, nextBoxes) {
      if (prevBoxes.length !== nextBoxes.length) return true;
      for (let i = 0; i < prevBoxes.length; i += 1) {
        const a = prevBoxes[i];
        const b = nextBoxes[i];
        if (
          Math.abs(a.x - b.x) > 0.015 ||
          Math.abs(a.y - b.y) > 0.015 ||
          Math.abs(a.w - b.w) > 0.015 ||
          Math.abs(a.h - b.h) > 0.015
        ) {
          return true;
        }
      }
      return false;
    }

    setStatusAndEmit(nextStatus, boxes) {
      this.status = nextStatus;
      this.lastBoxes = boxes;
      this.emit(nextStatus, boxes);
    }

    emit(status, boxes) {
      if (typeof this.onResult === 'function') {
        this.onResult({ status, boxes, backendInfo: this.getBackendInfo() });
      }
    }
  }

  root.SubtitleMaskerDetector = {
    HeuristicTextBackend,
    SubtitleDetectorController,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
