(function initOffscreenAiEngine(root) {
  'use strict';

  const PostProcess = root.SubtitleMaskerDbnetPostProcess;
  const MODEL_REL_PATH = 'models/ch_PP-OCRv4_det_infer.onnx';
  const WASM_MJS_PATH = 'vendor/ort/ort-wasm-simd-threaded.jsep.mjs';
  const WASM_BIN_PATH = 'vendor/ort/ort-wasm-simd-threaded.jsep.wasm';

  // PaddleOCR PP-OCRv4 Det normalization constants in BGR order: (px / 255 - mean) / std
  const SCALE_B = 1 / (255 * 0.229);
  const BIAS_B = -0.485 / 0.229;
  const SCALE_G = 1 / (255 * 0.224);
  const BIAS_G = -0.456 / 0.224;
  const SCALE_R = 1 / (255 * 0.225);
  const BIAS_R = -0.406 / 0.225;

  let session = null;
  let inputName = 'x';
  let outputName = 'sigmoid_0.tmp_0';
  let activeProvider = 'none';
  let engineState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
  let lastError = null;
  let lastLatencyMs = 0;
  let initPromise = null;

  // Reusable preprocessing buffers & canvas (zero per-frame heap churn)
  let workCanvas = null;
  let workCtx = null;
  let tensorBuf = null;
  const postScratch = {};

  // FIFO single-flight inference lock (avoids concurrent session.run on WebGPU)
  let inferRunning = false;
  const inferWaiters = [];

  async function acquireInferLock() {
    if (!inferRunning) {
      inferRunning = true;
      return;
    }
    await new Promise((resolve) => {
      inferWaiters.push(resolve);
    });
  }

  function releaseInferLock() {
    const next = inferWaiters.shift();
    if (next) {
      next();
    } else {
      inferRunning = false;
    }
  }

  async function canUseWebGpu() {
    try {
      if (!navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
        return false;
      }
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      return Boolean(adapter);
    } catch (_) {
      return false;
    }
  }

  function configureOrt() {
    const ort = root.ort;
    if (!ort || !ort.env || !ort.env.wasm) {
      throw new Error('ONNX Runtime Web failed to load');
    }
    ort.env.logLevel = 'error';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      mjs: chrome.runtime.getURL(WASM_MJS_PATH),
      wasm: chrome.runtime.getURL(WASM_BIN_PATH),
    };
    return ort;
  }

  async function createSessionInternal() {
    engineState = 'loading';
    lastError = null;
    try {
      const ort = configureOrt();
      const modelUrl = chrome.runtime.getURL(MODEL_REL_PATH);
      const resp = await fetch(modelUrl);
      if (!resp.ok) {
        throw new Error(`Failed to fetch model (${resp.status})`);
      }
      const modelBytes = new Uint8Array(await resp.arrayBuffer());

      const webgpuAvailable = await canUseWebGpu();
      const providersToTry = webgpuAvailable ? ['webgpu', 'wasm'] : ['wasm'];
      let created = null;
      let usedProvider = 'none';
      let lastCreateErr = null;

      for (const ep of providersToTry) {
        try {
          created = await ort.InferenceSession.create(modelBytes, {
            executionProviders: [ep],
            graphOptimizationLevel: 'all',
          });
          usedProvider = ep;
          break;
        } catch (err) {
          lastCreateErr = err;
          console.warn(`[SubtitleMasker AI] Provider "${ep}" init failed, trying next:`, err);
        }
      }

      if (!created) {
        throw lastCreateErr || new Error('No ONNX execution provider succeeded');
      }

      session = created;
      activeProvider = usedProvider;
      inputName = session.inputNames && session.inputNames[0] ? session.inputNames[0] : 'x';
      outputName =
        session.outputNames && session.outputNames[0] ? session.outputNames[0] : 'sigmoid_0.tmp_0';
      engineState = 'ready';
      return { ok: true, provider: activeProvider, state: engineState };
    } catch (err) {
      engineState = 'error';
      lastError = err && err.message ? err.message : String(err);
      initPromise = null;
      throw err;
    }
  }

  async function ensureSession() {
    if (session && engineState === 'ready') {
      return session;
    }
    if (!initPromise) {
      initPromise = createSessionInternal();
    }
    await initPromise;
    return session;
  }

  function ensureWorkCanvas(paddedW, paddedH) {
    if (!workCanvas) {
      if (typeof OffscreenCanvas === 'function') {
        workCanvas = new OffscreenCanvas(paddedW, paddedH);
      } else {
        workCanvas = document.createElement('canvas');
        workCanvas.width = paddedW;
        workCanvas.height = paddedH;
      }
      workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (workCanvas.width !== paddedW || workCanvas.height !== paddedH) {
      workCanvas.width = paddedW;
      workCanvas.height = paddedH;
    }
    return workCtx;
  }

  function rgbaToBgrNchw(rgba, paddedW, paddedH) {
    const planeSize = paddedW * paddedH;
    const totalFloats = planeSize * 3;
    if (!tensorBuf || tensorBuf.length !== totalFloats) {
      tensorBuf = new Float32Array(totalFloats);
    }

    const offG = planeSize;
    const offR = planeSize * 2;

    for (let i = 0, p = 0; i < planeSize; i += 1, p += 4) {
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      tensorBuf[i] = b * SCALE_B + BIAS_B;
      tensorBuf[offG + i] = g * SCALE_G + BIAS_G;
      tensorBuf[offR + i] = r * SCALE_R + BIAS_R;
    }

    return tensorBuf;
  }

  async function detectFrame(payload) {
    const activeSession = await ensureSession();
    const ort = root.ort;
    const t0 = performance.now();

    const resp = await fetch(payload.dataUrl);
    const blob = await resp.blob();
    const bitmap = await createImageBitmap(blob);

    const dims = PostProcess.computePaddedDimensions(bitmap.width, bitmap.height, {
      maxWidth: 480,
      minWidth: 160,
      maxHeight: 160,
      minHeight: 64,
    });
    const { scaledW, scaledH, paddedW, paddedH } = dims;

    let imageData;
    try {
      const ctx = ensureWorkCanvas(paddedW, paddedH);
      // Black padding for right/bottom alignment to multiples of 32
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, paddedW, paddedH);
      ctx.drawImage(bitmap, 0, 0, scaledW, scaledH);
      imageData = ctx.getImageData(0, 0, paddedW, paddedH);
    } finally {
      bitmap.close();
    }

    const inputData = rgbaToBgrNchw(imageData.data, paddedW, paddedH);
    const inputTensor = new ort.Tensor('float32', inputData, [1, 3, paddedH, paddedW]);
    let outputTensor = null;

    await acquireInferLock();
    try {
      const outputs = await activeSession.run({ [inputName]: inputTensor });
      outputTensor = outputs[outputName] || outputs[Object.keys(outputs)[0]];
      const probMap =
        typeof outputTensor.getData === 'function'
          ? await outputTensor.getData()
          : outputTensor.data;

      const boxes = PostProcess.extractBoxes(probMap, paddedW, paddedH, scaledW, scaledH, {
        sensitivity: payload.sensitivity,
        scratch: postScratch,
      });

      const latencyMs = Math.round(performance.now() - t0);
      lastLatencyMs = latencyMs;

      return {
        ok: true,
        boxes,
        provider: activeProvider,
        state: engineState,
        latencyMs,
      };
    } finally {
      releaseInferLock();
      if (typeof inputTensor.dispose === 'function') {
        inputTensor.dispose();
      }
      if (outputTensor && typeof outputTensor.dispose === 'function') {
        outputTensor.dispose();
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen' || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'AI_GET_STATUS') {
      sendResponse({
        ok: true,
        state: engineState,
        provider: activeProvider,
        latencyMs: lastLatencyMs,
        error: lastError,
      });
      return false;
    }

    if (message.type === 'AI_WARMUP') {
      (async () => {
        try {
          await ensureSession();
          sendResponse({
            ok: true,
            state: engineState,
            provider: activeProvider,
            latencyMs: lastLatencyMs,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            state: 'error',
            provider: activeProvider,
            error: err && err.message ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'AI_DETECT_FRAME') {
      (async () => {
        try {
          const result = await detectFrame(message);
          sendResponse(result);
        } catch (err) {
          sendResponse({
            ok: false,
            state: engineState,
            provider: activeProvider,
            error: err && err.message ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    return false;
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
