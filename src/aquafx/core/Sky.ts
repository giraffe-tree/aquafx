import * as THREE from 'three'
import { SKY_GLSL } from '../materials/glsl'

export interface SkyOptions {
  /** 指向太阳的方向（会自动归一化） */
  sunDir?: [number, number, number]
  zenith?: THREE.ColorRepresentation
  horizon?: THREE.ColorRepresentation
  sunColor?: THREE.ColorRepresentation
  radius?: number
  /**
   * 大气模型：
   * - 'atmospheric'（默认）：Rayleigh 幂次梯度 + Mie 前向散射光晕 + 地平线雾霾带 + 可选云层
   * - 'legacy'：旧版简单渐变（与共享 SKY_GLSL 完全一致，用于和老版水体反射严格对齐）
   */
  model?: 'atmospheric' | 'legacy'
  /** 地平线雾霾带强度 0~1，默认 0.6（仅 atmospheric） */
  hazeStrength?: number
  /** 太阳 Mie 前向散射光晕强度，默认 1.0（仅 atmospheric） */
  mieIntensity?: number
  /** 程序化云层的云量 0~1，默认 0（关闭）。开启后建议 engine.addUpdatable(sky) 让云漂移 */
  cloudCover?: number
  /** 云层纹理的空间密度，默认 1.4（仅 atmospheric） */
  cloudScale?: number
  /** 云层 uv 漂移速度（单位/秒），默认 [0.010, 0.004]（仅 atmospheric） */
  cloudDrift?: [number, number]
}

/**
 * 大气模型的共享 GLSL 块（自包含，噪声函数加了 afx 前缀避免与 NOISE_GLSL 冲突）。
 * 约定：前 4 个 uniform（uZenithColor / uHorizonColor / uSunColor / uSunDir）与 SKY_GLSL 一致，
 * 水体材质可改用 atmosphericSkyColor(R) 让反射与大气天空穹顶严格一致。
 */
export const ATMOSPHERIC_SKY_GLSL = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uHazeStrength;
uniform float uMieIntensity;
uniform float uCloudCover;
uniform float uCloudScale;
uniform vec2 uCloudDrift;
uniform float uTime;

float afxHash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float afxCloudNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = afxHash21(i);
  float b = afxHash21(i + vec2(1.0, 0.0));
  float c = afxHash21(i + vec2(0.0, 1.0));
  float d = afxHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// 3 倍频 fbm，云只是远景点缀，比共享的 4 倍频版便宜一档
float afxCloudFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    v += amp * afxCloudNoise(p);
    p = p * 2.11 + vec2(13.7, 7.3);
    amp *= 0.5;
  }
  return v;
}

