(() => {
  'use strict';

  const ASCII_RAMP = ' .:-=+*#%&$@';
  const SCRAMBLE_CHARS = '@#%&$*+=-:.';
  const AMBIENT_CHARS = ['·', '✦', '+', '♡', '.'];
  const TRAIL_CHARS = ['♡', '✦', '*', '·'];

  const DEFAULT_LOVE_NOTES = [
    'I love you so much — I will love you for the rest of my life, and into the next life too',
    'You are the most precious thing in my life, and I never ever want to lose you',
    'I am incomplete without you — me and you, us, we complete each other',
    "I don't ever want to hurt you, not even in my thoughts can I imagine it",
    'You are the most gorgeous woman I ever saw — seeing you glitters my eyes like something divine',
    "Nothing can measure my love for you… I love you that much, I can't live without you, baby you are my life",
  ];

  const RIGHT_EYE_IDX = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
  const LEFT_EYE_IDX = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];

  // DOM References
  const canvas = document.getElementById('ascii-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const storyBarsEl = document.getElementById('story-bars');
  const fileInput = document.getElementById('file-input');
  const dropOverlay = document.getElementById('drop-overlay');
  const noticeModal = document.getElementById('notice-modal');
  const noticeTitle = document.getElementById('notice-title');
  const noticeBody = document.getElementById('notice-body');
  const btnNoticePick = document.getElementById('btn-notice-pick');
  const btnNoticeClose = document.getElementById('btn-notice-close');

  // Offscreen sampling canvas
  const sampleCanvas = document.createElement('canvas');
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  const state = {
    vw: 0,
    vh: 0,
    dpr: 1,
    cols: 0,
    rows: 0,
    cellW: 5,
    cellH: 6.2,
    originX: 0,
    originY: 0,
    fontSpec: '600 6px monospace',

    // Spring-damper displacement buffers for smooth cursor repulsion
    dispX: new Float32Array(0),
    dispY: new Float32Array(0),
    velX: new Float32Array(0),
    velY: new Float32Array(0),

    intervalMs: 4000,
    noteDurationMs: 4600,
    morphDurationMs: 1100,
    introDurationMs: 1550,

    slides: [], // { order, src, img, loaded, gridBuffer, face, faceAnalyzed }
    loveNotes: DEFAULT_LOVE_NOTES,
    noteBuffers: new Map(), // noteIndex -> { r, g, b, lum }
    storyFills: [],
    storySegments: [],

    stepIndex: 0, // Even = photo, Odd = note (when slides.length > 1)
    isMorphing: false,
    isHolding: false,
    isPaused: false,
    modeElapsedMs: 0,
    introActive: false,
    introElapsedMs: 0,
    fromBuffer: null,
    toBuffer: null,
    transitionDir: 1,

    // Pointer / Hover / Touch / Gaze / Swipe
    pointerX: 0,
    pointerY: 0,
    pointerHasMoved: false,
    pointerActive: false,
    pointerEnergy: 0,
    lastTrailX: -9999,
    lastTrailY: -9999,
    swipeOffsetX: 0,
    swipeTargetX: 0,
    smoothGazeX: 0,
    smoothGazeY: 0,
    smoothTiltX: 0,
    smoothTiltY: 0,

    // Blink scheduler
    blinkPhase: 0,
    nextBlinkAt: 2200,
    blinkDuration: 190,
    pendingDoubleBlink: false,

    // Particles & Tap Pulses
    ambientParticles: [],
    trailSparks: [],
    pulses: [],

    // FaceLandmarker (optional CDN auto-detection)
    faceLandmarker: null,
    faceModelLoading: false,

    lastFrameTime: performance.now(),
    taintedErrorShown: false,
    dragCounter: 0,
  };

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function initAmbientParticles() {
    const count = state.vw < 560 ? 24 : 42;
    const list = [];
    for (let i = 0; i < count; i++) {
      const char = AMBIENT_CHARS[i % AMBIENT_CHARS.length];
      list.push({
        x: Math.random() * state.vw,
        y: Math.random() * state.vh,
        vy: 8 + Math.random() * 15,
        vx: (Math.random() - 0.5) * 6,
        alpha: 0.1 + Math.random() * 0.24,
        phase: Math.random() * Math.PI * 2,
        char,
        isHeart: char === '♡',
      });
    }
    state.ambientParticles = list;
  }

  function computeGrid() {
    state.vw = window.innerWidth;
    state.vh = window.innerHeight;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (!state.pointerHasMoved) {
      state.pointerX = state.vw * 0.5;
      state.pointerY = state.vh * 0.45;
    }

    canvas.width = Math.floor(state.vw * state.dpr);
    canvas.height = Math.floor(state.vh * state.dpr);
    canvas.style.width = `${state.vw}px`;
    canvas.style.height = `${state.vh}px`;

    // Small, fine dot-matrix pixels for sharp facial detail & crisp pixel-art notes
    const portraitAreaW = Math.min(state.vw * 0.94, state.vh * 0.92);
    const targetPortraitCols = state.vw < 480 ? 86 : state.vw < 900 ? 106 : 122;

    state.cellW = clamp(portraitAreaW / targetPortraitCols, 3.8, 6.6);
    state.cellH = state.cellW * 1.24;

    state.cols = Math.max(32, Math.floor(state.vw / state.cellW));
    state.rows = Math.max(32, Math.floor(state.vh / state.cellH));

    state.originX = (state.vw - state.cols * state.cellW) * 0.5;
    state.originY = (state.vh - state.rows * state.cellH) * 0.5;

    const fontSize = (state.cellH * 0.94).toFixed(2);
    state.fontSpec = `600 ${fontSize}px "JetBrains Mono", "Fira Code", "SF Mono", Consolas, monospace`;

    const total = state.cols * state.rows;
    state.dispX = new Float32Array(total);
    state.dispY = new Float32Array(total);
    state.velX = new Float32Array(total);
    state.velY = new Float32Array(total);

    sampleCanvas.width = state.cols;
    sampleCanvas.height = state.rows;

    for (const slide of state.slides) {
      slide.gridBuffer = null;
    }
    state.noteBuffers.clear();
    state.fromBuffer = null;
    state.toBuffer = null;

    initAmbientParticles();
  }

  function getImageGridRect(img) {
    const { vw, vh, cellW, cellH, originX, originY } = state;
    const topPad = Math.max(14, vh * 0.035);
    const bottomPad = Math.max(14, vh * 0.035);
    const sidePad = Math.max(10, vw * 0.025);

    const safeW = Math.max(120, vw - sidePad * 2);
    const safeH = Math.max(120, vh - topPad - bottomPad);

    const imgRatio = img.naturalWidth / img.naturalHeight;
    const safeRatio = safeW / safeH;

    let drawScreenW, drawScreenH;
    if (imgRatio > safeRatio) {
      drawScreenW = safeW;
      drawScreenH = safeW / imgRatio;
    } else {
      drawScreenH = safeH;
      drawScreenW = safeH * imgRatio;
    }

    const drawScreenX = sidePad + (safeW - drawScreenW) * 0.5;
    const drawScreenY = topPad + (safeH - drawScreenH) * 0.5;

    return {
      gx: (drawScreenX - originX) / cellW,
      gy: (drawScreenY - originY) / cellH,
      gw: drawScreenW / cellW,
      gh: drawScreenH / cellH,
    };
  }

  function sampleImageToGrid(img) {
    const { cols, rows } = state;
    const total = cols * rows;

    const rArr = new Uint8Array(total);
    const gArr = new Uint8Array(total);
    const bArr = new Uint8Array(total);
    const lumArr = new Float32Array(total);

    const rect = img && img.naturalWidth && img.naturalHeight ? getImageGridRect(img) : null;
    if (!rect) {
      return { r: rArr, g: gArr, b: bArr, lum: lumArr, rect: null };
    }

    const { gx, gy, gw, gh } = rect;

    sampleCtx.fillStyle = '#000000';
    sampleCtx.fillRect(0, 0, cols, rows);
    sampleCtx.imageSmoothingEnabled = true;
    sampleCtx.imageSmoothingQuality = 'high';
    sampleCtx.drawImage(img, gx, gy, gw, gh);

    let pixels;
    try {
      pixels = sampleCtx.getImageData(0, 0, cols, rows).data;
    } catch (err) {
      if (err && err.name === 'SecurityError') {
        showTaintedWarning();
      }
      return { r: rArr, g: gArr, b: bArr, lum: lumArr, rect };
    }

    const gxEnd = gx + gw;
    const gyEnd = gy + gh;
    const featherX = Math.max(2.0, gw * 0.06);
    const featherY = Math.max(2.0, gh * 0.06);

    const rawLumBuf = new Float32Array(total);
    let lumSum = 0;
    let lumCount = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const p = i * 4;
        const l = (0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]) / 255;
        rawLumBuf[i] = l;
        if (col >= gx && col <= gxEnd && row >= gy && row <= gyEnd && l > 0.04) {
          lumSum += l;
          lumCount++;
        }
      }
    }

    const meanLum = lumCount > 0 ? lumSum / lumCount : 0.45;
    const exposureLift = clamp(0.46 / Math.max(0.16, meanLum), 1.0, 1.85);
    const gammaExp = exposureLift > 1.25 ? 0.88 : 0.96;

    for (let row = 0; row < rows; row++) {
      const fy =
        smoothstep(gy, gy + featherY, row) *
        smoothstep(gyEnd, gyEnd - featherY, row);

      for (let col = 0; col < cols; col++) {
        const idx = row * cols + col;
        const pIdx = idx * 4;

        const fx =
          smoothstep(gx, gx + featherX, col) *
          smoothstep(gxEnd, gxEnd - featherX, col);
        const vignette = fx * fy;

        if (vignette <= 0.01) continue;

        let r = pixels[pIdx];
        let g = pixels[pIdx + 1];
        let b = pixels[pIdx + 2];

        const centerL = rawLumBuf[idx];
        let neighborAvg = centerL;
        if (row > 0 && row < rows - 1 && col > 0 && col < cols - 1) {
          neighborAvg =
            (rawLumBuf[idx - 1] +
              rawLumBuf[idx + 1] +
              rawLumBuf[idx - cols] +
              rawLumBuf[idx + cols]) *
            0.25;
        }
        const sharpenedL = clamp(centerL + (centerL - neighborAvg) * 0.85, 0, 1);
        const exposedL = Math.pow(clamp(sharpenedL * exposureLift, 0, 1), gammaExp);
        const finalLum = clamp((exposedL - 0.03) / 0.97, 0, 1) * vignette;

        const avg = (r + g + b) / 3;
        const satBoost = 1.22;
        const brightBoost = 1.22 * exposureLift;
        r = clamp((avg + (r - avg) * satBoost) * brightBoost * vignette, 0, 255);
        g = clamp((avg + (g - avg) * satBoost) * brightBoost * vignette, 0, 255);
        b = clamp((avg + (b - avg) * satBoost) * brightBoost * vignette, 0, 255);

        rArr[idx] = r;
        gArr[idx] = g;
        bArr[idx] = b;
        lumArr[idx] = finalLum;
      }
    }

    return { r: rArr, g: gArr, b: bArr, lum: lumArr, rect };
  }

  function wrapCanvasLines(measureCtx, text, maxWidth) {
    const words = text.split(/\s+/);
    const lines = [];
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureCtx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function renderNoteToGrid(noteText) {
    const { cols, rows, cellW, cellH } = state;
    const total = cols * rows;

    const rArr = new Uint8Array(total);
    const gArr = new Uint8Array(total);
    const bArr = new Uint8Array(total);
    const lumArr = new Float32Array(total);

    const aspectY = cellW / cellH;
    const maxW = cols * 0.9;
    const virtualH = rows / aspectY;
    const maxH = virtualH * 0.82;

    let fontSize = clamp(Math.floor(cols / 6.8), 13, 22);
    let lines = [];

    sampleCtx.save();
    if ('letterSpacing' in sampleCtx) {
      sampleCtx.letterSpacing = '0.6px';
    }
    while (fontSize >= 10) {
      sampleCtx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      lines = wrapCanvasLines(sampleCtx, noteText, maxW);
      const lineStep = fontSize * 1.3;
      const totalBlockH = lines.length * lineStep + fontSize * 1.65;
      if (totalBlockH <= maxH) break;
      fontSize -= 1;
    }

    sampleCtx.fillStyle = '#000000';
    sampleCtx.fillRect(0, 0, cols, rows);

    sampleCtx.scale(1, aspectY);
    sampleCtx.textAlign = 'center';
    sampleCtx.textBaseline = 'middle';

    const lineStep = fontSize * 1.28;
    const heartGap = fontSize * 1.6;
    const blockH = lines.length * lineStep + heartGap;
    const startY = (virtualH - blockH) * 0.5;

    // Rose-pink pixel heart above the love note
    sampleCtx.font = `800 ${Math.round(fontSize * 1.35)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    sampleCtx.fillStyle = '#ff5c93';
    sampleCtx.fillText('♥', cols * 0.5, startY + fontSize * 0.5);

    // Warm cream-to-blush gradient for the ASCII pixel-art words
    const textGrad = sampleCtx.createLinearGradient(0, startY + heartGap, 0, startY + blockH);
    textGrad.addColorStop(0, '#ffffff');
    textGrad.addColorStop(0.55, '#ffe0ec');
    textGrad.addColorStop(1, '#ff9ec0');

    sampleCtx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    sampleCtx.fillStyle = textGrad;

    for (let i = 0; i < lines.length; i++) {
      const y = startY + heartGap + (i + 0.5) * lineStep;
      sampleCtx.fillText(lines[i], cols * 0.5, y);
    }
    sampleCtx.restore();

    const pixels = sampleCtx.getImageData(0, 0, cols, rows).data;
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const r = pixels[p];
      const g = pixels[p + 1];
      const b = pixels[p + 2];
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (lum > 0.22) {
        // Keep letter strokes solid and readable in dense ASCII glyphs (# % & $ @)
        const crispLum = clamp(0.68 + (lum - 0.22) * 0.42, 0.68, 1);
        const boost = 1.25;
        rArr[i] = Math.min(255, (r * boost) | 0);
        gArr[i] = Math.min(255, (g * boost) | 0);
        bArr[i] = Math.min(255, (b * boost) | 0);
        lumArr[i] = crispLum;
      }
    }

    return { r: rArr, g: gArr, b: bArr, lum: lumArr, rect: null };
  }

  function getNoteBuffer(noteIdx) {
    const notes = state.loveNotes.length > 0 ? state.loveNotes : DEFAULT_LOVE_NOTES;
    const key = noteIdx % notes.length;
    if (!state.noteBuffers.has(key)) {
      state.noteBuffers.set(key, renderNoteToGrid(notes[key]));
    }
    return state.noteBuffers.get(key);
  }

  function ensureSlideBuffer(slide) {
    if (!slide) return null;
    if (!slide.gridBuffer && slide.loaded) {
      slide.gridBuffer = sampleImageToGrid(slide.img);
    }
    return slide.gridBuffer;
  }

  async function initFaceLandmarker() {
    if (state.faceLandmarker || state.faceModelLoading) return;
    state.faceModelLoading = true;
    try {
      const visionMod = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fileset = await visionMod.FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
      );
      state.faceLandmarker = await visionMod.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
          delegate: 'GPU',
        },
        runningMode: 'IMAGE',
        numFaces: 1,
      });

      for (const slide of state.slides) {
        if (slide.loaded && !slide.faceAnalyzed) {
          detectFaceForSlide(slide);
        }
      }
    } catch {
      // Gracefully falls back when offline
    } finally {
      state.faceModelLoading = false;
    }
  }

  function summarizeEye(landmarks, indices) {
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (const i of indices) {
      const pt = landmarks[i];
      if (!pt) continue;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    return {
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      rx: Math.max(0.018, (maxX - minX) * 0.58),
      ry: Math.max(0.012, (maxY - minY) * 0.72),
    };
  }

  function detectFaceForSlide(slide) {
    if (!state.faceLandmarker || !slide || !slide.loaded || slide.faceAnalyzed) return;
    slide.faceAnalyzed = true;
    try {
      const result = state.faceLandmarker.detect(slide.img);
      const landmarks = result?.faceLandmarks?.[0];
      if (!landmarks) return;

      const rightEye = summarizeEye(landmarks, RIGHT_EYE_IDX);
      const leftEye = summarizeEye(landmarks, LEFT_EYE_IDX);

      slide.face = {
        eyes: [rightEye, leftEye],
      };
    } catch {
      // Ignore detection errors
    }
  }

  function updateBlink(now, dt) {
    if (state.blinkPhase > 0) {
      state.blinkPhase += dt / state.blinkDuration;
      if (state.blinkPhase >= 1) {
        state.blinkPhase = 0;
        if (state.pendingDoubleBlink) {
          state.pendingDoubleBlink = false;
          state.nextBlinkAt = now + 130;
        } else {
          state.pendingDoubleBlink = Math.random() < 0.22;
          state.nextBlinkAt = now + 2600 + Math.random() * 2400;
        }
      }
    } else if (now >= state.nextBlinkAt) {
      state.blinkPhase = 0.001;
    }

    if (state.blinkPhase <= 0) return 0;
    if (state.blinkPhase < 0.4) {
      return smoothstep(0, 0.4, state.blinkPhase);
    }
    return 1 - smoothstep(0.4, 1, state.blinkPhase);
  }

  function showTaintedWarning() {
    if (state.taintedErrorShown) return;
    state.taintedErrorShown = true;
    noticeTitle.textContent = 'Local Browser Security Notice';
    noticeBody.innerHTML =
      'Browsers restrict reading image pixels when opened directly via <code>file://</code>. ' +
      'Choose your photos below for an instant preview, or run <code>./start.sh</code> to load the <code>images/</code> folder.';
    noticeModal.classList.remove('hidden');
  }

  function getTotalSteps() {
    if (state.slides.length <= 1) return state.slides.length;
    return state.slides.length * 2;
  }

  function isStepPhoto(stepIdx) {
    return state.slides.length <= 1 || stepIdx % 2 === 0;
  }

  function getSlideForStep(stepIdx) {
    if (state.slides.length === 0) return null;
    if (state.slides.length === 1) return state.slides[0];
    const idx = Math.floor(stepIdx / 2) % state.slides.length;
    return state.slides[idx];
  }

  function getStepBuffer(stepIdx) {
    if (state.slides.length === 0) return null;
    if (isStepPhoto(stepIdx)) {
      return ensureSlideBuffer(getSlideForStep(stepIdx));
    }
    const noteIdx = Math.floor(stepIdx / 2);
    return getNoteBuffer(noteIdx);
  }

  function stepTo(targetStep, dir = 1) {
    const total = getTotalSteps();
    if (total <= 1) return;

    const nextStep = ((targetStep % total) + total) % total;
    if (nextStep === state.stepIndex && !state.isMorphing) return;

    const currBuf = state.isMorphing && state.toBuffer ? state.toBuffer : getStepBuffer(state.stepIndex);
    state.stepIndex = nextStep;
    const nextBuf = getStepBuffer(nextStep);

    state.introActive = false;
    state.fromBuffer = currBuf;
    state.toBuffer = nextBuf;
    state.transitionDir = dir >= 0 ? 1 : -1;
    state.isMorphing = true;
    state.modeElapsedMs = 0;
  }

  function nextSlide() {
    stepTo(state.stepIndex + 1, 1);
  }

  function prevSlide() {
    stepTo(state.stepIndex - 1, -1);
  }

  function spawnTrailSpark(x, y, burst = false) {
    const char = TRAIL_CHARS[Math.floor(Math.random() * TRAIL_CHARS.length)];
    state.trailSparks.push({
      x: x + (Math.random() - 0.5) * (burst ? 24 : 10),
      y: y + (Math.random() - 0.5) * (burst ? 24 : 10),
      vx: (Math.random() - 0.5) * (burst ? 58 : 20),
      vy: -12 - Math.random() * (burst ? 48 : 24),
      life: 0,
      maxLife: burst ? 900 : 680,
      char,
      isHeart: char === '♡',
    });
    if (state.trailSparks.length > 36) {
      state.trailSparks.shift();
    }
  }

  function spawnPulse(x, y) {
    state.pulses.push({
      x,
      y,
      startTime: performance.now(),
      maxRadius: Math.max(state.vw, state.vh) * 0.36,
    });
    for (let i = 0; i < 6; i++) {
      spawnTrailSpark(x, y, true);
    }
    if (state.pulses.length > 5) state.pulses.shift();
  }

  function getFaceEyesGrid(slide, buf) {
    if (!slide || !slide.face || !buf || !buf.rect) return null;
    const { gx, gy, gw, gh } = buf.rect;
    return slide.face.eyes.map((eye) => ({
      cx: gx + eye.cx * gw,
      cy: gy + eye.cy * gh,
      rx: Math.max(1.8, eye.rx * gw),
      ry: Math.max(1.4, eye.ry * gh),
    }));
  }

  function rebuildStoryBars() {
    if (!storyBarsEl) return;
    const total = getTotalSteps();
    storyBarsEl.innerHTML = '';
    state.storyFills = [];
    state.storySegments = [];

    if (total <= 1) return;

    for (let i = 0; i < total; i++) {
      const seg = document.createElement('div');
      seg.className = 'story-segment';
      const fill = document.createElement('div');
      fill.className = 'story-segment-fill';
      seg.appendChild(fill);
      storyBarsEl.appendChild(seg);
      state.storySegments.push(seg);
      state.storyFills.push(fill);
    }
    updateStoryBars();
  }

  function updateStoryBars() {
    const total = state.storyFills.length;
    if (total === 0) return;

    const paused = state.isHolding || state.isPaused;
    storyBarsEl.classList.toggle('paused', paused);

    for (let i = 0; i < total; i++) {
      const seg = state.storySegments[i];
      const fill = state.storyFills[i];
      seg.classList.toggle('active', i === state.stepIndex);

      if (i < state.stepIndex) {
        fill.style.width = '100%';
      } else if (i === state.stepIndex) {
        if (state.isMorphing) {
          fill.style.width = '0%';
        } else {
          const holdMs = isStepPhoto(i) ? state.intervalMs : state.noteDurationMs;
          const pct = clamp((state.modeElapsedMs / holdMs) * 100, 0, 100);
          fill.style.width = `${pct.toFixed(2)}%`;
        }
      } else {
        fill.style.width = '0%';
      }
    }
  }

  function advanceSlideshow(timerDt, animDt) {
    if (state.introActive) {
      state.introElapsedMs += animDt;
      if (state.introElapsedMs >= state.introDurationMs) {
        state.introActive = false;
        state.introElapsedMs = state.introDurationMs;
      }
    }

    if (getTotalSteps() <= 1) return;

    if (state.isMorphing) {
      state.modeElapsedMs += timerDt;
      if (state.modeElapsedMs >= state.morphDurationMs) {
        state.isMorphing = false;
        state.modeElapsedMs = 0;
        state.fromBuffer = null;
        state.toBuffer = null;
      }
      updateStoryBars();
      return;
    }

    if (!state.isHolding && !state.isPaused) {
      state.modeElapsedMs += timerDt;
      const holdMs = isStepPhoto(state.stepIndex) ? state.intervalMs : state.noteDurationMs;
      if (state.modeElapsedMs >= holdMs) {
        stepTo(state.stepIndex + 1, 1);
      }
    }

    updateStoryBars();
  }

  function renderParticles(dt, tSec) {
    for (let i = 0; i < state.ambientParticles.length; i++) {
      const pt = state.ambientParticles[i];
      pt.y -= pt.vy * (dt * 0.001);
      pt.x += Math.sin(tSec * 0.8 + pt.phase) * pt.vx * (dt * 0.001);
      if (pt.y < -16) {
        pt.y = state.vh + 16;
        pt.x = Math.random() * state.vw;
      }
      const twinkle = 0.55 + 0.45 * Math.sin(tSec * 2.1 + pt.phase);
      const a = (pt.alpha * twinkle).toFixed(3);
      ctx.fillStyle = pt.isHeart
        ? `rgba(255, 92, 138, ${a})`
        : `rgba(245, 225, 255, ${a})`;
      ctx.fillText(pt.char, pt.x, pt.y);
    }

    for (let i = state.trailSparks.length - 1; i >= 0; i--) {
      const sp = state.trailSparks[i];
      sp.life += dt;
      if (sp.life >= sp.maxLife) {
        state.trailSparks.splice(i, 1);
        continue;
      }
      const p = sp.life / sp.maxLife;
      sp.x += sp.vx * (dt * 0.001);
      sp.y += sp.vy * (dt * 0.001);
      const alpha = ((1 - p) * (1 - p) * 0.88).toFixed(3);
      ctx.fillStyle = sp.isHeart
        ? `rgba(255, 92, 138, ${alpha})`
        : `rgba(255, 214, 153, ${alpha})`;
      ctx.fillText(sp.char, sp.x, sp.y);
    }
  }

  function renderFrame(now) {
    requestAnimationFrame(renderFrame);

    const rawDt = Math.max(0, now - state.lastFrameTime);
    const dt = Math.min(64, rawDt);
    const timerDt = Math.min(200, rawDt);
    state.lastFrameTime = now;

    advanceSlideshow(timerDt, dt);

    if (state.pointerActive) {
      state.pointerEnergy = Math.min(1, state.pointerEnergy + dt * 0.012);
    } else {
      state.pointerEnergy = Math.max(0, state.pointerEnergy - dt * 0.003);
    }

    const blinkAmount = updateBlink(now, dt);
    state.pulses = state.pulses.filter((p) => now - p.startTime < 1200);

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, state.vw, state.vh);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = state.fontSpec;

    const tSec = now * 0.001;
    renderParticles(dt, tSec);

    if (state.slides.length === 0) return;

    const isMorphing = state.isMorphing;
    let activeBuf = isMorphing && state.toBuffer ? state.toBuffer : getStepBuffer(state.stepIndex);
    if (!activeBuf) return;

    // Gaze & subtle parallax (only on steady photo steps after intro)
    const isPortraitSteady = !isMorphing && !state.introActive && isStepPhoto(state.stepIndex);
    let targetGazeX = 0;
    let targetGazeY = 0;
    if (isPortraitSteady) {
      if (state.pointerHasMoved) {
        targetGazeX = clamp((state.pointerX / state.vw - 0.5) * 2, -1, 1);
        targetGazeY = clamp((state.pointerY / state.vh - 0.42) * 2, -1, 1);
      } else {
        targetGazeX = Math.sin(tSec * 0.65) * 0.6;
        targetGazeY = Math.sin(tSec * 0.42) * 0.35;
      }
    }

    const lerp = 1 - Math.exp(-dt * 0.01);
    state.smoothGazeX += (targetGazeX - state.smoothGazeX) * lerp;
    state.smoothGazeY += (targetGazeY - state.smoothGazeY) * lerp;
    state.smoothTiltX += (targetGazeX * 2.8 - state.smoothTiltX) * lerp;
    state.smoothTiltY += (targetGazeY * 1.8 - state.smoothTiltY) * lerp;
    state.swipeOffsetX += (state.swipeTargetX - state.swipeOffsetX) * Math.min(1, dt * 0.02);

    const breathY = isPortraitSteady ? Math.sin(tSec * 1.45) * 1.1 : 0;

    const { cols, rows, cellW, cellH, originX, originY, dispX, dispY, velX, velY } = state;
    const rampLen = ASCII_RAMP.length;
    const scrambleLen = SCRAMBLE_CHARS.length;

    const morphT = isMorphing ? clamp(state.modeElapsedMs / state.morphDurationMs, 0, 1) : 1;
    const introT = state.introActive ? clamp(state.introElapsedMs / state.introDurationMs, 0, 1) : 1;
    const centerScreenX = state.vw * 0.5;
    const centerScreenY = state.vh * 0.48;
    const halfCols = cols * 0.5;
    const halfRows = rows * 0.5;

    const currSlide = getSlideForStep(state.stepIndex);
    const eyesGrid = isPortraitSteady ? getFaceEyesGrid(currSlide, activeBuf) : null;
    const gazeShiftCol = Math.round(state.smoothGazeX * 1.6);
    const gazeShiftRow = Math.round(state.smoothGazeY * 0.9);

    // Repulsion physics constants (normalized to 60fps step)
    const dtStep = Math.min(2.2, dt / 16.67);
    const repelRadius = state.vw < 560 ? 96 : 148;
    const repelRadiusSq = repelRadius * repelRadius;
    const repelStrength = state.vw < 560 ? 4.4 : 6.2;
    const springK = 0.095;
    const damping = Math.pow(0.79, dtStep);

    const fromBuf = state.fromBuffer;
    const toBuf = state.toBuffer;

    for (let row = 0; row < rows; row++) {
      const baseY = originY + (row + 0.5) * cellH + breathY + state.smoothTiltY;
      const normRow = row / rows;

      for (let col = 0; col < cols; col++) {
        let sampleCol = col;
        let sampleRow = row;
        let eyelidOverride = 0;

        if (eyesGrid) {
          for (let e = 0; e < eyesGrid.length; e++) {
            const eye = eyesGrid[e];
            const dx = col - eye.cx;
            const dy = row - eye.cy;
            const nx = dx / eye.rx;
            const ny = dy / eye.ry;
            if (nx * nx + ny * ny <= 1.2) {
              if (blinkAmount > 0.08) {
                const topEdge = eye.cy - eye.ry * 0.95;
                const bottomEdge = eye.cy + eye.ry * 0.85;
                const lidY = topEdge + (bottomEdge - topEdge) * blinkAmount;
                if (row < lidY - 0.55) {
                  eyelidOverride = 1;
                } else if (Math.abs(row - lidY) <= 0.7) {
                  eyelidOverride = 2;
                }
              } else {
                sampleCol = clamp(col - gazeShiftCol, 0, cols - 1);
                sampleRow = clamp(row - gazeShiftRow, 0, rows - 1);
              }
              break;
            }
          }
        }

        const idx = row * cols + col;
        const sIdx = sampleRow * cols + sampleCol;
        let homeX = originX + (col + 0.5) * cellW + state.smoothTiltX + state.swipeOffsetX;
        let homeY = baseY;

        let lum = activeBuf.lum[sIdx];
        let r = activeBuf.r[sIdx];
        let g = activeBuf.g[sIdx];
        let b = activeBuf.b[sIdx];
        let scrambleBoost = 0;

        if (state.introActive) {
          const rNorm = Math.min(1, Math.hypot((col - halfCols) / halfCols, (row - halfRows) / halfRows));
          const localIntro = clamp(introT * 1.35 - rNorm * 0.35, 0, 1);
          if (localIntro <= 0.01) continue;

          // Elastic 3D pop-out toward viewer (overshoots > 1.0x then locks onto 1.0x)
          const c1 = 1.95;
          const c3 = c1 + 1;
          const u = localIntro - 1;
          const back = 1 + c3 * u * u * u + c1 * u * u;
          const popScale = 0.24 + 0.76 * back;

          homeX = centerScreenX + (homeX - centerScreenX) * popScale;
          homeY = centerScreenY + (homeY - centerScreenY) * popScale;

          const emergeAlpha = smoothstep(0, 0.45, localIntro);
          const surgeGlow = Math.sin(localIntro * Math.PI) * 0.28;
          lum = clamp(lum * emergeAlpha + surgeGlow * lum, 0, 1);
          r = Math.min(255, r * (emergeAlpha + surgeGlow));
          g = Math.min(255, g * (emergeAlpha + surgeGlow));
          b = Math.min(255, b * (emergeAlpha + surgeGlow));

          if (localIntro < 0.72) {
            scrambleBoost = Math.max(scrambleBoost, (1 - localIntro / 0.72) * 0.75);
          }
        } else if (isMorphing && fromBuf && toBuf) {
          const dirCol = state.transitionDir >= 0 ? col / cols : 1 - col / cols;
          const wavePos = dirCol * 0.58 + normRow * 0.42;
          const localP = smoothstep(wavePos * 0.5, wavePos * 0.5 + 0.5, morphT);
          const invP = 1 - localP;

          lum = fromBuf.lum[idx] * invP + toBuf.lum[idx] * localP;
          r = fromBuf.r[idx] * invP + toBuf.r[idx] * localP;
          g = fromBuf.g[idx] * invP + toBuf.g[idx] * localP;
          b = fromBuf.b[idx] * invP + toBuf.b[idx] * localP;

          if (localP > 0.08 && localP < 0.92) {
            scrambleBoost = Math.sin(localP * Math.PI);
          }
        }

        // Update spring displacement cleanly even when returning to rest
        let dxDisp = dispX[idx];
        let dyDisp = dispY[idx];
        let vx = velX[idx];
        let vy = velY[idx];

        const activeCell = lum >= 0.032 || scrambleBoost >= 0.15 || eyelidOverride !== 0;

        if (activeCell && state.pointerEnergy > 0.02) {
          const cx = homeX + dxDisp * 0.35;
          const cy = homeY + dyDisp * 0.35;
          const pdx = cx - state.pointerX;
          const pdy = cy - state.pointerY;
          const distSq = pdx * pdx + pdy * pdy;

          if (distSq < repelRadiusSq && distSq > 0.5) {
            const dist = Math.sqrt(distSq);
            const t = 1 - dist / repelRadius;
            // Smooth parting force + subtle tangential swirl away from cursor
            const force = t * t * repelStrength * state.pointerEnergy * dtStep;
            const nx = pdx / dist;
            const ny = pdy / dist;
            vx += (nx - ny * 0.18) * force;
            vy += (ny + nx * 0.18) * force;
          }
        }

        // Elastic spring back to home position
        if (dxDisp !== 0 || dyDisp !== 0 || vx !== 0 || vy !== 0) {
          vx = (vx - dxDisp * springK * dtStep) * damping;
          vy = (vy - dyDisp * springK * dtStep) * damping;
          dxDisp += vx * dtStep;
          dyDisp += vy * dtStep;

          if (Math.abs(dxDisp) < 0.04 && Math.abs(dyDisp) < 0.04 && Math.abs(vx) < 0.04 && Math.abs(vy) < 0.04) {
            dxDisp = 0;
            dyDisp = 0;
            vx = 0;
            vy = 0;
          } else {
            // Soft max leash so pixels flow smoothly without flying off screen
            dxDisp = clamp(dxDisp, -38, 38);
            dyDisp = clamp(dyDisp, -38, 38);
          }

          dispX[idx] = dxDisp;
          dispY[idx] = dyDisp;
          velX[idx] = vx;
          velY[idx] = vy;
        }

        if (!activeCell) continue;

        const drawX = homeX + dxDisp;
        const drawY = homeY + dyDisp;
        const dispMag = Math.hypot(dxDisp, dyDisp);
        const dispGlow = clamp(dispMag / 22, 0, 1);

        const shimmer = Math.sin(col * 0.14 + row * 0.09 - tSec * 1.9) * 0.04;
        let displayLum = clamp(lum + shimmer + scrambleBoost * 0.14 + dispGlow * 0.22, 0, 1);

        if (dispGlow > 0.05) {
          r = Math.min(255, r + dispGlow * 85);
          g = Math.min(255, g + dispGlow * 32);
          b = Math.min(255, b + dispGlow * 62);
        }

        let forceHeart = false;

        // Expanding tap / click ripple wave
        for (let p = 0; p < state.pulses.length; p++) {
          const pulse = state.pulses[p];
          const age = (now - pulse.startTime) / 1200;
          const ringR = age * pulse.maxRadius;
          const dist = Math.hypot(drawX - pulse.x, drawY - pulse.y);
          const diff = Math.abs(dist - ringR);
          if (diff < 32) {
            const waveForce = (1 - diff / 32) * (1 - age);
            displayLum = clamp(displayLum + waveForce * 0.4, 0, 1);
            r = Math.min(255, r + waveForce * 95);
            g = Math.min(255, g + waveForce * 38);
            b = Math.min(255, b + waveForce * 68);
            if (waveForce > 0.4 && ((col + row) % 7 === 0)) {
              forceHeart = true;
            }
          }
        }

        let char;
        if (forceHeart) {
          char = '♡';
        } else if (eyelidOverride === 1) {
          const skinRow = clamp(row - 3, 0, rows - 1);
          const skinIdx = skinRow * cols + col;
          r = Math.max(r, activeBuf.r[skinIdx]);
          g = Math.max(g, activeBuf.g[skinIdx]);
          b = Math.max(b, activeBuf.b[skinIdx]);
          char = ':';
        } else if (eyelidOverride === 2) {
          char = '-';
          r = (r * 0.55) | 0;
          g = (g * 0.55) | 0;
          b = (b * 0.55) | 0;
        } else if (scrambleBoost > 0.28) {
          const scIdx =
            Math.floor(Math.abs(Math.sin(col * 19.3 + row * 7.1 + tSec * 18)) * scrambleLen) %
            scrambleLen;
          char = SCRAMBLE_CHARS[scIdx];
        } else {
          const charIdx = Math.min(rampLen - 1, Math.floor(displayLum * (rampLen - 1)));
          char = ASCII_RAMP[charIdx];
        }

        if (char === ' ') continue;

        const boost = scrambleBoost > 0.2 ? 1 + scrambleBoost * 0.22 : 1;
        const fr = Math.min(255, (r * boost) | 0);
        const fg = Math.min(255, (g * boost) | 0);
        const fb = Math.min(255, (b * boost) | 0);

        ctx.fillStyle = `rgb(${fr},${fg},${fb})`;
        ctx.fillText(char, drawX, drawY);
      }
    }
  }

  function loadImageEntry(entry, order = 0) {
    return new Promise((resolve) => {
      const src = typeof entry === 'string' ? entry : entry.src;
      const resolvedSrc = src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('http')
        ? src
        : `images/${src}`;

      const img = new Image();
      img.onload = () => {
        const slide = {
          order,
          src: resolvedSrc,
          img,
          loaded: true,
          gridBuffer: null,
          face: null,
          faceAnalyzed: false,
        };
        if (state.faceLandmarker) {
          detectFaceForSlide(slide);
        }
        resolve(slide);
      };
      img.onerror = () => {
        console.warn('Failed to load image:', resolvedSrc);
        resolve(null);
      };
      img.src = resolvedSrc;
    });
  }

  async function loadSlidesProgressively(entries) {
    state.slides = [];
    state.stepIndex = 0;
    state.isMorphing = false;
    state.modeElapsedMs = 0;
    state.introActive = false;
    state.introElapsedMs = 0;
    state.fromBuffer = null;
    state.toBuffer = null;

    if (entries.length === 0) return 0;

    const firstSlide = await loadImageEntry(entries[0], 0);
    if (firstSlide) {
      state.slides.push(firstSlide);
      state.introActive = true;
      state.introElapsedMs = 0;
      rebuildStoryBars();
    }

    const restTasks = entries.slice(1).map((entry, idx) =>
      loadImageEntry(entry, idx + 1).then((slide) => {
        if (!slide) return;
        const activeSlide = getSlideForStep(state.stepIndex);
        const onPhotoStep = isStepPhoto(state.stepIndex);
        state.slides.push(slide);
        state.slides.sort((a, b) => a.order - b.order);

        if (activeSlide && onPhotoStep && state.slides.length > 1) {
          const newSlideIdx = Math.max(0, state.slides.indexOf(activeSlide));
          state.stepIndex = newSlideIdx * 2;
        }
        rebuildStoryBars();
      })
    );

    await Promise.all(restTasks);
    return state.slides.length;
  }

  async function loadFromManifest() {
    let manifest = window.ASCII_PORTRAIT_MANIFEST || null;

    if (window.location.protocol !== 'file:') {
      try {
        const res = await fetch('images/manifest.json', { cache: 'no-store' });
        if (res.ok) {
          manifest = await res.json();
        }
      } catch {
        // Fallback to window.ASCII_PORTRAIT_MANIFEST
      }
    }

    if (!manifest) {
      manifest = { images: ['dp.jpg'] };
    }

    if (Number.isFinite(manifest.intervalMs) && manifest.intervalMs >= 1000) {
      state.intervalMs = manifest.intervalMs;
    }
    if (Array.isArray(manifest.loveNotes) && manifest.loveNotes.length > 0) {
      state.loveNotes = manifest.loveNotes;
    }

    const entries = Array.isArray(manifest.images) ? manifest.images : [];
    const loadedCount = await loadSlidesProgressively(entries);

    if (loadedCount === 0) {
      noticeTitle.textContent = 'No photos found yet';
      noticeBody.innerHTML =
        'Add photos into the <code>images/</code> folder and push to Vercel (or run <code>./update-images.sh</code> locally), or choose photos below to preview right now.';
      noticeModal.classList.remove('hidden');
    }
  }

  async function loadLocalFiles(fileList) {
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    for (const s of state.slides) {
      if (s.src && s.src.startsWith('blob:')) {
        URL.revokeObjectURL(s.src);
      }
    }

    const entries = imageFiles.map((file) => ({
      src: URL.createObjectURL(file),
    }));

    noticeModal.classList.add('hidden');
    await loadSlidesProgressively(entries);
  }

  function bindEvents() {
    window.addEventListener('resize', computeGrid);

    btnNoticePick.addEventListener('click', () => fileInput.click());
    btnNoticeClose.addEventListener('click', () => noticeModal.classList.add('hidden'));

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        loadLocalFiles(e.target.files);
        e.target.value = '';
      }
    });

    let swipePointerId = null;
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeStartAt = 0;
    let swipeActive = false;
    let lastWheelSwipeAt = 0;

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerHasMoved = true;
      state.pointerActive = true;

      if (swipePointerId === null && (e.pointerType !== 'mouse' || e.button === 0)) {
        swipePointerId = e.pointerId;
        swipeStartX = e.clientX;
        swipeStartY = e.clientY;
        swipeStartAt = performance.now();
        swipeActive = true;
        state.isHolding = true;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if unsupported
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerHasMoved = true;
      state.pointerActive = true;

      if (Math.hypot(e.clientX - state.lastTrailX, e.clientY - state.lastTrailY) > 18) {
        state.lastTrailX = e.clientX;
        state.lastTrailY = e.clientY;
        spawnTrailSpark(e.clientX, e.clientY, false);
      }

      if (swipeActive && e.pointerId === swipePointerId) {
        const dx = e.clientX - swipeStartX;
        state.swipeTargetX = clamp(dx * 0.16, -34, 34);
      }
    });

    function finishPointerSwipe(e) {
      if (!swipeActive || e.pointerId !== swipePointerId) return;
      const dx = e.clientX - swipeStartX;
      const dy = e.clientY - swipeStartY;
      const holdMs = performance.now() - swipeStartAt;

      swipeActive = false;
      swipePointerId = null;
      state.isHolding = false;
      state.swipeTargetX = 0;

      if (e.pointerType !== 'mouse') {
        state.pointerActive = false;
      }

      if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (dx < 0) nextSlide();
        else prevSlide();
      } else if (holdMs < 260 && Math.hypot(dx, dy) < 12) {
        spawnPulse(e.clientX, e.clientY);
      }
    }

    canvas.addEventListener('pointerup', finishPointerSwipe);
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerId === swipePointerId) {
        swipeActive = false;
        swipePointerId = null;
        state.isHolding = false;
        state.swipeTargetX = 0;
        state.pointerActive = false;
      }
    });

    window.addEventListener('blur', () => {
      swipeActive = false;
      swipePointerId = null;
      state.isHolding = false;
      state.swipeTargetX = 0;
      state.pointerActive = false;
    });

    canvas.addEventListener('pointerleave', () => {
      state.pointerActive = false;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        const now = performance.now();
        if (now - lastWheelSwipeAt < 480) return;
        if (Math.abs(e.deltaX) > 28 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.3) {
          lastWheelSwipeAt = now;
          if (e.deltaX > 0) nextSlide();
          else prevSlide();
        }
      },
      { passive: true }
    );

    window.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') nextSlide();
      else if (e.key === 'ArrowLeft') prevSlide();
      else if (e.key === ' ') {
        e.preventDefault();
        state.isPaused = !state.isPaused;
      }
    });

    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      state.dragCounter++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      state.dragCounter = Math.max(0, state.dragCounter - 1);
      if (state.dragCounter === 0) dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      state.dragCounter = 0;
      dropOverlay.classList.add('hidden');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        loadLocalFiles(e.dataTransfer.files);
      }
    });
  }

  async function init() {
    computeGrid();
    bindEvents();
    initFaceLandmarker();
    await loadFromManifest();
    requestAnimationFrame(renderFrame);
  }

  init();
})();
