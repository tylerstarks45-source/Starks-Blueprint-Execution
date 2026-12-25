import {
  ADDRESS_CLAMP_TO_EDGE,
  ADDRESS_REPEAT,
  FILTER_LINEAR,
  FILTER_LINEAR_MIPMAP_LINEAR,
  PIXELFORMAT_R8_G8_B8_A8,
  Texture,
} from 'playcanvas';
import earthDayUrl from '@/assets/orbital-room/earth-day.webp?url';
import earthNightUrl from '@/assets/orbital-room/earth-night.webp?url';
import earthCloudsUrl from '@/assets/orbital-room/earth-clouds.webp?url';
import medallionArtUrl from '@/assets/orbital-room/medallion-art.webp?url';
import medallionHeightUrl from '@/assets/orbital-room/medallion-height.webp?url';

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function loadImageCanvas(url, maxWidth) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, maxWidth / image.naturalWidth);
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = makeCanvas(width, height);
      const context = canvas.getContext('2d', { alpha: true });
      if (!context) {
        reject(new Error('Could not allocate orbital texture canvas'));
        return;
      }
      context.drawImage(image, 0, 0, width, height);
      resolve(canvas);
    };
    image.onerror = () => reject(new Error(`Could not load orbital texture: ${url}`));
    image.src = url;
  });
}

function makeTexture(device, name, canvas, repeatU = false) {
  const texture = new Texture(device, {
    name,
    width: canvas.width,
    height: canvas.height,
    format: PIXELFORMAT_R8_G8_B8_A8,
    addressU: repeatU ? ADDRESS_REPEAT : ADDRESS_CLAMP_TO_EDGE,
    addressV: ADDRESS_CLAMP_TO_EDGE,
    minFilter: FILTER_LINEAR_MIPMAP_LINEAR,
    magFilter: FILTER_LINEAR,
    mipmaps: true,
  });
  texture.setSource(canvas);
  texture.anisotropy = Math.min(device.maxAnisotropy || 1, 8);
  return texture;
}

export async function createEarthTextures(device, isMobile = false) {
  const maxWidth = isMobile ? 1536 : 3072;
  const [dayCanvas, nightCanvas, cloudCanvas] = await Promise.all([
    loadImageCanvas(earthDayUrl, maxWidth),
    loadImageCanvas(earthNightUrl, maxWidth),
    loadImageCanvas(earthCloudsUrl, maxWidth),
  ]);
  return {
    dayMap: makeTexture(device, 'genesis-earth-day-nasa-blue-marble', dayCanvas, true),
    nightMap: makeTexture(device, 'genesis-earth-night-nasa-black-marble', nightCanvas, true),
    cloudMap: makeTexture(device, 'genesis-earth-cloud-alpha-cc0', cloudCanvas, true),
  };
}

function makeNormalMap(device, heightCanvas, size) {
  const height = makeCanvas(size, size);
  const heightContext = height.getContext('2d');
  heightContext.drawImage(heightCanvas, 0, 0, size, size);
  const pixels = heightContext.getImageData(0, 0, size, size).data;
  const normalCanvas = makeCanvas(size, size);
  const context = normalCanvas.getContext('2d');
  const image = context.createImageData(size, size);
  const output = image.data;
  const sample = (x, y) => {
    const sx = Math.min(size - 1, Math.max(0, x));
    const sy = Math.min(size - 1, Math.max(0, y));
    return pixels[(sy * size + sx) * 4] / 255;
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * 8;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * 8;
      const length = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const index = (y * size + x) * 4;
      output[index] = Math.round((-dx * length * 0.5 + 0.5) * 255);
      output[index + 1] = Math.round((-dy * length * 0.5 + 0.5) * 255);
      output[index + 2] = Math.round((length * 0.5 + 0.5) * 255);
      output[index + 3] = 255;
    }
  }

  context.putImageData(image, 0, 0);
  return makeTexture(device, 'genesis-medallion-height-derived-normal', normalCanvas);
}

export async function createMedallionTextures(device, isMobile = false) {
  const size = isMobile ? 768 : 1024;
  const [artCanvas, heightCanvas] = await Promise.all([
    loadImageCanvas(medallionArtUrl, size),
    loadImageCanvas(medallionHeightUrl, size),
  ]);

  const albedo = makeCanvas(size, size);
  const context = albedo.getContext('2d');
  const center = size / 2;
  const radius = size * 0.488;
  context.fillStyle = '#080b10';
  context.fillRect(0, 0, size, size);

  const backing = context.createRadialGradient(center, center, radius * 0.22, center, center, radius);
  backing.addColorStop(0, '#121419');
  backing.addColorStop(0.70, '#252018');
  backing.addColorStop(0.82, '#614724');
  backing.addColorStop(0.86, '#17191d');
  backing.addColorStop(1, '#080b10');
  context.fillStyle = backing;
  context.beginPath();
  context.arc(center, center, radius, 0, Math.PI * 2);
  context.fill();

  const artRadius = radius * 0.78;
  context.save();
  context.beginPath();
  context.arc(center, center, artRadius, 0, Math.PI * 2);
  context.clip();
  context.drawImage(artCanvas, center - artRadius, center - artRadius, artRadius * 2, artRadius * 2);
  context.restore();

  const rings = [
    [0.79, size * 0.010, '#d5aa68'],
    [0.82, size * 0.003, '#251b10'],
    [0.88, size * 0.006, '#9f7746'],
    [0.92, size * 0.002, '#322517'],
    [0.975, size * 0.013, '#bb915a'],
    [0.99, size * 0.003, '#282018'],
  ];
  for (const [r, width, color] of rings) {
    context.beginPath();
    context.arc(center, center, radius * r, 0, Math.PI * 2);
    context.strokeStyle = color;
    context.lineWidth = width;
    context.stroke();
  }

  for (let i = 0; i < 40; i += 1) {
    const angle = (i / 40) * Math.PI * 2;
    const x = center + Math.cos(angle) * radius * 0.85;
    const y = center + Math.sin(angle) * radius * 0.85;
    context.beginPath();
    context.arc(x, y, size * 0.006, 0, Math.PI * 2);
    context.fillStyle = '#d2a15c';
    context.fill();
    context.strokeStyle = '#261c11';
    context.lineWidth = size * 0.002;
    context.stroke();
  }

  const edge = context.createRadialGradient(center, center, radius * 0.93, center, center, size * 0.5);
  edge.addColorStop(0, 'rgba(7, 10, 14, 0)');
  edge.addColorStop(1, 'rgba(7, 10, 14, 0.94)');
  context.fillStyle = edge;
  context.fillRect(0, 0, size, size);

  return {
    albedoMap: makeTexture(device, 'genesis-medallion-bronze-relief-albedo', albedo),
    normalMap: makeNormalMap(device, heightCanvas, size),
  };
}