vec3 atmosphericSkyColor(vec3 dir) {
  vec3 nd = normalize(dir); // 输入方向必须先归一化
  float elev = nd.y;
  float sunCos = dot(nd, uSunDir);

  // --- Rayleigh 散射梯度 ---
  // 依据：单次散射下光学路径长度 ~ 1/max(sin(elev), eps)，靠近地平线时 Rayleigh
  // 散射沿程累积、短波光被散射掉后剩灰蓝白。用幂 <1 的幂次梯度近似该 1/e 曲线，
  // 让天顶深蓝压得更低、地平线亮带自然收窄。
  float t = pow(clamp(elev, 0.0, 1.0), 0.55);
  vec3 col = mix(uHorizonColor, uZenithColor, t);

  // --- 地平线雾霾带 ---
  // 依据：低空悬浮颗粒的消光随路径长度指数增长 exp(-elev * k)；雾霾散射太阳光，
  // 朝向太阳一侧偏暖（pow(sunCos, 6) 的宽瓣近似）。
  float hazeBand = exp(-max(elev, 0.0) * 9.0);
  vec3 hazeCol = mix(uHorizonColor * 1.06, uSunColor, pow(clamp(sunCos, 0.0, 1.0), 6.0) * 0.35);
  col = mix(col, hazeCol, hazeBand * uHazeStrength * 0.5);

  // --- 太阳 Mie 前向散射光晕 ---
  // 依据：Henyey–Greenstein 相函数 p(θ) = (1-g²) / (1+g²-2g·cosθ)^{3/2}，
  // 气溶胶 g≈0.76 呈强前向散射；除以 sunCos=1 处的最大值归一化到 [0,1]。
  float g = 0.76;
  float gg = g * g;
  float miePhase = (1.0 - gg) / pow(1.0 + gg - 2.0 * g * sunCos, 1.5);
  float mieMax = (1.0 + g) / ((1.0 - g) * (1.0 - g));
  col += uSunColor * uMieIntensity * 0.18 * (miePhase / mieMax);

  // --- 太阳圆盘 ---
  // 依据：太阳角直径约 0.53°，cos(0.265°)≈0.99989；smoothstep 软化边缘防走样。
  float disc = smoothstep(0.99988, 0.99996, sunCos);
  col += uSunColor * disc * 3.0;

  // --- 程序化云层（uv 漂移 fbm，云量为 0 时整支跳过） ---
  if (uCloudCover > 0.001 && elev > 0.015) {
    // 把视线方向投影到单位高度的云层平面上，透视自然压缩地平线处的云
    vec2 cuv = nd.xz / (elev + 0.12) * uCloudScale + uCloudDrift * uTime;
    float n = afxCloudFbm(cuv);
    float cov = smoothstep(1.0 - uCloudCover, 1.0 - uCloudCover + 0.28, n);
    float fade = smoothstep(0.015, 0.14, elev); // 贴近地平线处淡出，交给雾霾带
    vec3 cloudCol = mix(uZenithColor * 0.55 + uHorizonColor * 0.45, vec3(1.02), 0.75);
    cloudCol += uSunColor * pow(clamp(sunCos, 0.0, 1.0), 8.0) * 0.25; // 向阳镶边
    col = mix(col, cloudCol, cov * fade * 0.85);
  }

  // --- 地平线以下：向雾色收敛，与 OceanMaterial 远处雾带 / applyFog 衔接 ---
  col = mix(col, uHorizonColor, smoothstep(0.0, 0.12, -elev));
  return col;
}
`

/**
 * 程序化天空穹顶：地平线 → 天顶渐变 + 太阳圆盘/光晕。
 * 默认使用 atmospheric 大气模型（Rayleigh 梯度 + Mie 光晕 + 雾霾带 + 可选云层）；
 * 调色板与 sunDir 应同步传给 OceanMaterial，保证反射与天空一致。
 */
export class Sky {
  readonly mesh: THREE.Mesh
  readonly material: THREE.ShaderMaterial
  readonly sunDir: THREE.Vector3
  readonly zenith: THREE.Color
  readonly horizon: THREE.Color
  readonly sunColor: THREE.Color
  /** 当前使用的大气模型 */
  readonly model: 'atmospheric' | 'legacy'

  constructor(opts: SkyOptions = {}) {
    const d = opts.sunDir ?? [0.45, 0.3, 0.85]
    this.sunDir = new THREE.Vector3(d[0], d[1], d[2]).normalize()
    this.zenith = new THREE.Color(opts.zenith ?? 0x2a5d8f)
    this.horizon = new THREE.Color(opts.horizon ?? 0xbfd9e8)
    this.sunColor = new THREE.Color(opts.sunColor ?? 0xfff2d8)
    this.model = opts.model ?? 'atmospheric'

    const geo = new THREE.SphereGeometry(opts.radius ?? 1000, 32, 20)
    const vertexShader = /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `
    if (this.model === 'legacy') {
      // 旧版：简单渐变 + 太阳圆盘/光晕，与共享 SKY_GLSL 逐像素一致
      this.material = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uZenithColor: { value: this.zenith },
          uHorizonColor: { value: this.horizon },
          uSunColor: { value: this.sunColor },
          uSunDir: { value: this.sunDir },
        },
        vertexShader,
        fragmentShader: /* glsl */ `
          ${SKY_GLSL}
          varying vec3 vDir;
          void main() {
            gl_FragColor = vec4(skyColor(vDir), 1.0);
          }
        `,
      })
    } else {
      const drift = opts.cloudDrift ?? [0.01, 0.004]
      this.material = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uZenithColor: { value: this.zenith },
          uHorizonColor: { value: this.horizon },
          uSunColor: { value: this.sunColor },
          uSunDir: { value: this.sunDir },
          uHazeStrength: { value: opts.hazeStrength ?? 0.6 },
          uMieIntensity: { value: opts.mieIntensity ?? 1.0 },
          uCloudCover: { value: opts.cloudCover ?? 0 },
          uCloudScale: { value: opts.cloudScale ?? 1.4 },
          uCloudDrift: { value: new THREE.Vector2(drift[0], drift[1]) },
          uTime: { value: 0 },
        },
        vertexShader,
        fragmentShader: /* glsl */ `
          ${ATMOSPHERIC_SKY_GLSL}
          varying vec3 vDir;
          void main() {
            gl_FragColor = vec4(atmosphericSkyColor(vDir), 1.0);
          }
        `,
      })
    }
    this.mesh = new THREE.Mesh(geo, this.material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -100
  }

  /** 驱动云层漂移（仅 atmospheric 且 cloudCover > 0 时可见效果）；兼容引擎的 Updatable */
  update(_dt: number, t: number): void {
    const u = this.material.uniforms.uTime
    if (u) u.value = t
  }

  /** 与地平线同色的距离雾，让海面远处融入天空 */
  applyFog(scene: THREE.Scene, near = 100, far = 800): void {
    scene.fog = new THREE.Fog(this.horizon.getHex(), near, far)
  }

  /** 与地平线同色的指数雾（FogExp2），远处衰减更自然；density 典型值 0.0015~0.004 */
  applyExpFog(scene: THREE.Scene, density = 0.0025): void {
    scene.fog = new THREE.FogExp2(this.horizon.getHex(), density)
  }
}
