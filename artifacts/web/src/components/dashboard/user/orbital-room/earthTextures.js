import {
  Texture,
  EnvLighting,
  ADDRESS_CLAMP_TO_EDGE,
  ADDRESS_REPEAT,
  FILTER_LINEAR,
  FILTER_LINEAR_MIPMAP_LINEAR,
  PIXELFORMAT_R8_G8_B8_A8,
} from 'playcanvas';

/**
 * Procedural support textures for the Project Genesis Orbital Room. Runtime Earth,
 * cloud, and medallion maps are loaded from documented local assets in earthAssets.js.
 * The procedural Earth/medallion generators below are retained as unused legacy
 * references; the scene does not call them.
 */

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x, y, octaves = 5) {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * noise2(x * freq, y * freq);
    freq *= 2.02;
    amp *= 0.5;
  }
  return value;
}

function makeTexture(device, name, canvas, { repeatU = false, repeatV = false, mipmaps = true } = {}) {
  const tex = new Texture(device, {
    name,
    width: canvas.width,
    height: canvas.height,
    format: PIXELFORMAT_R8_G8_B8_A8,
    addressU: repeatU ? ADDRESS_REPEAT : ADDRESS_CLAMP_TO_EDGE,
    addressV: repeatV ? ADDRESS_REPEAT : ADDRESS_CLAMP_TO_EDGE,
    minFilter: mipmaps ? FILTER_LINEAR_MIPMAP_LINEAR : FILTER_LINEAR,
    magFilter: FILTER_LINEAR,
    mipmaps,
  });
  tex.setSource(canvas);
  return tex;
}

/**
 * Generates an orbital environment atlas for realistic PBR reflections on dark
 * brushed metal, black chrome podium, and warm bronze reliefs.
 */
export function createOrbitalEnvironmentAtlas(device) {
  const w = 512;
  const h = 256;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');

  const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
  baseGrad.addColorStop(0.0, '#03060c');
  baseGrad.addColorStop(0.35, '#091320');
  baseGrad.addColorStop(0.52, '#183652');
  baseGrad.addColorStop(0.72, '#0e2235');
  baseGrad.addColorStop(1.0, '#070e16');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  // Warm solar reflection highlight on the right horizon
  const sunGrad = ctx.createRadialGradient(w * 0.78, h * 0.44, 4, w * 0.78, h * 0.44, 115);
  sunGrad.addColorStop(0, 'rgba(255, 244, 220, 0.98)');
  sunGrad.addColorStop(0.24, 'rgba(248, 198, 134, 0.68)');
  sunGrad.addColorStop(0.55, 'rgba(130, 185, 225, 0.22)');
  sunGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 0, w, h);

  // Cool Earthshine reflection band
  const earthGrad = ctx.createRadialGradient(w * 0.5, h * 0.54, 12, w * 0.5, h * 0.54, 145);
  earthGrad.addColorStop(0, 'rgba(86, 186, 236, 0.54)');
  earthGrad.addColorStop(0.55, 'rgba(34, 104, 150, 0.24)');
  earthGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = earthGrad;
  ctx.fillRect(0, 0, w, h);

  // Overhead warm-bronze and cool-steel architectural strip reflections
  ctx.fillStyle = 'rgba(222, 174, 114, 0.34)';
  ctx.fillRect(0, h * 0.24, w, 7);
  ctx.fillStyle = 'rgba(86, 212, 238, 0.24)';
  ctx.fillRect(w * 0.25, h * 0.16, w * 0.5, 4);

  const source = makeTexture(device, 'genesis-env-source', canvas, {
    repeatU: true,
    repeatV: false,
    mipmaps: false,
  });
  const lightingSource = EnvLighting.generateLightingSource(source);
  const envAtlas = EnvLighting.generateAtlas(lightingSource);
  source.destroy();
  lightingSource.destroy();
  return envAtlas;
}

/**
 * Generates a crisp deep-space starfield equirectangular texture for the sky dome.
 */
