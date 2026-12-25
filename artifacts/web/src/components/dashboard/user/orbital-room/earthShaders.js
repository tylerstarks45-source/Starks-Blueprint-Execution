import {
  ShaderMaterial,
  BLEND_ADDITIVE,
  BLEND_NORMAL,
  CULLFACE_BACK,
  CULLFACE_NONE,
  SEMANTIC_POSITION,
  SEMANTIC_NORMAL,
  SEMANTIC_TEXCOORD0,
} from 'playcanvas';

/**
 * Custom GLSL PlayCanvas ShaderMaterials for the Orbital Room Earth:
 * - True day/night terminator with city lights strictly on the dark hemisphere
 * - Separate cloud/hurricane shell with terminator shading + occasional localized dark-side lightning
 * - Fresnel atmospheric blue limb glow
 * - Right-horizon solar corona flare
 */

const EARTH_VS = `
  attribute vec3 aPosition;
  attribute vec3 aNormal;
  attribute vec2 aUv0;

  uniform mat4 matrix_model;
  uniform mat4 matrix_viewProjection;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main(void) {
    vUv = aUv0;
    vec4 worldPos = matrix_model * vec4(aPosition, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(matrix_model) * aNormal);
    gl_Position = matrix_viewProjection * worldPos;
  }
`;

const EARTH_FS = `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform vec3 uSunDir;
  uniform vec3 view_position;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main(void) {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(view_position - vWorldPos);

    float ndotl = dot(N, L);
    float dayFactor = smoothstep(-0.12, 0.18, ndotl);
    // Ordered smoothstep edges; lights fade out before the fully sunlit side.
    float nightFactor = 1.0 - smoothstep(-0.08, 0.12, ndotl);

    vec3 dayColor = pow(texture2D(uDayMap, vUv).rgb, vec3(0.72));
    vec3 nightMap = texture2D(uNightMap, vUv).rgb;
    float cityIntensity = pow(max(max(nightMap.r, nightMap.g), nightMap.b), 1.35);

    // Ocean specular glint on sunlit side
    float oceanMask = clamp((dayColor.b - dayColor.r) * 2.6, 0.0, 1.0);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 36.0) * oceanMask * dayFactor * 0.55;

    // Warm golden-amber twilight band along the day/night terminator
    float twilight = smoothstep(-0.20, 0.0, ndotl) * (1.0 - smoothstep(0.0, 0.22, ndotl));
    vec3 twilightTint = vec3(0.58, 0.28, 0.14) * twilight * 0.36;

    // Atmospheric Rayleigh blue scatter along the curved limb
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
    vec3 limb = vec3(0.24, 0.68, 1.0) * fresnel * (0.28 + 0.72 * dayFactor);

    vec3 litDay = dayColor * (0.24 + 1.42 * max(ndotl, 0.0)) + vec3(1.0, 0.94, 0.86) * spec;
    vec3 amberCities = vec3(1.0, 0.62, 0.24) * cityIntensity * nightFactor * 3.4;
    vec3 darkSide = dayColor * 0.075 + amberCities;
    vec3 finalColor = mix(darkSide, litDay, dayFactor) + twilightTint + limb;

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

const CLOUD_FS = `
  uniform sampler2D uCloudMap;
  uniform vec3 uSunDir;
  uniform vec3 uLightningDir;
  uniform float uLightningIntensity;

  varying vec2 vUv;
  varying vec3 vWorldNormal;

  void main(void) {
    vec4 cloud = texture2D(uCloudMap, vUv);
    if (cloud.a < 0.03) discard;

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    float ndotl = dot(N, L);
    float dayLight = smoothstep(-0.14, 0.22, ndotl);
    float nightMask = 1.0 - smoothstep(-0.08, 0.12, ndotl);

    float twilight = smoothstep(-0.16, 0.02, ndotl) * (1.0 - smoothstep(0.02, 0.20, ndotl));
    vec3 baseCloud = mix(vec3(0.05, 0.08, 0.14), vec3(0.98, 0.99, 1.0), dayLight);
    baseCloud += vec3(0.45, 0.24, 0.12) * twilight * 0.45;

    // Occasional localized dark-side storm lightning flash
    float stormProximity = smoothstep(0.982, 0.997, dot(N, normalize(uLightningDir)));
    vec3 lightning = vec3(0.70, 0.90, 1.0) * stormProximity * uLightningIntensity * nightMask * 2.4;

    // The bundled alpha map is a cloud-density field, not a binary cutout. Keep
    // it translucent so the day/night surface and cities remain readable below.
    float alpha = cloud.a * (0.03 + 0.16 * dayLight) + stormProximity * uLightningIntensity * nightMask * 0.45;
    gl_FragColor = vec4(baseCloud + lightning, clamp(alpha, 0.0, 0.94));
  }
