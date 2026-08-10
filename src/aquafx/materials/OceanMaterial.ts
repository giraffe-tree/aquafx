import * as THREE from 'three'
import { GERSTNER_GLSL, MAX_WAVES, waveUniforms } from '../waves/Gerstner'
import type { GerstnerWaveSpec } from '../waves/Gerstner'
import { NOISE_GLSL, SKY_GLSL } from './glsl'

export interface OceanMaterialOptions {
  waves: GerstnerWaveSpec[]
  /** 深水色（Beer–Lambert：红被吸收，剩下蓝绿） */
  deepColor?: THREE.ColorRepresentation
  /** 浅水/波谷色（浅滩翡翠色的来源） */
  shallowColor?: THREE.ColorRepresentation
  /** 次表面散射色——逆光波峰透出的"翡翠绿" */
  sssColor?: THREE.ColorRepresentation
  foamColor?: THREE.ColorRepresentation
  /** 0..2，泡沫强度（crest 判据的增益） */
  foamAmount?: number
  /** 白帽泡沫的波陡阈值（越低泡沫越多），默认 0.45 */
  foamThreshold?: number
  /** 泡沫残留强度 0..1：波峰破碎后留下的时间衰减拖尾（视觉近似），默认 0.55 */
  foamTrail?: number
  zenithColor?: THREE.ColorRepresentation
  horizonColor?: THREE.ColorRepresentation
  sunColor?: THREE.ColorRepresentation
  sunDir?: THREE.Vector3
  fogNear?: number
  fogFar?: number
  /** Schlick Fresnel 的 F0（垂直入射反射率），水体约 0.02 */
  fresnelF0?: number
  /** Schlick Fresnel 的幂次，默认 5 */
  fresnelPower?: number
  /** Beer–Lambert 吸收系数 σ：越大水色越深越偏向深水色，默认 0.55 */
  absorption?: number
  /** 次表面散射强度，默认 0.55 */
  sssAmount?: number
  /** 次表面散射的逆光集中度（幂次），默认 3 */
  sssPower?: number
  /** 锐利太阳闪（GGX 主瓣）强度，默认 0.15 */
  specIntensity?: number
  /** 锐利太阳闪的感知粗糙度（GGX，越小越锐利），默认 0.08 */
  specRoughness?: number
  /** 宽环境闪（GGX 次瓣）强度，默认 0.12 */
  envSpecIntensity?: number
  /** 宽环境闪的感知粗糙度，默认 0.32 */
  envSpecRoughness?: number
  /** 波光（glitter）强度：高频法线扰动产生的闪烁高光，默认 0.4 */
  glitterIntensity?: number
  /** 波光的高频法线扰动幅度，默认 0.5 */
  glitterAmount?: number
  /** 波光噪声的空间频率，默认 3.1 */
  glitterScale?: number
}