export function createStarfieldTexture(device, isMobile = false) {
  const w = isMobile ? 1024 : 1536;
  const h = isMobile ? 512 : 768;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#010308';
  ctx.fillRect(0, 0, w, h);

  // Subtle deep-space galactic dust band
  ctx.save();
  ctx.translate(w * 0.5, h * 0.44);
  ctx.rotate(-0.22);
  const bandGrad = ctx.createLinearGradient(0, -h * 0.16, 0, h * 0.16);
  bandGrad.addColorStop(0, 'rgba(10, 22, 40, 0)');
  bandGrad.addColorStop(0.5, 'rgba(28, 52, 84, 0.24)');
  bandGrad.addColorStop(1, 'rgba(10, 22, 40, 0)');
  ctx.fillStyle = bandGrad;
  ctx.fillRect(-w * 0.6, -h * 0.16, w * 1.2, h * 0.32);
  ctx.restore();

  const starCount = isMobile ? 1600 : 2800;
  for (let i = 0; i < starCount; i++) {
    const x = hash2(i, 1.3) * w;
    const y = hash2(i, 7.9) * h;
    const mag = hash2(i, 19.7);
    const radius = mag > 0.985 ? 1.35 : mag > 0.92 ? 0.9 : 0.5;
    const alpha = 0.42 + mag * 0.58;
    const tint = hash2(i, 31.1);
    const color =
      tint > 0.76
        ? `rgba(196, 224, 255, ${alpha})`
        : tint > 0.45
          ? `rgba(255, 252, 246, ${alpha})`
          : `rgba(255, 226, 188, ${alpha})`;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Crisp faint halo only on brightest pinpoint stars
    if (mag > 0.982) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, radius * 2.6);
      g.addColorStop(0, `rgba(218, 236, 255, ${alpha * 0.45})`);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius * 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return makeTexture(device, 'genesis-starfield', canvas, { repeatU: true, repeatV: false, mipmaps: false });
}

/**
 * Generates high-contrast simulated Earth textures:
 * - Day albedo: deep sapphire oceans, turquoise coastal shelves, sculpted emerald/ochre/alpine continents, polar ice
 * - Night lights: dense warm amber-gold city clusters and coastal corridors strictly on landmasses
 * - Cloud deck: sweeping atmospheric cloud bands and prominent swirling hurricane formations
 */
