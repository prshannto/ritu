(() => {
  'use strict';

  const ASCII_RAMP = ' .:-=+*#%&$@';
  const SCRAMBLE_CHARS = '@#%&$*+=-:.';

  const RIGHT_EYE_IDX = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
  const LEFT_EYE_IDX = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];

  // DOM References
  const canvas = document.getElementById('ascii-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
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
    cellW: 10,
    cellH: 12.4,
    originX: 0,
    originY: 0,
    fontSpec: '700 12px monospace',

    intervalMs: 4000,
    transitionDurationMs: 1150,

    slides: [], // { order, src, img, loaded, gridBuffer, face }
    currentIndex: 0,
    previousIndex: 0,
    slideElapsedMs: 0,
    transitionElapsedMs: 0,
    isTransitioning: false,
    transitionDir: 1,

    // Pointer / Gaze / Parallax / Swipe
    pointerX: 0,
    pointerY: 0,
    pointerHasMoved: false,
    pointerActive: false,
    swipeOffsetX: 0,
    swipeTargetX: 0,
    smoothGazeX: 0,
    smoothGazeY: 0,
    smoothTiltX: 0,
    smoothTiltY: 0,

    // Blink scheduler
    blinkPhase: 0, // 0 = open, >0 = blinking
    nextBlinkAt: 2200,
    blinkDuration: 190,
    pendingDoubleBlink: false,

    // Tap pulses
    pulses: [],

    // FaceLandmarker (loaded lazily from CDN, optional)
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

    // Crisp, small dot-matrix pixels for high facial detail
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

    sampleCanvas.width = state.cols;
    sampleCanvas.height = state.rows;

    for (const slide of state.slides) {
      slide.gridBuffer = null;
    }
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
      screenX: drawScreenX,
      screenY: drawScreenY,
      screenW: drawScreenW,
      screenH: drawScreenH,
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

    // Adaptive exposure lift for dim/warm photos so facial features glow clearly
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

  function ensureSlideBuffer(slide) {
    if (!slide) return null;
    if (!slide.gridBuffer && slide.loaded) {
      slide.gridBuffer = sampleImageToGrid(slide.img);
    }
    return slide.gridBuffer;
  }

  // Lazy-load MediaPipe FaceLandmarker from jsDelivr for automatic blinking & eye-tracking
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

      // Analyze any slides that already finished loading
      for (const slide of state.slides) {
        if (slide.loaded && !slide.faceAnalyzed) {
          detectFaceForSlide(slide);
        }
      }
    } catch {
      // Offline or blocked CDN — gracefully falls back to shimmer, breathing, parallax, and morphs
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
      const chin = landmarks[152] || { x: (rightEye.cx + leftEye.cx) * 0.5, y: 0.75 };

      slide.face = {
        eyes: [rightEye, leftEye],
        centerX: (rightEye.cx + leftEye.cx) * 0.5,
        centerY: (rightEye.cy + leftEye.cy) * 0.5,
        chinY: chin.y,
      };
    } catch {
      // Ignore detection failures on unusual images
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
    // Fast close (0..0.4), slightly slower open (0.4..1)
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

  function goToSlide(targetIndex, dir = 1) {
    if (state.slides.length <= 1) return;
    const nextIdx = (targetIndex + state.slides.length) % state.slides.length;
    if (nextIdx === state.currentIndex) return;

    state.previousIndex = state.currentIndex;
    state.currentIndex = nextIdx;
    state.transitionDir = dir >= 0 ? 1 : -1;
    state.isTransitioning = true;
    state.transitionElapsedMs = 0;
    state.slideElapsedMs = 0;
  }

  function nextSlide() {
    goToSlide(state.currentIndex + 1, 1);
  }

  function prevSlide() {
    goToSlide(state.currentIndex - 1, -1);
  }

  function spawnPulse(x, y) {
    state.pulses.push({
      x,
      y,
      startTime: performance.now(),
      maxRadius: Math.max(state.vw, state.vh) * 0.36,
    });
    if (state.pulses.length > 4) state.pulses.shift();
  }

  function getFaceEyesGrid(slide, buf) {
    if (!slide || !slide.face || !buf || !buf.rect) return null;
    const { gx, gy, gw, gh } = buf.rect;
    return slide.face.eyes.map((eye) => ({
      cx: gx + eye.cx * gw,
      cy: gy + eye.cy * gh,
      rx: Math.max(1.6, eye.rx * gw),
      ry: Math.max(1.2, eye.ry * gh),
    }));
  }

  function renderFrame(now) {
    requestAnimationFrame(renderFrame);

    const rawDt = Math.max(0, now - state.lastFrameTime);
    const dt = Math.min(64, rawDt);
    const timerDt = Math.min(200, rawDt);
    state.lastFrameTime = now;

    // 4-second auto-transition timer
    if (state.slides.length > 1) {
      if (state.isTransitioning) {
        state.transitionElapsedMs += timerDt;
        if (state.transitionElapsedMs >= state.transitionDurationMs) {
          state.isTransitioning = false;
          state.transitionElapsedMs = 0;
        }
      }
      state.slideElapsedMs += timerDt;
      if (state.slideElapsedMs >= state.intervalMs) {
        nextSlide();
      }
    }

    const blinkAmount = updateBlink(now, dt);
    state.pulses = state.pulses.filter((p) => now - p.startTime < 1200);

    // Clear pure black background
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, state.vw, state.vh);

    if (state.slides.length === 0) return;

    const currSlide = state.slides[state.currentIndex];
    const currBuf = ensureSlideBuffer(currSlide);
    if (!currBuf) return;

    const prevSlideObj = state.isTransitioning ? state.slides[state.previousIndex] : null;
    const prevBuf = prevSlideObj ? ensureSlideBuffer(prevSlideObj) : null;

    const tSec = now * 0.001;

    // Target gaze & subtle 3D parallax (cursor/touch or gentle idle gaze)
    let targetGazeX, targetGazeY;
    if (state.pointerHasMoved) {
      targetGazeX = clamp((state.pointerX / state.vw - 0.5) * 2, -1, 1);
      targetGazeY = clamp((state.pointerY / state.vh - 0.42) * 2, -1, 1);
    } else {
      targetGazeX = Math.sin(tSec * 0.65) * 0.6;
      targetGazeY = Math.sin(tSec * 0.42) * 0.35;
    }

    const lerp = 1 - Math.exp(-dt * 0.01);
    state.smoothGazeX += (targetGazeX - state.smoothGazeX) * lerp;
    state.smoothGazeY += (targetGazeY - state.smoothGazeY) * lerp;
    state.smoothTiltX += (targetGazeX * 3.2 - state.smoothTiltX) * lerp;
    state.smoothTiltY += (targetGazeY * 2.2 - state.smoothTiltY) * lerp;
    state.swipeOffsetX += (state.swipeTargetX - state.swipeOffsetX) * Math.min(1, dt * 0.02);

    // Gentle living breathing vertical motion
    const breathY = Math.sin(tSec * 1.45) * 1.15;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = state.fontSpec;

    const { cols, rows, cellW, cellH, originX, originY } = state;
    const transT = state.isTransitioning
      ? clamp(state.transitionElapsedMs / state.transitionDurationMs, 0, 1)
      : 1;

    const rampLen = ASCII_RAMP.length;
    const scrambleLen = SCRAMBLE_CHARS.length;

    const eyesGrid = !state.isTransitioning ? getFaceEyesGrid(currSlide, currBuf) : null;
    const gazeShiftCol = Math.round(state.smoothGazeX * 1.6);
    const gazeShiftRow = Math.round(state.smoothGazeY * 0.9);

    for (let row = 0; row < rows; row++) {
      const baseY = originY + (row + 0.5) * cellH + breathY + state.smoothTiltY;
      const normRow = row / rows;

      for (let col = 0; col < cols; col++) {
        let sampleCol = col;
        let sampleRow = row;
        let eyelidOverride = 0; // 0 = open, 1 = eyelid skin, 2 = closed lash line

        // Apply blinking + eye-tracking on detected eyes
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
                } else if (Math.abs(row - lidY) <= 0.65) {
                  eyelidOverride = 2;
                }
              } else {
                // Eye tracking: shift pupil/iris sample smoothly toward gaze
                sampleCol = clamp(col - gazeShiftCol, 0, cols - 1);
                sampleRow = clamp(row - gazeShiftRow, 0, rows - 1);
              }
              break;
            }
          }
        }

        const idx = row * cols + col;
        const sIdx = sampleRow * cols + sampleCol;
        const baseX = originX + (col + 0.5) * cellW + state.smoothTiltX + state.swipeOffsetX;

        let lum = currBuf.lum[sIdx];
        let r = currBuf.r[sIdx];
        let g = currBuf.g[sIdx];
        let b = currBuf.b[sIdx];
        let scrambleBoost = 0;

        if (state.isTransitioning && prevBuf) {
          const dirCol = state.transitionDir >= 0 ? col / cols : 1 - col / cols;
          const wavePos = dirCol * 0.6 + normRow * 0.4;
          const localP = smoothstep(wavePos * 0.52, wavePos * 0.52 + 0.48, transT);
          const invP = 1 - localP;

          lum = prevBuf.lum[idx] * invP + currBuf.lum[idx] * localP;
          r = prevBuf.r[idx] * invP + currBuf.r[idx] * localP;
          g = prevBuf.g[idx] * invP + currBuf.g[idx] * localP;
          b = prevBuf.b[idx] * invP + currBuf.b[idx] * localP;

          if (localP > 0.08 && localP < 0.92) {
            scrambleBoost = Math.sin(localP * Math.PI);
          }
        }

        if (lum < 0.032 && scrambleBoost < 0.15 && eyelidOverride === 0) {
          continue;
        }

        // Gentle living wave shimmer across the portrait
        const shimmer = Math.sin(col * 0.14 + row * 0.09 - tSec * 1.9) * 0.04;
        let displayLum = clamp(lum + shimmer + scrambleBoost * 0.14, 0, 1);

        // Tap pulse highlight
        for (let p = 0; p < state.pulses.length; p++) {
          const pulse = state.pulses[p];
          const age = (now - pulse.startTime) / 1200;
          const ringR = age * pulse.maxRadius;
          const dist = Math.hypot(baseX - pulse.x, baseY - pulse.y);
          const diff = Math.abs(dist - ringR);
          if (diff < 32) {
            const waveForce = (1 - diff / 32) * (1 - age);
            displayLum = clamp(displayLum + waveForce * 0.38, 0, 1);
            r = Math.min(255, r + waveForce * 70);
            g = Math.min(255, g + waveForce * 35);
            b = Math.min(255, b + waveForce * 55);
          }
        }

        let char;
        if (eyelidOverride === 1) {
          // Closed upper eyelid skin tone sampled from just above the brow/cheek
          const skinRow = clamp(row - 3, 0, rows - 1);
          const skinIdx = skinRow * cols + col;
          r = Math.max(r, currBuf.r[skinIdx]);
          g = Math.max(g, currBuf.g[skinIdx]);
          b = Math.max(b, currBuf.b[skinIdx]);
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
        ctx.fillText(char, baseX, baseY);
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
    state.currentIndex = 0;
    state.previousIndex = 0;
    state.slideElapsedMs = 0;
    state.isTransitioning = false;

    if (entries.length === 0) return 0;

    const firstSlide = await loadImageEntry(entries[0], 0);
    if (firstSlide) {
      state.slides.push(firstSlide);
    }

    const restTasks = entries.slice(1).map((entry, idx) =>
      loadImageEntry(entry, idx + 1).then((slide) => {
        if (!slide) return;
        const activeSlide = state.slides[state.currentIndex] || null;
        const prevSlide = state.slides[state.previousIndex] || null;

        state.slides.push(slide);
        state.slides.sort((a, b) => a.order - b.order);

        if (activeSlide) {
          state.currentIndex = Math.max(0, state.slides.indexOf(activeSlide));
        }
        if (prevSlide) {
          state.previousIndex = Math.max(0, state.slides.indexOf(prevSlide));
        }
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
    let swipeActive = false;
    let lastWheelSwipeAt = 0;

    canvas.addEventListener('pointerdown', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerHasMoved = true;
      state.pointerActive = true;

      if (swipePointerId === null && (e.pointerType !== 'mouse' || e.button === 0)) {
        swipePointerId = e.pointerId;
        swipeStartX = e.clientX;
        swipeStartY = e.clientY;
        swipeActive = true;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if pointer capture is unsupported
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerHasMoved = true;
      state.pointerActive = true;

      if (swipeActive && e.pointerId === swipePointerId) {
        const dx = e.clientX - swipeStartX;
        state.swipeTargetX = clamp(dx * 0.16, -34, 34);
      }
    });

    function finishPointerSwipe(e) {
      if (!swipeActive || e.pointerId !== swipePointerId) return;
      const dx = e.clientX - swipeStartX;
      const dy = e.clientY - swipeStartY;

      swipeActive = false;
      swipePointerId = null;
      state.swipeTargetX = 0;

      if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (dx < 0) nextSlide();
        else prevSlide();
      } else if (Math.hypot(dx, dy) < 12) {
        spawnPulse(e.clientX, e.clientY);
      }
    }

    canvas.addEventListener('pointerup', finishPointerSwipe);
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerId === swipePointerId) {
        swipeActive = false;
        swipePointerId = null;
        state.swipeTargetX = 0;
      }
    });

    canvas.addEventListener('pointerleave', () => {
      state.pointerActive = false;
    });

    // Trackpad horizontal swipe support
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
