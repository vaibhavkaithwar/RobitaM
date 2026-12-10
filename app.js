(() => {
  "use strict";

  const WORD = "SORRY";
  const LETTERS = ["S", "O", "R", "R", "Y"];
  const FONT_FAMILY = "'Cascadia Mono', 'Consolas', 'Courier New', ui-monospace, monospace";
  const WORD_ADVANCE_CHARS = 5.3;
  const LINE_RATIO = 0.92;
  const ASSEMBLY_BASE_DURATION = 2.8;

  const portraitCanvas = document.getElementById("portraitCanvas");
  const glowCanvas = document.getElementById("glowCanvas");
  const pCtx = portraitCanvas.getContext("2d", { alpha: false });
  const gCtx = glowCanvas.getContext("2d", { alpha: true });

  const data = window.PORTRAIT_DATA;
  const lumMap = decodeBase64(data.lumB64);
  const metaMap = decodeBase64(data.metaB64);

  let vw = 0;
  let vh = 0;
  let dpr = 1;
  let glowScale = 0.5;
  let fontSize = 8;
  let charW = 4.6;
  let lineH = 7.4;
  let particles = [];
  let startTime = performance.now();
  let pointer = { x: -9999, y: -9999, active: false };
  let resizeTimer = null;

  function decodeBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function samplePortrait(nx, ny) {
    const fx = Math.max(0, Math.min(data.w - 1.001, nx * (data.w - 1)));
    const fy = Math.max(0, Math.min(data.h - 1.001, ny * (data.h - 1)));
    const x0 = fx | 0;
    const y0 = fy | 0;
    const x1 = x0 + 1;
    const y1 = y0 + 1;
    const tx = fx - x0;
    const ty = fy - y0;

    const i00 = y0 * data.w + x0;
    const i10 = y0 * data.w + x1;
    const i01 = y1 * data.w + x0;
    const i11 = y1 * data.w + x1;

    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;

    const lum =
      (lumMap[i00] * w00 + lumMap[i10] * w10 + lumMap[i01] * w01 + lumMap[i11] * w11) / 255;

    const edge =
      ((metaMap[i00] >> 4) * w00 +
        (metaMap[i10] >> 4) * w10 +
        (metaMap[i01] >> 4) * w01 +
        (metaMap[i11] >> 4) * w11) /
      15;

    const pink =
      ((metaMap[i00] & 15) * w00 +
        (metaMap[i10] & 15) * w10 +
        (metaMap[i01] & 15) * w01 +
        (metaMap[i11] & 15) * w11) /
      15;

    return { lum, edge, pink };
  }

  // Chiaroscuro S-curve: preserves dark eyes/hair shadows while letting skin & highlights shine crisp white
  function chiaroscuro(raw) {
    if (raw <= 0.02) return 0.08;
    const t = Math.max(0, Math.min(1, (raw - 0.08) / 0.82));
    const s = t * t * (3 - 2 * t);
    return 0.09 + 0.91 * s;
  }

  function hash2(a, b) {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function easeOutQuint(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv * inv * inv;
  }

  function setupScene(preserveElapsed) {
    const prevElapsed = preserveElapsed ? (performance.now() - startTime) * 0.001 : 0;

    vw = window.innerWidth;
    vh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    portraitCanvas.width = Math.max(1, Math.floor(vw * dpr));
    portraitCanvas.height = Math.max(1, Math.floor(vh * dpr));
    pCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    glowScale = vw < 640 ? 0.65 : 0.5;
    glowCanvas.width = Math.max(1, Math.floor(vw * glowScale));
    glowCanvas.height = Math.max(1, Math.floor(vh * glowScale));
    gCtx.setTransform(glowScale, 0, 0, glowScale, 0, 0);

    const targetBoxW = Math.min(vw * 0.95, vh * 0.95 * data.aspect);
    let cols = 46;
    if (targetBoxW < 420) {
      cols = 30;
    } else if (targetBoxW < 720) {
      cols = 38;
    }

    const probeSize = 20;
    pCtx.font = `700 ${probeSize}px ${FONT_FAMILY}`;
    const charRatio = pCtx.measureText(WORD).width / (5 * probeSize);

    const rows = Math.round((cols * WORD_ADVANCE_CHARS * charRatio) / (data.aspect * LINE_RATIO));
    fontSize = Math.min(
      (vw * 0.95) / (cols * WORD_ADVANCE_CHARS * charRatio),
      (vh * 0.95) / (rows * LINE_RATIO)
    );
    charW = fontSize * charRatio;
    lineH = fontSize * LINE_RATIO;

    const totalW = cols * WORD_ADVANCE_CHARS * charW;
    const totalH = rows * lineH;
    const originX = (vw - totalW) * 0.5;
    const originY = (vh - totalH) * 0.5;

    glowCanvas.style.filter = `blur(${Math.max(5, Math.min(12, fontSize * 1.2)).toFixed(1)}px)`;

    particles = [];
    const faceCx = originX + data.faceCenter.x * totalW;
    const faceCy = originY + data.faceCenter.y * totalH;
    const maxRadius = Math.hypot(vw, vh) * 0.72;

    for (let r = 0; r < rows; r++) {
      const ny = (r + 0.5) / rows;
      const homeY = originY + r * lineH;

      for (let c = 0; c < cols; c++) {
        const homeX = originX + c * WORD_ADVANCE_CHARS * charW;
        const lums = new Float32Array(5);
        let sumRaw = 0;
        let sumEdge = 0;
        let sumPink = 0;
        let maxL = 0;
        let minL = 1;

        for (let k = 0; k < 5; k++) {
          const nx = (c * WORD_ADVANCE_CHARS + k + 0.5) / (cols * WORD_ADVANCE_CHARS);
          const s = samplePortrait(nx, ny);
          const cl = chiaroscuro(s.lum);
          lums[k] = cl;
          if (cl > maxL) maxL = cl;
          if (cl < minL) minL = cl;
          sumRaw += s.lum;
          sumEdge += s.edge;
          sumPink += s.pink;
        }

        const avgRaw = sumRaw * 0.2;
        // Skip empty black background so every visible token is a complete SORRY
        if (avgRaw < 0.065) continue;

        const avgLum = chiaroscuro(avgRaw);
        const avgEdge = sumEdge * 0.2;
        const avgPink = sumPink * 0.2;
        const uniform = maxL - minL < 0.08;

        const distFace = Math.hypot(
          (homeX + 2.5 * charW - faceCx) / totalW,
          (homeY - faceCy) / totalH
        );
        const r1 = hash2(c, r);
        const r2 = hash2(r + 19, c + 7);
        const r3 = hash2(c * 3, r * 5);

        const delay = Math.min(1.0, distFace * 1.18) * 2.55 + r1 * 0.75;
        const duration = ASSEMBLY_BASE_DURATION + r2 * 0.95;

        const angle = distFace * 7.5 + r1 * Math.PI * 2;
        const spawnR = maxRadius * (0.38 + r3 * 0.88);
        const startX = faceCx + Math.cos(angle) * spawnR;
        const startY = faceCy + Math.sin(angle) * spawnR * 0.85;
        const swirl = (r2 - 0.5) * 2.4 + (r1 > 0.5 ? 0.8 : -0.8);

        particles.push({
          homeX,
          homeY,
          nx: (c * WORD_ADVANCE_CHARS + 2.5) / (cols * WORD_ADVANCE_CHARS),
          ny,
          startX,
          startY,
          swirl,
          delay,
          duration,
          lums,
          avgLum,
          avgEdge,
          avgPink,
          uniform,
          phase: r3 * Math.PI * 2
        });
      }
    }

    if (preserveElapsed) {
      startTime = performance.now() - prevElapsed * 1000;
    } else {
      startTime = performance.now();
    }
  }

  function drawFrame() {
    const elapsed = Math.max(0, (performance.now() - startTime) * 0.001);

    pCtx.fillStyle = "#000000";
    pCtx.fillRect(0, 0, vw, vh);
    gCtx.clearRect(0, 0, vw, vh);

    const fontRegular = `700 ${fontSize.toFixed(2)}px ${FONT_FAMILY}`;
    const fontHeavy = `900 ${(fontSize * 1.06).toFixed(2)}px ${FONT_FAMILY}`;
    pCtx.textBaseline = "top";
    pCtx.textAlign = "left";

    gCtx.font = fontHeavy;
    gCtx.textBaseline = "top";
    gCtx.textAlign = "left";

    const pointerRadius = Math.max(70, Math.min(vw, vh) * 0.14);

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const localT = elapsed - p.delay;
      if (localT <= 0) continue;

      const rawProgress = Math.min(1, localT / p.duration);
      const isAssembled = rawProgress >= 1;

      let x = p.homeX;
      let y = p.homeY;
      let snapPulse = 0;

      if (!isAssembled) {
        const ease = easeOutQuint(rawProgress);
        const inv = 1 - ease;

        const dx = p.startX - p.homeX;
        const dy = p.startY - p.homeY;
        const theta = p.swirl * inv * inv;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        x = p.homeX + (dx * cosT - dy * sinT) * inv;
        y = p.homeY + (dx * sinT + dy * cosT) * inv;

        const fadeIn = Math.min(1, rawProgress * 3.2);
        const flyAlpha = fadeIn * (0.35 + 0.65 * Math.pow(ease, 1.2)) * Math.max(0.32, p.avgLum);
        const scale = 1 + 0.42 * inv * inv;

        pCtx.font = fontRegular;
        if (scale > 1.03) {
          pCtx.save();
          pCtx.translate(x, y);
          pCtx.scale(scale, scale);
          pCtx.fillStyle = `rgba(255, 245, 251, ${flyAlpha.toFixed(3)})`;
          pCtx.fillText(WORD, 0, 0);
          pCtx.restore();
        } else {
          pCtx.fillStyle = `rgba(255, 245, 251, ${flyAlpha.toFixed(3)})`;
          pCtx.fillText(WORD, x, y);
        }

        const glowAlpha = fadeIn * (0.28 + 0.52 * (1 - inv)) * Math.max(0.3, p.avgLum);
        gCtx.fillStyle = `rgba(255, 76, 165, ${glowAlpha.toFixed(3)})`;
        gCtx.fillText(WORD, x, y);
        continue;
      }

      const postSettle = localT - p.duration;
      if (postSettle < 0.85) {
        snapPulse = Math.sin((postSettle / 0.85) * Math.PI) * 0.55;
      }

      const wave =
        0.045 * Math.sin(elapsed * 1.35 - p.nx * 4.2 - p.ny * 3.1 + p.phase * 0.15);

      let hoverBoost = 0;
      if (pointer.active) {
        const pdx = x + 2.5 * charW - pointer.x;
        const pdy = y - pointer.y;
        const distSq = pdx * pdx + pdy * pdy;
        if (distSq < pointerRadius * pointerRadius) {
          const d = Math.sqrt(distSq) / pointerRadius;
          hoverBoost = (1 - d) * (1 - d) * 0.35;
          x += (pdx / (Math.sqrt(distSq) + 1)) * hoverBoost * 4.5;
          y += (pdy / (Math.sqrt(distSq) + 1)) * hoverBoost * 4.5;
        }
      }

      const boost = 1 + wave + snapPulse * 0.35 + hoverBoost;
      const gCh = Math.round(255 - p.avgPink * 16 - hoverBoost * 24);
      const bCh = Math.round(255 - p.avgPink * 5);

      if (p.uniform) {
        const lum = Math.min(1, p.avgLum * boost);
        pCtx.font = lum > 0.55 ? fontHeavy : fontRegular;
        pCtx.fillStyle = `rgba(255, ${gCh}, ${bCh}, ${lum.toFixed(3)})`;
        pCtx.fillText(WORD, x, y);
        if (lum > 0.66) {
          pCtx.fillStyle = `rgba(255, 255, 255, ${((lum - 0.5) * 0.95).toFixed(3)})`;
          pCtx.fillText(WORD, x + 0.42, y);
        }
      } else {
        for (let k = 0; k < 5; k++) {
          const l = Math.min(1, p.lums[k] * boost);
          const px = x + k * charW;
          pCtx.font = l > 0.55 ? fontHeavy : fontRegular;
          pCtx.fillStyle = `rgba(255, ${gCh}, ${bCh}, ${l.toFixed(3)})`;
          pCtx.fillText(LETTERS[k], px, y);
          if (l > 0.66) {
            pCtx.fillStyle = `rgba(255, 255, 255, ${((l - 0.5) * 0.95).toFixed(3)})`;
            pCtx.fillText(LETTERS[k], px + 0.42, y);
          }
        }
      }

      const pinkEnergy =
        p.avgLum * 0.46 +
        p.avgEdge * 0.44 +
        p.avgPink * 0.68 +
        snapPulse * 0.8 +
        hoverBoost * 0.95;

      if (pinkEnergy > 0.24) {
        const glowAlpha = Math.min(0.86, (pinkEnergy - 0.22) * 0.74 + wave * 0.25);
        if (glowAlpha > 0.02) {
          gCtx.fillStyle = `rgba(255, 76, 165, ${glowAlpha.toFixed(3)})`;
          gCtx.fillText(WORD, x, y);
        }
      }
    }

    requestAnimationFrame(drawFrame);
  }

  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => setupScene(true), 120);
  });

  window.addEventListener("pointermove", (e) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
  });

  window.addEventListener("pointerleave", () => {
    pointer.active = false;
  });

  window.addEventListener("dblclick", () => {
    setupScene(false);
  });

  setupScene(false);
  requestAnimationFrame(drawFrame);
})();