export function createEarthTextures(device, isMobile = false) {
  // Generate at the scale the room actually displays. This keeps the two
  // procedural per-pixel passes responsive on first entry while retaining
  // enough detail for a ~450 px desktop Earth and a smaller mobile horizon.
  const w = isMobile ? 512 : 1024;
  const h = isMobile ? 256 : 512;

  const dayCanvas = makeCanvas(w, h);
  const dayCtx = dayCanvas.getContext('2d');
  const dayImg = dayCtx.createImageData(w, h);
  const dayData = dayImg.data;

  const nightCanvas = makeCanvas(w, h);
  const nightCtx = nightCanvas.getContext('2d');
  nightCtx.fillStyle = '#000000';
  nightCtx.fillRect(0, 0, w, h);

  // Landmass mask for realistic coastal city placement
  const landMask = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const v = y / h;
    const lat = (v - 0.5) * Math.PI; // -pi/2 .. +pi/2
    const absLat = Math.abs(lat) / (Math.PI * 0.5); // 0 equator .. 1 pole

    for (let x = 0; x < w; x++) {
      const u = x / w;
      const lon = u * Math.PI * 2;

      // Seamless spherical 3D-like coordinates projected into fbm
      const sx = Math.cos(lat) * Math.cos(lon);
      const sy = Math.sin(lat);
      const sz = Math.cos(lat) * Math.sin(lon);

      const cont = fbm(sx * 2.1 + 3.4, sy * 2.1 + sz * 1.6 + 1.9, 5);
      const detail = fbm(sx * 6.5 + 8.1, sy * 6.5 - sz * 5.2 + 4.3, 4);
      const ridge = Math.abs(fbm(sx * 9.0 + 1.2, sz * 9.0 + sy * 4.0, 3) - 0.5) * 2.0;

      const elevation = cont * 0.74 + detail * 0.26 - absLat * 0.08;
      const seaLevel = 0.515;
      const idx = (y * w + x) * 4;

      if (absLat > 0.84 + detail * 0.08) {
        // Polar ice cap
        dayData[idx] = 228;
        dayData[idx + 1] = 236;
        dayData[idx + 2] = 244;
        dayData[idx + 3] = 255;
      } else if (elevation < seaLevel) {
        // Ocean: deep sapphire with bright turquoise coastal shelves
        const depth = Math.min(1, (seaLevel - elevation) / 0.22);
        const shelf = Math.pow(1 - depth, 3.2);
        dayData[idx] = Math.floor(8 + shelf * 28);
        dayData[idx + 1] = Math.floor(38 + (1 - depth) * 58 + shelf * 68);
        dayData[idx + 2] = Math.floor(86 + (1 - depth) * 86 + shelf * 44);
        dayData[idx + 3] = 255;
      } else {
        landMask[y * w + x] = 1;
        const hNorm = Math.min(1, (elevation - seaLevel) / 0.30);
        const aridity = fbm(sx * 3.8 + 11.2, sz * 3.8 + 2.7, 4) * (1 - absLat * 0.85);

        let r;
        let g;
        let b;
        if (hNorm > 0.68 || ridge > 0.76) {
          // Alpine rock & high snow ridges
          const snow = Math.max(0, (hNorm - 0.76) * 4.2);
          r = 118 + snow * 112;
          g = 112 + snow * 120;
          b = 104 + snow * 130;
        } else if (aridity > 0.44 && absLat < 0.46) {
          // Warm ochre & sandstone desert basins
          const d = Math.min(1, (aridity - 0.44) * 3.2);
          r = 132 + d * 78;
          g = 118 + d * 54;
          b = 76 + d * 36;
        } else {
          // Deep emerald / temperate forest lowlands
          r = 34 + hNorm * 58;
          g = 86 + hNorm * 46 - absLat * 18;
          b = 42 + hNorm * 26;
        }
        dayData[idx] = Math.min(255, Math.max(0, Math.floor(r)));
        dayData[idx + 1] = Math.min(255, Math.max(0, Math.floor(g)));
        dayData[idx + 2] = Math.min(255, Math.max(0, Math.floor(b)));
        dayData[idx + 3] = 255;
      }
    }
  }
  dayCtx.putImageData(dayImg, 0, 0);

  // Night city-light clusters & glowing amber highway webs strictly over landmasses
  const metroCount = isMobile ? 420 : 900;
  for (let i = 0; i < metroCount; i++) {
    const cx = Math.floor(hash2(i, 4.1) * w);
    const cy = Math.floor((0.18 + hash2(i, 9.7) * 0.64) * h);
    if (!landMask[cy * w + cx]) continue;

    const size = 2.4 + hash2(i, 15.3) * 8.5;
    const g = nightCtx.createRadialGradient(cx, cy, 0, cx, cy, size * 2.2);
    g.addColorStop(0, 'rgba(255, 224, 146, 0.98)');
    g.addColorStop(0.32, 'rgba(255, 168, 68, 0.72)');
    g.addColorStop(0.7, 'rgba(218, 108, 30, 0.25)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    nightCtx.fillStyle = g;
    nightCtx.beginPath();
    nightCtx.arc(cx, cy, size * 2.2, 0, Math.PI * 2);
    nightCtx.fill();

    // Fine satellite towns and highway spokes around each metro hub
    const spokes = 4 + Math.floor(hash2(i, 23.1) * 8);
    for (let s = 0; s < spokes; s++) {
      const ang = hash2(i * 13 + s, 5.5) * Math.PI * 2;
      const dist = size * (0.8 + hash2(i * 17 + s, 8.9) * 2.6);
      const tx = Math.floor((cx + Math.cos(ang) * dist + w) % w);
      const ty = Math.min(h - 1, Math.max(0, Math.floor(cy + Math.sin(ang) * dist)));
      if (!landMask[ty * w + tx]) continue;
      nightCtx.fillStyle = 'rgba(255, 194, 102, 0.85)';
      nightCtx.beginPath();
      nightCtx.arc(tx, ty, 0.9 + hash2(i + s, 31.4) * 1.6, 0, Math.PI * 2);
      nightCtx.fill();
    }
  }

  // Cloud & simulated hurricane deck
  const cloudCanvas = makeCanvas(w, h);
  const cloudCtx = cloudCanvas.getContext('2d');
  const cloudImg = cloudCtx.createImageData(w, h);
  const cData = cloudImg.data;

  // Simulated cyclone / hurricane centers distributed around mid-latitudes
  const cyclones = [
    { u: 0.28, v: 0.36, r: 0.088, spin: 1 },
    { u: 0.62, v: 0.42, r: 0.095, spin: -1 },
    { u: 0.82, v: 0.34, r: 0.072, spin: 1 },
    { u: 0.12, v: 0.58, r: 0.068, spin: -1 },
  ];

  for (let y = 0; y < h; y++) {
    const v = y / h;
    const lat = (v - 0.5) * Math.PI;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const lon = u * Math.PI * 2;
      const sx = Math.cos(lat) * Math.cos(lon);
      const sy = Math.sin(lat);
      const sz = Math.cos(lat) * Math.sin(lon);

      // Sweeping zonal trade-wind cloud streaks
      const warp = fbm(sx * 3.2 + 2.1, sy * 3.2 + sz * 2.5, 4);
      const base = fbm(sx * 4.8 + warp * 1.5, sy * 8.0 + sz * 4.8, 5);
      let density = Math.max(0, (base - 0.44) * 2.35);

      // Swirling hurricane spiral formations with distinct calm eyes
      for (const cyc of cyclones) {
        let du = u - cyc.u;
        if (du > 0.5) du -= 1;
        if (du < -0.5) du += 1;
        const dv = (v - cyc.v) * 0.65;
        const dist = Math.sqrt(du * du + dv * dv);
        if (dist < cyc.r) {
          const norm = dist / cyc.r;
          const angle = Math.atan2(dv, du) + cyc.spin * (1 - norm) * 6.8;
          const arms = 0.5 + 0.5 * Math.sin(angle * 3.0 + norm * 8.0);
          const eye = Math.min(1, Math.max(0, (norm - 0.085) * 9.0));
          const envelope = Math.pow(1 - norm, 0.72) * eye;
          const swirl = envelope * (0.52 + 0.58 * arms);
          density = Math.max(density, swirl * 1.15);
        }
      }

      const alpha = Math.min(255, Math.max(0, Math.floor(density * 245)));
      const idx = (y * w + x) * 4;
      cData[idx] = 248;
      cData[idx + 1] = 251;
      cData[idx + 2] = 255;
      cData[idx + 3] = alpha;
    }
  }
  cloudCtx.putImageData(cloudImg, 0, 0);

  return {
    dayMap: makeTexture(device, 'genesis-earth-day', dayCanvas, { repeatU: true, repeatV: false }),
    nightMap: makeTexture(device, 'genesis-earth-night', nightCanvas, { repeatU: true, repeatV: false }),
    cloudMap: makeTexture(device, 'genesis-earth-clouds', cloudCanvas, { repeatU: true, repeatV: false }),
  };
}