const VERT = /* glsl */ `
${GERSTNER_GLSL}
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

void main() {
  vec3 tangent;
  vec3 binormal;
  float crest;
  vec3 disp = gerstnerDisplace(position.xz, tangent, binormal, crest);
  vec3 p = position + disp;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normalize(cross(binormal, tangent)));
  vCrest = crest;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uSssColor;
uniform vec3 uFoamColor;
uniform float uFoamAmount;
uniform float uFoamThreshold;
uniform float uFoamTrail;
uniform float uFogNear;
uniform float uFogFar;
uniform float uFresnelF0;
uniform float uFresnelPower;
uniform float uAbsorption;
uniform float uSssAmount;
uniform float uSssPower;
uniform float uSpecIntensity;
uniform float uSpecRoughness;
uniform float uEnvSpecIntensity;
uniform float uEnvSpecRoughness;
uniform float uGlitterIntensity;
uniform float uGlitterAmount;
uniform float uGlitterScale;
${SKY_GLSL}
${NOISE_GLSL}
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

// GGX / Trowbridge–Reitz 法线分布项：D = α² / (π·((n·h)²·(α²-1)+1)²)
// roughness 为感知粗糙度，α = roughness²（Burley 的平方映射，调参更线性）
float ggxD(float ndh, float roughness) {
  float a = max(roughness * roughness, 1e-4);
  float a2 = a * a;
  float d = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265359 * d * d);
}

// Schlick 近似：F = F0 + (1-F0)(1-cosθ)^power，θ 取 V·H 或 N·V
float schlick(float cosT, float f0, float power) {
  return f0 + (1.0 - f0) * pow(1.0 - cosT, power);
}

void main() {
  // --- 细节法线：fbm 梯度扰动（小风纹），叠在 Gerstner 解析法线上 ---
  vec3 N = normalize(vNormal);
  vec2 uv = vWorldPos.xz * 0.55 + vec2(uTime * 0.05, uTime * 0.027);
  float e = 0.35;
  float n0 = fbm(uv);
  float nx = fbm(uv + vec2(e, 0.0));
  float nz = fbm(uv + vec2(0.0, e));
  vec2 grad = vec2(nx - n0, nz - n0) / e;
  vec2 uv2 = vWorldPos.xz * 2.2 - vec2(uTime * 0.09, -uTime * 0.06);
  grad += (vec2(vnoise(uv2), vnoise(uv2 + 7.7)) - 0.5) * 0.6;
  N = normalize(N + vec3(-grad.x, 0.0, -grad.y) * 0.28);

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 sky = skyColor(normalize(R));

  float ndv = max(dot(N, V), 0.0);
  float ndl = max(dot(N, L), 0.0);

  // --- Fresnel（Schlick, F0≈0.02）：垂直看水色，掠射看反射 ---
  float fres = schlick(ndv, uFresnelF0, uFresnelPower);

  // --- 水色：Beer–Lambert 吸收 ---
  // 视线穿透水体的等效路径：掠射角路径更长（吸收更强→更深），
  // 波峰处水体薄（卷起的水少→透出浅滩翡翠色）。
  // I = I0·e^(-σ·d)，σ = uAbsorption，d 为路径近似（依据 Beer–Lambert 定律）
  float hFac = smoothstep(-1.6, 2.2, vWorldPos.y); // 1=波峰
  float pathLen = mix(1.0, 0.3, hFac) / max(ndv, 0.15);
  float transmit = exp(-uAbsorption * pathLen);
  vec3 water = mix(uDeepColor, uShallowColor, transmit);
  vec3 col = mix(water, sky, fres);

  // --- 次表面散射近似（GPU Gems 'Sapphire' 背光项 × Flotsam 的波峰高度加权）---
  // 逆光观察时，阳光穿过较薄的浪尖透出翡翠绿：
  // sss = pow(背光, 集中度) × 波峰高度 × 波峰因子
  float backLight = max(dot(-V, L), 0.0);
  float sssHeight = smoothstep(-0.2, 2.2, vWorldPos.y);
  float sss = pow(backLight, uSssPower) * sssHeight * (0.35 + 0.65 * max(vCrest, 0.0));
  col += uSssColor * sss * uSssAmount;

  // --- 高光：GGX 双瓣（锐利太阳闪 + 宽环境闪）+ 波光 glitter ---
  vec3 H = normalize(V + L);
  float ndh = max(dot(N, H), 0.0);
  float vdh = max(dot(V, H), 0.0);
  // 高光同样乘以 Fresnel（Schlick，θ 取 V·H），掠射时高光更亮
  float fSpec = schlick(vdh, uFresnelF0, uFresnelPower);
  // 锐利太阳闪：低粗糙度 GGX 主瓣
  float specSharp = ggxD(ndh, uSpecRoughness) * fSpec * ndl * uSpecIntensity;
  // 宽环境闪：高粗糙度 GGX 次瓣，模拟天空漫反射在大浪面上的扫光
  float specWide = ggxD(ndh, uEnvSpecRoughness) * ndl * uEnvSpecIntensity;
  // 波光：高频法线扰动后再算一次锐利 GGX，产生碎钻般的闪烁
  vec2 guv = vWorldPos.xz * uGlitterScale + uTime * vec2(0.6, 0.45);
  vec3 NG = normalize(N + vec3(vnoise(guv) - 0.5, 0.0, vnoise(guv + 19.19) - 0.5) * uGlitterAmount);
  float specGlitter = ggxD(max(dot(NG, H), 0.0), uSpecRoughness) * ndl * uGlitterIntensity;
  col += uSunColor * (specSharp + specWide + specGlitter);

  // --- 泡沫：波陡（雅可比破碎判据的 crest 代理）白帽 + 边缘破碎 + 时间衰减残留 ---
  // 依据：Gerstner 波 Q·k·A → 1 时雅可比行列式 ≤ 0、波面折叠破碎（白皮书效果 #2），
  // crest 因子是其物理代理；阈值 uFoamThreshold 即白帽出现的波陡门槛。
  float steep = vCrest * uFoamAmount;
  // 高频纹理：把白帽边缘打碎成絮状
  float foamTex = fbm(vWorldPos.xz * 1.6 + vec2(uTime * 0.12, -uTime * 0.09));
  // 低频慢变纹理：驱动残留拖尾的侵蚀消散（单 pass 无历史缓冲，
  // 用慢噪声近似 HDRP Foam Smoothness 的"生成后按寿命衰减"观感）
  float trailTex = fbm(vWorldPos.xz * 0.7 - vec2(uTime * 0.05, uTime * 0.033));
  // 白帽：越过波陡阈值才出沫，噪声扰动阈值让边缘自然破碎
  float crestFoam = smoothstep(uFoamThreshold, uFoamThreshold + 0.5, steep + (foamTex - 0.5) * 0.55);
  float foamBreak = smoothstep(0.38, 0.75, foamTex + steep * 0.25);
  // 残留：阈值更宽的遮罩被慢噪声侵蚀——浪碎过之后留下渐渐消散的白色拖尾
  float residue = smoothstep(uFoamThreshold - 0.4, uFoamThreshold + 0.1, steep)
                * smoothstep(0.45, 0.75, trailTex) * uFoamTrail;
  float foam = clamp(crestFoam * foamBreak + residue, 0.0, 1.0);
  col = mix(col, uFoamColor, foam * 0.92);

  // --- 远处融入地平线（与 Sky.applyFog 同步） ---
  float dist = length(cameraPosition - vWorldPos);
  col = mix(col, uHorizonColor, smoothstep(uFogNear, uFogFar, dist));

  gl_FragColor = vec4(col, 1.0);
}
`

