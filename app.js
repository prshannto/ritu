(() => {
  'use strict';

  const ASCII_RAMP = ' .:-=+*#%&$@';
  const SCRAMBLE_CHARS = '@#%&$*+=-:.';
  const AMBIENT_CHARS = ['·', '✦', '+', '♡', '.'];

  const PALETTES = [
    { id: 'color', label: 'Color', dot: 'linear-gradient(135deg, #ff5c8a, #ffd166, #6ecbff)' },
    { id: 'rose', label: 'Rose', dot: 'linear-gradient(135deg, #ff3d7f, #ffb3c6)' },
    { id: 'gold', label: 'Gold', dot: 'linear-gradient(135deg, #f7971e, #ffd200)' },
    { id: 'cyan', label: 'Neon', dot: 'linear-gradient(135deg, #00f5d4, #00bbf9)' },
    { id: 'matrix', label: 'Matrix', dot: 'linear-gradient(135deg, #00c853, #69f0ae)' },
  ];

  const TRANSITIONS = [
    { id: 'wave', label: 'Wave' },
    { id: 'cascade', label: 'Cascade' },
    { id: 'fade', label: 'Fade' },
  ];

  // DOM References
  const appEl = document.getElementById('app');
  const canvas = document.getElementById('ascii-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });

  const siteTitleEl = document.getElementById('site-title');
  const siteSubtitleEl = document.getElementById('site-subtitle');
  const counterCurrentEl = document.getElementById('counter-current');
  const counterTotalEl = document.getElementById('counter-total');
  const captionBarEl = document.getElementById('caption-bar');
  const captionTextEl = document.getElementById('caption-text');
  const progressFillEl = document.getElementById('progress-fill');
  const dotsContainerEl = document.getElementById('dots-container');

  const btnPrev = document.getElementById('btn-prev');
  const btnPlay = document.getElementById('btn-play');
  const btnNext = document.getElementById('btn-next');
  const iconPause = document.getElementById('icon-pause');
  const iconPlay = document.getElementById('icon-play');
  const btnPalette = document.getElementById('btn-palette');
  const paletteDotEl = document.getElementById('palette-dot');
  const paletteLabelEl = document.getElementById('palette-label');
  const btnTransition = document.getElementById('btn-transition');
  const transitionLabelEl = document.getElementById('transition-label');
  const btnUpload = document.getElementById('btn-upload');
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

  // State
  const state = {
    vw: 0,
    vh: 0,
    dpr: 1,
    cols: 0,
    rows: 0,
    cellW: 8,
    cellH: 10,
    originX: 0,
    originY: 0,
    fontSpec: '700 10px monospace',

    intervalMs: 4000,
    transitionDurationMs: 1150,
    isPlaying: true,

    slides: [], // { src, caption, img, gridBuffer }
    currentIndex: 0,
    previousIndex: 0,
    slideElapsedMs: 0,
    transitionElapsedMs: 0,
    isTransitioning: false,

    paletteIndex: 0,
    transitionIndex: 0,

    pointerX: -9999,
    pointerY: -9999,
    pointerActive: false,
    pointerEnergy: 0,

    pulses: [], // { x, y, startTime, maxRadius }
    ambientParticles: [],
    colSeeds: new Float32Array(0),

    lastFrameTime: performance.now(),
    idleTimer: null,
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

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function resetIdleTimer() {
    appEl.classList.remove('hud-idle');
    clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      appEl.classList.add('hud-idle');
    }, 3500);
  }

  function initAmbientParticles() {
    const count = state.vw < 560 ? 28 : 48;
    const list = [];
    for (let i = 0; i < count; i++) {
      list.push({
        x: Math.random() * state.vw,
        y: Math.random() * state.vh,
        vy: 8 + Math.random() * 18,
        vx: (Math.random() - 0.5) * 6,
        alpha: 0.08 + Math.random() * 0.24,
        phase: Math.random() * Math.PI * 2,
        char: AMBIENT_CHARS[i % AMBIENT_CHARS.length],
        isHeart: AMBIENT_CHARS[i % AMBIENT_CHARS.length] === '♡',
      });
    }
    state.ambientParticles = list;
  }

  function computeGrid() {
    state.vw = window.innerWidth;
    state.vh = window.innerHeight;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(state.vw * state.dpr);
    canvas.height = Math.floor(state.vh * state.dpr);
    canvas.style.width = `${state.vw}px`;
    canvas.style.height = `${state.vh}px`;

    // Size cells relative to portrait area so the face always gets crisp detail
    const portraitAreaW = Math.min(state.vw * 0.92, state.vh * 0.85);
    const targetPortraitCols = state.vw < 480 ? 84 : state.vw < 900 ? 104 : 118;

    state.cellW = clamp(portraitAreaW / targetPortraitCols, 3.9, 6.8);
    state.cellH = state.cellW * 1.26;

    state.cols = Math.max(32, Math.floor(state.vw / state.cellW));
    state.rows = Math.max(32, Math.floor(state.vh / state.cellH));

    state.originX = (state.vw - state.cols * state.cellW) * 0.5;
    state.originY = (state.vh - state.rows * state.cellH) * 0.5;

    const fontSize = (state.cellH * 0.92).toFixed(2);
    state.fontSpec = `600 ${fontSize}px "JetBrains Mono", "Fira Code", "SF Mono", Consolas, monospace`;

    // Deterministic column seeds for cascade transitions
    state.colSeeds = new Float32Array(state.cols);
    for (let c = 0; c < state.cols; c++) {
      state.colSeeds[c] = (Math.sin(c * 12.9898) * 43758.5453) % 1;
      if (state.colSeeds[c] < 0) state.colSeeds[c] += 1;
    }

    sampleCanvas.width = state.cols;
    sampleCanvas.height = state.rows;

    // Invalidate cached grid buffers so they resample sharply for the new dimensions
    for (const slide of state.slides) {
      slide.gridBuffer = null;
    }

    initAmbientParticles();
  }

  function sampleImageToGrid(img) {
    const { cols, rows, vw, vh, cellW, cellH, originX, originY } = state;
    const total = cols * rows;

    const rArr = new Uint8Array(total);
    const gArr = new Uint8Array(total);
    const bArr = new Uint8Array(total);
    const lumArr = new Float32Array(total);

    if (!img || !img.naturalWidth || !img.naturalHeight) {
      return { r: rArr, g: gArr, b: bArr, lum: lumArr };
    }

    // Fit image within safe portrait viewport area (leaves breathing room for HUD)
    const topPad = Math.max(54, vh * 0.085);
    const bottomPad = Math.max(84, vh * 0.13);
    const sidePad = Math.max(10, vw * 0.035);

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

    // Map screen rectangle into sampling grid coordinates so aspect ratio stays 1:1
    const gx = (drawScreenX - originX) / cellW;
    const gy = (drawScreenY - originY) / cellH;
    const gw = drawScreenW / cellW;
    const gh = drawScreenH / cellH;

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
      return { r: rArr, g: gArr, b: bArr, lum: lumArr };
    }

    const gxEnd = gx + gw;
    const gyEnd = gy + gh;
    const featherX = Math.max(2.5, gw * 0.065);
    const featherY = Math.max(2.5, gh * 0.065);

    // Precompute raw luminance for subtle unsharp-mask detail preservation (eyes, lips, hair)
    const rawLumBuf = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      rawLumBuf[i] = (0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]) / 255;
    }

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

        if (vignette <= 0.01) {
          continue;
        }

        let r = pixels[pIdx];
        let g = pixels[pIdx + 1];
        let b = pixels[pIdx + 2];

        // 4-neighbor local contrast boost keeps eyes, glasses, and smile crisp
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
        const sharpenedL = clamp(centerL + (centerL - neighborAvg) * 0.75, 0, 1);

        // Preserve midtone separation without washing out skin tones
        const finalLum = clamp((sharpenedL - 0.03) / 0.97, 0, 1) * vignette;

        // Boost RGB glow on black without washing out the character-density map
        const avg = (r + g + b) / 3;
        const satBoost = 1.22;
        const brightBoost = 1.26;
        r = clamp((avg + (r - avg) * satBoost) * brightBoost * vignette, 0, 255);
        g = clamp((avg + (g - avg) * satBoost) * brightBoost * vignette, 0, 255);
        b = clamp((avg + (b - avg) * satBoost) * brightBoost * vignette, 0, 255);

        rArr[idx] = r;
        gArr[idx] = g;
        bArr[idx] = b;
        lumArr[idx] = finalLum;
      }
    }

    return { r: rArr, g: gArr, b: bArr, lum: lumArr };
  }

  function ensureSlideBuffer(slide) {
    if (!slide) return null;
    if (!slide.gridBuffer && slide.loaded) {
      slide.gridBuffer = sampleImageToGrid(slide.img);
    }
    return slide.gridBuffer;
  }

  function getStyledRgb(r, g, b, lum, paletteId) {
    if (paletteId === 'color') {
      return [r | 0, g | 0, b | 0];
    }
    if (paletteId === 'rose') {
      const rr = clamp(45 + lum * 225, 0, 255) | 0;
      const gg = clamp(lum * lum * 175 + lum * 30, 0, 255) | 0;
      const bb = clamp(25 + lum * 190, 0, 255) | 0;
      return [rr, gg, bb];
    }
    if (paletteId === 'gold') {
      const rr = clamp(35 + lum * 235, 0, 255) | 0;
      const gg = clamp(15 + lum * 195, 0, 255) | 0;
      const bb = clamp(lum * lum * 145, 0, 255) | 0;
      return [rr, gg, bb];
    }
    if (paletteId === 'cyan') {
      const rr = clamp(lum * lum * 145, 0, 255) | 0;
      const gg = clamp(30 + lum * 225, 0, 255) | 0;
      const bb = clamp(55 + lum * 220, 0, 255) | 0;
      return [rr, gg, bb];
    }
    // matrix
    const rr = clamp(lum * lum * 110, 0, 255) | 0;
    const gg = clamp(35 + lum * 230, 0, 255) | 0;
    const bb = clamp(lum * lum * 120, 0, 255) | 0;
    return [rr, gg, bb];
  }

  function showTaintedWarning() {
    if (state.taintedErrorShown) return;
    state.taintedErrorShown = true;
    noticeTitle.textContent = 'Local Browser Security Notice';
    noticeBody.innerHTML =
      'Browsers restrict reading image pixels when opened directly via <code>file://</code>. ' +
      'Choose your photos below for an instant preview, or run <code>./start.sh</code> to load the <code>images/</code> folder locally.';
    noticeModal.classList.remove('hidden');
  }

  function updateHudForSlide() {
    const total = state.slides.length;
    const curr = state.currentIndex + 1;
    counterCurrentEl.textContent = pad2(total ? curr : 0);
    counterTotalEl.textContent = pad2(total);

    const slide = state.slides[state.currentIndex];
    if (slide && slide.caption) {
      captionTextEl.textContent = slide.caption;
      captionBarEl.classList.remove('hidden');
    } else {
      captionBarEl.classList.add('hidden');
    }

    const dotButtons = dotsContainerEl.querySelectorAll('.dot-btn');
    dotButtons.forEach((btn, idx) => {
      const active = idx === state.currentIndex;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    });
  }

  function rebuildDots() {
    dotsContainerEl.innerHTML = '';
    state.slides.forEach((_, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dot-btn' + (idx === state.currentIndex ? ' active' : '');
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-label', `Photo ${idx + 1}`);
      btn.addEventListener('click', () => {
        goToSlide(idx);
        resetIdleTimer();
      });
      dotsContainerEl.appendChild(btn);
    });
    updateHudForSlide();
  }

  function goToSlide(targetIndex) {
    if (state.slides.length <= 1) return;
    const nextIdx = (targetIndex + state.slides.length) % state.slides.length;
    if (nextIdx === state.currentIndex) return;

    state.previousIndex = state.currentIndex;
    state.currentIndex = nextIdx;
    state.isTransitioning = true;
    state.transitionElapsedMs = 0;
    state.slideElapsedMs = 0;

    updateHudForSlide();
  }

  function nextSlide() {
    goToSlide(state.currentIndex + 1);
  }

  function prevSlide() {
    goToSlide(state.currentIndex - 1);
  }

  function togglePlay() {
    state.isPlaying = !state.isPlaying;
    iconPause.classList.toggle('hidden', !state.isPlaying);
    iconPlay.classList.toggle('hidden', state.isPlaying);
    btnPlay.setAttribute('aria-label', state.isPlaying ? 'Pause slideshow' : 'Play slideshow');
    resetIdleTimer();
  }

  function cyclePalette() {
    state.paletteIndex = (state.paletteIndex + 1) % PALETTES.length;
    const p = PALETTES[state.paletteIndex];
    paletteLabelEl.textContent = p.label;
    paletteDotEl.style.background = p.dot;
    resetIdleTimer();
  }

  function cycleTransition() {
    state.transitionIndex = (state.transitionIndex + 1) % TRANSITIONS.length;
    transitionLabelEl.textContent = TRANSITIONS[state.transitionIndex].label;
    resetIdleTimer();
  }

  function spawnPulse(x, y) {
    state.pulses.push({
      x,
      y,
      startTime: performance.now(),
      maxRadius: Math.max(state.vw, state.vh) * 0.42,
    });
    if (state.pulses.length > 5) {
      state.pulses.shift();
    }
  }

  function renderFrame(now) {
    requestAnimationFrame(renderFrame);

    const rawDt = Math.max(0, now - state.lastFrameTime);
    const dt = Math.min(64, rawDt);
    const timerDt = Math.min(200, rawDt);
    state.lastFrameTime = now;

    // Advance slideshow timer
    if (state.slides.length > 1) {
      if (state.isTransitioning) {
        state.transitionElapsedMs += timerDt;
        if (state.transitionElapsedMs >= state.transitionDurationMs) {
          state.isTransitioning = false;
          state.transitionElapsedMs = 0;
        }
      }

      if (state.isPlaying) {
        state.slideElapsedMs += timerDt;
        if (state.slideElapsedMs >= state.intervalMs) {
          nextSlide();
        }
      }

      const pct = clamp((state.slideElapsedMs / state.intervalMs) * 100, 0, 100);
      progressFillEl.style.width = `${pct}%`;
    } else {
      progressFillEl.style.width = '100%';
    }

    // Decay pointer energy smoothly
    if (state.pointerActive) {
      state.pointerEnergy = Math.min(1, state.pointerEnergy + dt * 0.008);
    } else {
      state.pointerEnergy = Math.max(0, state.pointerEnergy - dt * 0.003);
    }

    // Clean expired click pulses
    state.pulses = state.pulses.filter((p) => now - p.startTime < 1400);

    // Clear frame
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#020204';
    ctx.fillRect(0, 0, state.vw, state.vh);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = state.fontSpec;

    const tSec = now * 0.001;

    // Draw ambient stardust particles in outer margin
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
        : `rgba(235, 225, 255, ${a})`;
      ctx.fillText(pt.char, pt.x, pt.y);
    }

    if (state.slides.length === 0) {
      return;
    }

    const currSlide = state.slides[state.currentIndex];
    const currBuf = ensureSlideBuffer(currSlide);
    if (!currBuf) return;

    const prevSlideObj = state.isTransitioning ? state.slides[state.previousIndex] : null;
    const prevBuf = prevSlideObj ? ensureSlideBuffer(prevSlideObj) : null;

    const { cols, rows, cellW, cellH, originX, originY } = state;
    const paletteId = PALETTES[state.paletteIndex].id;
    const transitionId = TRANSITIONS[state.transitionIndex].id;
    const transT = state.isTransitioning
      ? clamp(state.transitionElapsedMs / state.transitionDurationMs, 0, 1)
      : 1;

    const rampLen = ASCII_RAMP.length;
    const scrambleLen = SCRAMBLE_CHARS.length;
    const pointerRadius = state.vw < 560 ? 78 : 115;
    const pointerRadiusSq = pointerRadius * pointerRadius;

    for (let row = 0; row < rows; row++) {
      const baseY = originY + (row + 0.5) * cellH;
      const normRow = row / rows;

      for (let col = 0; col < cols; col++) {
        const idx = row * cols + col;
        const baseX = originX + (col + 0.5) * cellW;

        let lum = currBuf.lum[idx];
        let r = currBuf.r[idx];
        let g = currBuf.g[idx];
        let b = currBuf.b[idx];
        let scrambleBoost = 0;

        if (state.isTransitioning && prevBuf) {
          let localP = transT;

          if (transitionId === 'wave') {
            const wavePos = (col / cols) * 0.55 + normRow * 0.45;
            localP = smoothstep(wavePos * 0.52, wavePos * 0.52 + 0.48, transT);
          } else if (transitionId === 'cascade') {
            const colDelay = state.colSeeds[col] * 0.28;
            const span = colDelay + normRow * 0.34;
            localP = smoothstep(span, span + 0.38, transT);
          } else {
            localP = smoothstep(0, 1, transT);
          }

          const invP = 1 - localP;
          lum = prevBuf.lum[idx] * invP + lum * localP;
          r = prevBuf.r[idx] * invP + r * localP;
          g = prevBuf.g[idx] * invP + g * localP;
          b = prevBuf.b[idx] * invP + b * localP;

          // Mid-transition ASCII scramble ripple
          if (localP > 0.08 && localP < 0.92) {
            scrambleBoost = Math.sin(localP * Math.PI);
          }
        }

        if (lum < 0.032 && scrambleBoost < 0.15) {
          continue;
        }

        // Gentle breathing wave across the portrait
        const shimmer = Math.sin(col * 0.11 + row * 0.07 - tSec * 1.8) * 0.045;
        let displayLum = clamp(lum + shimmer + scrambleBoost * 0.14, 0, 1);

        let offsetX = 0;
        let offsetY = 0;
        let forceHeart = false;

        // Pointer hover / touch ripple
        if (state.pointerEnergy > 0.02) {
          const dx = baseX - state.pointerX;
          const dy = baseY - state.pointerY;
          const distSq = dx * dx + dy * dy;
          if (distSq < pointerRadiusSq && distSq > 1) {
            const dist = Math.sqrt(distSq);
            const falloff = (1 - dist / pointerRadius) * state.pointerEnergy;
            displayLum = clamp(displayLum + falloff * 0.25, 0, 1);
            const push = falloff * 2.4;
            offsetX += (dx / dist) * push;
            offsetY += (dy / dist) * push;
            if (falloff > 0.45 && ((col + row) % 7 === 0)) {
              forceHeart = true;
            }
          }
        }

        // Click / Tap expanding pulse waves
        for (let p = 0; p < state.pulses.length; p++) {
          const pulse = state.pulses[p];
          const age = (now - pulse.startTime) / 1400;
          const ringR = age * pulse.maxRadius;
          const ringWidth = 34;
          const dx = baseX - pulse.x;
          const dy = baseY - pulse.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const diff = Math.abs(dist - ringR);
          if (diff < ringWidth) {
            const waveForce = (1 - diff / ringWidth) * (1 - age);
            displayLum = clamp(displayLum + waveForce * 0.45, 0, 1);
            r = Math.min(255, r + waveForce * 110);
            g = Math.min(255, g + waveForce * 40);
            b = Math.min(255, b + waveForce * 75);
            if (waveForce > 0.35 && ((col + row) % 5 === 0)) {
              forceHeart = true;
            }
          }
        }

        let char;
        if (forceHeart) {
          char = '♡';
        } else if (scrambleBoost > 0.28) {
          const sIdx =
            Math.floor(Math.abs(Math.sin(col * 19.3 + row * 7.1 + tSec * 18)) * scrambleLen) %
            scrambleLen;
          char = SCRAMBLE_CHARS[sIdx];
        } else {
          const charIdx = Math.min(rampLen - 1, Math.floor(displayLum * (rampLen - 1)));
          char = ASCII_RAMP[charIdx];
        }

        if (char === ' ') continue;

        const [sr, sg, sb] = getStyledRgb(r, g, b, displayLum, paletteId);
        // Subtle boost along shimmer crest
        const boost = scrambleBoost > 0.2 ? 1 + scrambleBoost * 0.22 : 1;
        const fr = Math.min(255, (sr * boost) | 0);
        const fg = Math.min(255, (sg * boost) | 0);
        const fb = Math.min(255, (sb * boost) | 0);

        ctx.fillStyle = `rgb(${fr},${fg},${fb})`;
        ctx.fillText(char, baseX + offsetX, baseY + offsetY);
      }
    }
  }

  function loadImageEntry(entry, order = 0) {
    return new Promise((resolve) => {
      const src = typeof entry === 'string' ? entry : entry.src;
      const caption = typeof entry === 'object' && entry.caption ? entry.caption : '';
      const resolvedSrc = src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('http')
        ? src
        : `images/${src}`;

      const img = new Image();
      img.onload = () => {
        resolve({
          order,
          src: resolvedSrc,
          caption,
          img,
          loaded: true,
          gridBuffer: null,
        });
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
    rebuildDots();

    if (entries.length === 0) return 0;

    // Load the first image immediately so Photo 1 always opens at index 0
    const firstSlide = await loadImageEntry(entries[0], 0);
    if (firstSlide) {
      state.slides.push(firstSlide);
      rebuildDots();
    }

    // Stream all remaining images in parallel without blocking initial render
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

        rebuildDots();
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
        // Fallback to window.ASCII_PORTRAIT_MANIFEST if fetch fails
      }
    }

    if (!manifest) {
      manifest = { images: ['dp.jpg'] };
    }

    if (manifest.title) {
      siteTitleEl.textContent = manifest.title;
      document.title = manifest.title;
    }
    if (manifest.subtitle) {
      siteSubtitleEl.textContent = manifest.subtitle;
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

    // Revoke previous blob URLs to prevent memory leaks
    for (const s of state.slides) {
      if (s.src && s.src.startsWith('blob:')) {
        URL.revokeObjectURL(s.src);
      }
    }

    const entries = imageFiles.map((file) => ({
      src: URL.createObjectURL(file),
      caption: '',
    }));

    noticeModal.classList.add('hidden');
    state.isPlaying = true;
    iconPause.classList.remove('hidden');
    iconPlay.classList.add('hidden');
    await loadSlidesProgressively(entries);
  }

  function bindEvents() {
    window.addEventListener('resize', () => {
      computeGrid();
    });

    btnPrev.addEventListener('click', () => {
      prevSlide();
      resetIdleTimer();
    });
    btnNext.addEventListener('click', () => {
      nextSlide();
      resetIdleTimer();
    });
    btnPlay.addEventListener('click', togglePlay);
    btnPalette.addEventListener('click', cyclePalette);
    btnTransition.addEventListener('click', cycleTransition);

    btnUpload.addEventListener('click', () => fileInput.click());
    btnNoticePick.addEventListener('click', () => fileInput.click());
    btnNoticeClose.addEventListener('click', () => noticeModal.classList.add('hidden'));

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        loadLocalFiles(e.target.files);
        e.target.value = '';
      }
    });

    // Pointer & Touch interaction on Canvas
    let touchStartX = null;
    let touchStartY = null;

    canvas.addEventListener('pointermove', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerActive = true;
      resetIdleTimer();
    });

    canvas.addEventListener('pointerleave', () => {
      state.pointerActive = false;
    });

    canvas.addEventListener('pointerdown', (e) => {
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
      state.pointerActive = true;
      spawnPulse(e.clientX, e.clientY);
      resetIdleTimer();
    });

    canvas.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1) {
          touchStartX = e.touches[0].clientX;
          touchStartY = e.touches[0].clientY;
          state.pointerX = touchStartX;
          state.pointerY = touchStartY;
          state.pointerActive = true;
        }
      },
      { passive: true }
    );

    canvas.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 1) {
          state.pointerX = e.touches[0].clientX;
          state.pointerY = e.touches[0].clientY;
          state.pointerActive = true;
        }
      },
      { passive: true }
    );

    canvas.addEventListener(
      'touchend',
      (e) => {
        state.pointerActive = false;
        if (touchStartX !== null && e.changedTouches.length === 1) {
          const dx = e.changedTouches[0].clientX - touchStartX;
          const dy = e.changedTouches[0].clientY - touchStartY;
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx < 0) nextSlide();
            else prevSlide();
          }
        }
        touchStartX = null;
        touchStartY = null;
      },
      { passive: true }
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        nextSlide();
        resetIdleTimer();
      } else if (e.key === 'ArrowLeft') {
        prevSlide();
        resetIdleTimer();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      }
    });

    // Drag & Drop support anywhere on window
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      state.dragCounter++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      state.dragCounter = Math.max(0, state.dragCounter - 1);
      if (state.dragCounter === 0) {
        dropOverlay.classList.add('hidden');
      }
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
    resetIdleTimer();
    await loadFromManifest();
    requestAnimationFrame(renderFrame);
  }

  init();
})();