function heightCanvasToNormalTexture(device, name, heightCanvas, strength = 2.6) {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  const outCanvas = makeCanvas(w, h);
  const outCtx = outCanvas.getContext('2d');
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x, y) => {
    const cx = (x + w) % w;
    const cy = (y + h) % h;
    return src[(cy * w + cx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      const idx = (y * w + x) * 4;
      dst[idx] = Math.floor((nx * invLen * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.floor((ny * invLen * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.floor((nz * invLen * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);
  return makeTexture(device, name, outCanvas, { repeatU: false, repeatV: false });
}

/**
 * Generates the black and bronze engraved circular floor medallion featuring bold,
 * high-relief winged classical sculptural artwork clearly visible around the podium.
 */
export function createMedallionTextures(device, isMobile = false) {
  const size = isMobile ? 512 : 1024;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = size * 0.488;

  const albedo = makeCanvas(size, size);
  const ctx = albedo.getContext('2d');
  const height = makeCanvas(size, size);
  const hCtx = height.getContext('2d');

  // Deep obsidian black brushed metal base
  ctx.fillStyle = '#070a0e';
  ctx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#181818';
  hCtx.fillRect(0, 0, size, size);

  // Subtle recessed circular bronze-tinted stone band where the wings sit
  const bandGrad = ctx.createRadialGradient(cx, cy, maxR * 0.36, cx, cy, maxR * 0.88);
  bandGrad.addColorStop(0, '#090c11');
  bandGrad.addColorStop(0.45, '#13100d');
  bandGrad.addColorStop(0.85, '#0b0c10');
  bandGrad.addColorStop(1, '#070a0e');
  ctx.fillStyle = bandGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.92, 0, Math.PI * 2);
  ctx.fill();

  const drawRing = (rNorm, widthPx, color, heightGray) => {
    const r = maxR * rNorm;
    ctx.strokeStyle = color;
    ctx.lineWidth = widthPx;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    hCtx.strokeStyle = heightGray;
    hCtx.lineWidth = widthPx * 1.25;
    hCtx.beginPath();
    hCtx.arc(cx, cy, r, 0, Math.PI * 2);
    hCtx.stroke();
  };

  // Concentric engraved antique-bronze borders framing the sculpted annulus
  drawRing(0.985, size * 0.018, '#a87f49', '#e0e0e0');
  drawRing(0.946, size * 0.007, '#deb474', '#ffffff');
  drawRing(0.868, size * 0.013, '#966f3e', '#d2d2d2');
  drawRing(0.842, size * 0.005, '#d8ad6d', '#f2f2f2');
  drawRing(0.445, size * 0.013, '#a47b45', '#d8d8d8');
  drawRing(0.415, size * 0.006, '#e2b878', '#ffffff');

  // Classical Greek-key / radial calibration border between outer rings
  const tickCount = 72;
  for (let i = 0; i < tickCount; i++) {
    const ang = (i / tickCount) * Math.PI * 2;
    const major = i % 6 === 0;
    const r0 = maxR * (major ? 0.876 : 0.896);
    const r1 = maxR * 0.936;
    ctx.strokeStyle = major ? '#e0b778' : '#967142';
    ctx.lineWidth = major ? size * 0.0065 : size * 0.0028;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.stroke();

    hCtx.strokeStyle = major ? '#f4f4f4' : '#b8b8b8';
    hCtx.lineWidth = major ? size * 0.0075 : size * 0.0034;
    hCtx.beginPath();
    hCtx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    hCtx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    hCtx.stroke();
  }

  // Monumental winged classical sculptural relief in the visible annulus (r = 0.45 .. 0.83)
  const drawWingedRelief = (targetCtx, isHeight) => {
    targetCtx.save();
    targetCtx.translate(cx, cy);

    // Fore/aft (camera-facing foreground & background) monumental winged crests
    const axes = [0, Math.PI];
    for (const rot of axes) {
      targetCtx.save();
      targetCtx.rotate(rot);

      for (const side of [-1, 1]) {
        targetCtx.save();
        targetCtx.scale(side, 1);

        // Primary & secondary sculpted classical feathers sweeping boldly outward
        for (let f = 0; f < 14; f++) {
          const t = f / 13;
          const baseAngle = 0.14 + t * 1.24;
          const rInner = maxR * (0.465 + t * 0.05);
          const rOuter = maxR * (0.825 - Math.pow(t, 1.25) * 0.12);
          const spread = 0.068 - t * 0.018;

          const x0 = Math.sin(baseAngle) * rInner;
          const y0 = Math.cos(baseAngle) * rInner;
          const x1 = Math.sin(baseAngle + spread * 1.3) * ((rInner + rOuter) * 0.52);
          const y1 = Math.cos(baseAngle + spread * 1.3) * ((rInner + rOuter) * 0.52);
          const x2 = Math.sin(baseAngle + spread * 0.45) * rOuter;
          const y2 = Math.cos(baseAngle + spread * 0.45) * rOuter;
          const x3 = Math.sin(baseAngle - spread * 0.55) * ((rInner + rOuter) * 0.55);
          const y3 = Math.cos(baseAngle - spread * 0.55) * ((rInner + rOuter) * 0.55);

          targetCtx.beginPath();
          targetCtx.moveTo(x0, y0);
          targetCtx.quadraticCurveTo(x1, y1, x2, y2);
          targetCtx.quadraticCurveTo(x3, y3, x0, y0);
          targetCtx.closePath();

          if (isHeight) {
            const g = Math.floor(195 + (1 - t) * 60);
            targetCtx.fillStyle = `rgb(${g},${g},${g})`;
            targetCtx.fill();
            targetCtx.strokeStyle = '#242424';
            targetCtx.lineWidth = size * 0.003;
            targetCtx.stroke();
          } else {
            const grad = targetCtx.createLinearGradient(x0, y0, x2, y2);
            grad.addColorStop(0, '#6e4f2a');
            grad.addColorStop(0.38, '#c99b5b');
            grad.addColorStop(0.78, '#edd094');
            grad.addColorStop(1, '#8c6638');
            targetCtx.fillStyle = grad;
            targetCtx.fill();
            targetCtx.strokeStyle = '#1a120a';
            targetCtx.lineWidth = size * 0.0026;
            targetCtx.stroke();
          }

          // Central quill spine down each sculpted feather
          targetCtx.beginPath();
          targetCtx.moveTo(x0, y0);
          targetCtx.lineTo(x2, y2);
          targetCtx.strokeStyle = isHeight ? '#ffffff' : '#f3db9e';
          targetCtx.lineWidth = size * 0.0018;
          targetCtx.stroke();
        }

        // Classical shoulder crest & scroll volute
        targetCtx.beginPath();
        targetCtx.arc(maxR * 0.105, maxR * 0.625, maxR * 0.072, 0, Math.PI * 2);
        targetCtx.fillStyle = isHeight ? '#f0f0f0' : '#d6a968';
        targetCtx.fill();
        targetCtx.strokeStyle = isHeight ? '#262626' : '#2a1d10';
        targetCtx.lineWidth = size * 0.004;
        targetCtx.stroke();

        targetCtx.restore();
      }

      // Central classical medallion shield + laurel crest right in foreground view
      targetCtx.beginPath();
      targetCtx.moveTo(0, maxR * 0.50);
      targetCtx.lineTo(maxR * 0.075, maxR * 0.62);
      targetCtx.lineTo(0, maxR * 0.79);
      targetCtx.lineTo(-maxR * 0.075, maxR * 0.62);
      targetCtx.closePath();
      targetCtx.fillStyle = isHeight ? '#ffffff' : '#e6be7c';
      targetCtx.fill();
      targetCtx.strokeStyle = isHeight ? '#202020' : '#23170b';
      targetCtx.lineWidth = size * 0.0038;
      targetCtx.stroke();

      targetCtx.restore();
    }

    targetCtx.restore();
  };

  drawWingedRelief(ctx, false);
  drawWingedRelief(hCtx, true);

  // Subtle circular vignette fade into outer steel deck
  const edgeFade = ctx.createRadialGradient(cx, cy, maxR * 0.94, cx, cy, size * 0.5);
  edgeFade.addColorStop(0, 'rgba(7, 10, 14, 0)');
  edgeFade.addColorStop(1, 'rgba(7, 10, 14, 1)');
  ctx.fillStyle = edgeFade;
  ctx.fillRect(0, 0, size, size);

  return {
    albedoMap: makeTexture(device, 'genesis-medallion-albedo', albedo, { repeatU: false, repeatV: false }),
    normalMap: heightCanvasToNormalTexture(device, 'genesis-medallion-normal', height, 4.2),
  };
}

/**
 * Generates a subtle brushed-steel normal map for architectural supports & panels.
 */
export function createBrushedMetalNormal(device) {
  const size = 256;
  const height = makeCanvas(size, size);
  const ctx = height.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y++) {
    const shade = 112 + Math.floor(hash2(y, 3.3) * 32);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(0, y, size, 1);
  }
  return heightCanvasToNormalTexture(device, 'genesis-brushed-metal-normal', height, 1.6);
}