/**
 * 海洋表面材质：Gerstner 顶点位移 + 解析法线 + Schlick Fresnel +
 * Beer–Lambert 吸收 + 翡翠浪 SSS + GGX 双瓣高光/波光 + 波陡白帽泡沫。
 * 调色板与 Sky 共享，保证"水里的天空"与头顶一致。
 */
export class OceanMaterial extends THREE.ShaderMaterial {
  constructor(opts: OceanMaterialOptions) {
    super({
      uniforms: {
        uWaves: waveUniforms(opts.waves),
        uWaveCount: { value: Math.min(opts.waves.length, MAX_WAVES) },
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color(opts.deepColor ?? 0x06283b) },
        uShallowColor: { value: new THREE.Color(opts.shallowColor ?? 0x0e5a6e) },
        uSssColor: { value: new THREE.Color(opts.sssColor ?? 0x2ec4a0) },
        uFoamColor: { value: new THREE.Color(opts.foamColor ?? 0xf4fbff) },
        uFoamAmount: { value: opts.foamAmount ?? 1.0 },
        uFoamThreshold: { value: opts.foamThreshold ?? 0.45 },
        uFoamTrail: { value: opts.foamTrail ?? 0.55 },
        uZenithColor: { value: new THREE.Color(opts.zenithColor ?? 0x2a5d8f) },
        uHorizonColor: { value: new THREE.Color(opts.horizonColor ?? 0xbfd9e8) },
        uSunColor: { value: new THREE.Color(opts.sunColor ?? 0xfff2d8) },
        uSunDir: { value: (opts.sunDir ?? new THREE.Vector3(0.45, 0.3, 0.85)).clone().normalize() },
        uFogNear: { value: opts.fogNear ?? 120 },
        uFogFar: { value: opts.fogFar ?? 800 },
        uFresnelF0: { value: opts.fresnelF0 ?? 0.02 },
        uFresnelPower: { value: opts.fresnelPower ?? 5.0 },
        uAbsorption: { value: opts.absorption ?? 0.55 },
        uSssAmount: { value: opts.sssAmount ?? 0.55 },
        uSssPower: { value: opts.sssPower ?? 3.0 },
        uSpecIntensity: { value: opts.specIntensity ?? 0.15 },
        uSpecRoughness: { value: opts.specRoughness ?? 0.08 },
        uEnvSpecIntensity: { value: opts.envSpecIntensity ?? 0.12 },
        uEnvSpecRoughness: { value: opts.envSpecRoughness ?? 0.32 },
        uGlitterIntensity: { value: opts.glitterIntensity ?? 0.4 },
        uGlitterAmount: { value: opts.glitterAmount ?? 0.5 },
        uGlitterScale: { value: opts.glitterScale ?? 3.1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
    })
  }

  set time(v: number) {
    this.uniforms.uTime.value = v
  }
}