`;

const ATMOSPHERE_FS = `
  uniform vec3 uSunDir;
  uniform vec3 view_position;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main(void) {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(view_position - vWorldPos);
    vec3 L = normalize(uSunDir);

    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
    float sunSide = smoothstep(-0.26, 0.48, dot(N, L));
    vec3 dayGlow = vec3(0.28, 0.76, 1.0);
    vec3 nightGlow = vec3(0.08, 0.26, 0.56);
    vec3 color = mix(nightGlow, dayGlow, sunSide);
    float alpha = fresnel * (0.30 + 0.70 * sunSide) * 0.98;
    gl_FragColor = vec4(color * alpha, alpha);
  }
`;

const SUN_CORONA_VS = `
  attribute vec3 aPosition;
  attribute vec2 aUv0;

  uniform mat4 matrix_model;
  uniform mat4 matrix_viewProjection;

  varying vec2 vUv;

  void main(void) {
    vUv = aUv0;
    gl_Position = matrix_viewProjection * matrix_model * vec4(aPosition, 1.0);
  }
`;

const SUN_CORONA_FS = `
  varying vec2 vUv;

  void main(void) {
    vec2 p = (vUv - 0.5) * 2.0;
    float d = length(p);
    if (d > 1.0) discard;
    float core = exp(-d * d * 24.0);
    float halo = exp(-d * 3.4) * 0.68;
    float streak = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 1.9) * 0.58;
    vec3 color = vec3(1.0, 0.97, 0.88) * core + vec3(1.0, 0.76, 0.44) * (halo + streak);
    float alpha = clamp(core + halo + streak, 0.0, 1.0);
    gl_FragColor = vec4(color, alpha);
  }
`;

const BASE_ATTRIBUTES = {
  aPosition: SEMANTIC_POSITION,
  aNormal: SEMANTIC_NORMAL,
  aUv0: SEMANTIC_TEXCOORD0,
};

export function createEarthSurfaceMaterial(dayMap, nightMap, sunDir) {
  const mat = new ShaderMaterial({
    uniqueName: 'genesis-earth-surface-v3',
    vertexGLSL: EARTH_VS,
    fragmentGLSL: EARTH_FS,
    attributes: BASE_ATTRIBUTES,
  });
  mat.setParameter('uDayMap', dayMap);
  mat.setParameter('uNightMap', nightMap);
  mat.setParameter('uSunDir', sunDir);
  // The scene sphere is double-sided to avoid losing its near surface on
  // platform-specific sphere winding conventions.
  mat.cull = CULLFACE_NONE;
  mat.update();
  return mat;
}

export function createEarthCloudMaterial(cloudMap, sunDir) {
  const mat = new ShaderMaterial({
    uniqueName: 'genesis-earth-clouds-v3',
    vertexGLSL: EARTH_VS,
    fragmentGLSL: CLOUD_FS,
    attributes: BASE_ATTRIBUTES,
  });
  mat.setParameter('uCloudMap', cloudMap);
  mat.setParameter('uSunDir', sunDir);
  mat.setParameter('uLightningDir', [-0.62, 0.22, 0.74]);
  mat.setParameter('uLightningIntensity', 0.0);
  mat.blendType = BLEND_NORMAL;
  mat.depthWrite = false;
  mat.cull = CULLFACE_BACK;
  mat.update();
  return mat;
}

export function createAtmosphereLimbMaterial(sunDir) {
  const mat = new ShaderMaterial({
    uniqueName: 'genesis-earth-atmosphere-v3',
    vertexGLSL: EARTH_VS,
    fragmentGLSL: ATMOSPHERE_FS,
    attributes: BASE_ATTRIBUTES,
  });
  mat.setParameter('uSunDir', sunDir);
  mat.blendType = BLEND_ADDITIVE;
  mat.depthWrite = false;
  mat.cull = CULLFACE_BACK;
  mat.update();
  return mat;
}

export function createSunCoronaMaterial() {
  const mat = new ShaderMaterial({
    uniqueName: 'genesis-sun-corona-v3',
    vertexGLSL: SUN_CORONA_VS,
    fragmentGLSL: SUN_CORONA_FS,
    attributes: {
      aPosition: SEMANTIC_POSITION,
      aUv0: SEMANTIC_TEXCOORD0,
    },
  });
  mat.blendType = BLEND_ADDITIVE;
  mat.depthWrite = false;
  mat.cull = CULLFACE_NONE;
  mat.update();
  return mat;
}
