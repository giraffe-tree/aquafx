import * as THREE from 'three'
import type { Updatable } from '../core/WaterEngine'
import { NOISE_GLSL } from '../materials/glsl'

const VERT = /* glsl */ `
uniform float uTime;
uniform float uV0;      // 出口流速 v₀ (m/s)
uniform float uLen;     // 水柱长度 L (m)
uniform float uTopR;    // 顶端半径 r₀ (m)
uniform float uGravity; // 重力加速度 g
uniform float uBeading; // Plateau–Rayleigh 珠状起伏强度 0~1
uniform float uBreakup; // 末端断裂为离散液滴段强度 0~1
uniform float uSway;    // 横向摆动强度（1 = 默认幅度）
uniform float uJitter;  // 壶嘴抖动强度 0~1
uniform float uSkirt;   // 冲击点"水裙"扩张强度 0~1
varying vec2 vUv;
varying vec3 vViewDir;
varying vec3 vNormalW;
varying float vRScale;  // 当前截面半径比 r(s)/r₀，供片元做拉伸透明
varying float vSegGate; // 断裂分段门控（1 = 完整水柱，0 = 液滴间隙）
varying float vSkirtT;  // 水裙权重（末端为 1），供片元保留末端亮度

void main() {
  vUv = uv;
  vec3 pos = position;
  float s = (1.0 - uv.y) * uLen; // 距出口的下落距离（顶端 0，底端 L）

  // 连续性方程精确截面：
  // 由 s = v₀t + ½gt² 解出 t 并代入 v = v₀ + gt，消去 t 得闭式解
  //   v(s) = √(v₀² + 2gs)
  // 流量恒定 Q = v·A ⇒ r(s) = r₀·√(v₀/v(s))。
  // 底端 s=L 时 r/r₀ = √(v₀/√(v₀²+2gL))，与旧版 uTaper 线性插值的端点一致，
  // 但中间截面不再线性近似，而是逐截面精确（已按 v=v₀+gt 离散积分核对一致）。
  float v = sqrt(uV0 * uV0 + 2.0 * uGravity * s);
  float rScale = sqrt(uV0 / v);
  vRScale = rScale;
  float r = rScale;

  // 冲击点"水裙"：末端一小段内半径外扩，近似水柱撞击液面摊开的蘑菇头
  float skirtT = smoothstep(uLen * 0.15, 0.0, s);
  vSkirtT = skirtT;
  r *= 1.0 + uSkirt * skirtT * skirtT * 1.6;

  // Plateau–Rayleigh 不稳定性（视觉近似）：
  // 最优增长波长 λ ≈ 9.02·r（Rayleigh 1879 对圆柱液柱的线性稳定分析），
  // 扰动随下落时间指数增长，这里用"随下落距离增幅"的解析近似代替时间积分。
  float lambda = 9.02 * uTopR * rScale;
  float grow = smoothstep(uLen * 0.45, uLen * 0.95, s) * (1.0 - skirtT);
  float phase = 6.28318 * s / lambda - uTime * (2.0 + 5.0 * grow);
  r *= 1.0 + uBeading * grow * 0.4 * sin(phase);

  // 断裂：珠间细颈被夹断，水柱末端变为离散液滴段（水裙段不参与断裂）
  float neck = pow(0.5 + 0.5 * cos(phase), 2.0);
  float pinch = uBreakup * grow * (1.0 - neck);
  r *= 1.0 - 0.85 * pinch;
  vSegGate = 1.0 - pinch;

  pos.xz *= r;

  // 横向摆动：低频微风湍流（越远离壶口越明显）+ 高频小幅壶嘴抖动噪声
  float sway = 1.0 - uv.y;
  pos.x += (sin(uv.y * 16.0 - uTime * 9.0) * 0.05 + sin(uTime * 0.7 + uv.y * 3.0) * 0.04) * sway * uSway;
  pos.z += (cos(uv.y * 13.0 - uTime * 7.5) * 0.05 + cos(uTime * 0.9 + uv.y * 3.5) * 0.04) * sway * uSway;
  float jt = uJitter * 0.02 * (0.35 + 0.65 * uv.y);
  pos.x += sin(uTime * 39.0 + uv.y * 28.0) * jt;
  pos.z += cos(uTime * 43.0 + uv.y * 24.0) * jt;

  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vViewDir = cameraPosition - wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uGradient; // 渐变透明强度 0~1（顶端亮、末端因拉伸变薄更透）
uniform float uSkirt;
${NOISE_GLSL}
varying vec2 vUv;
varying vec3 vViewDir;
varying vec3 vNormalW;
varying float vRScale;
varying float vSegGate;
varying float vSkirtT;
void main() {
  // 纵向流动的水纹
  float streak = fbm(vec2(vUv.x * 9.0, vUv.y * 2.6 - uTime * 6.5));
  // 菲涅尔式柔和轮廓（圆柱侧影边缘变透明）
  float rim = abs(dot(normalize(vViewDir), normalize(vNormalW)));
  float alpha = pow(rim, 0.7) * (0.55 + 0.45 * streak);
  // 渐变透明：截面积 A ∝ r²，越拉越薄 ⇒ 末端更透、顶端保持明亮
  alpha *= mix(1.0, pow(vRScale, 1.5), uGradient);
  vec3 col = uColor * (0.85 + 0.3 * streak) * mix(1.0, 0.75 + 0.45 * vUv.y, uGradient);
  // 断裂液滴段：间隙处整体裁掉（uBreakup=0 时 vSegGate≡1，无影响）
  alpha *= smoothstep(0.25, 0.6, vSegGate);
  // 底端渐隐 + 噪声破碎；水裙开启时末端需要保留，不再渐隐
  float endFade = smoothstep(0.02, 0.22, vUv.y + (streak - 0.5) * 0.25);
  alpha *= mix(endFade, 1.0, clamp(uSkirt, 0.0, 1.0) * vSkirtT);
  // 顶端与壶口衔接处柔和
  alpha *= smoothstep(1.0, 0.94, vUv.y);
  gl_FragColor = vec4(col, alpha * 0.92);
}
`

/** WaterStream 构造参数（全部可选，均有默认值） */
export interface WaterStreamOptions {
  /** 顶端（容器口）半径，默认 0.07 */
  topRadius?: number
  /** 水柱颜色，默认 0xcfeaff */
  color?: THREE.ColorRepresentation
  /** Plateau–Rayleigh 珠状起伏强度 0~1，默认 0.55（0 关闭） */
  beading?: number
  /** 末端断裂为离散液滴段强度 0~1，默认 0（关闭） */
  breakup?: number
  /** 横向摆动强度倍数，默认 1 */
  sway?: number
  /** 壶嘴抖动噪声强度 0~1，默认 0.5（0 关闭） */
  jitter?: number
  /** 冲击点"水裙"扩张强度 0~1，默认 0（关闭） */
  skirt?: number
  /** 渐变透明强度 0~1（顶端亮、末端透），默认 0.6（0 关闭） */
  gradient?: number
  /** 重力加速度，默认 9.8 */
  gravity?: number
}

/**
 * 倒流水柱：程序化网格 + 滚动流纹。
 * 物理要点：
 * - 连续性方程：流量 Q = v·A 恒定，水下落加速 ⇒ 截面积收缩。
 *   顶点着色器按闭式解 v(s)=√(v₀²+2gs)、r(s)=r₀·√(v₀/v(s)) 逐截面精确求解，
 *   这就是现实倒水"上粗下细"的原因——由 setEnds() 自动完成。
 * - Plateau–Rayleigh 不稳定性：下落足够长后表面出现波长 λ≈9r 的珠状起伏，
 *   可选在末端断裂为离散液滴段（beading / breakup）。
 * - 横向摆动 = 低频微风湍流 + 高频壶嘴抖动（sway / jitter）。
 * - 冲击点可选"水裙"扩张（skirt）；材质可选渐变透明（gradient）。
 */
export class WaterStream implements Updatable {
  readonly mesh: THREE.Mesh
  topRadius: number
  /** Plateau–Rayleigh 珠状起伏强度 0~1 */
  beading: number
  /** 末端断裂为离散液滴段强度 0~1 */
  breakup: number
  /** 横向摆动强度倍数 */
  sway: number
  /** 壶嘴抖动噪声强度 0~1 */
  jitter: number
  /** 冲击点"水裙"扩张强度 0~1 */
  skirt: number
  /** 渐变透明强度 0~1 */
  gradient: number
  /** 重力加速度 */
  gravity: number
  private readonly mat: THREE.ShaderMaterial
  private readonly up = new THREE.Vector3(0, 1, 0)
  private readonly tmpDir = new THREE.Vector3()
  private readonly tmpMid = new THREE.Vector3()

  constructor(opts: WaterStreamOptions = {}) {
    this.topRadius = opts.topRadius ?? 0.07
    this.beading = opts.beading ?? 0.55
    this.breakup = opts.breakup ?? 0
    this.sway = opts.sway ?? 1
    this.jitter = opts.jitter ?? 0.5
    this.skirt = opts.skirt ?? 0
    this.gradient = opts.gradient ?? 0.6
    this.gravity = opts.gravity ?? 9.8
    // 高度分段 64：保证珠状起伏/断裂分段有足够轴向分辨率
    const geo = new THREE.CylinderGeometry(1, 1, 1, 20, 64, true)
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uV0: { value: 0.8 },
        uLen: { value: 1 },
        uTopR: { value: this.topRadius },
        uGravity: { value: this.gravity },
        uBeading: { value: this.beading },
        uBreakup: { value: this.breakup },
        uSway: { value: this.sway },
        uJitter: { value: this.jitter },
        uSkirt: { value: this.skirt },
        uGradient: { value: this.gradient },
        uColor: { value: new THREE.Color(opts.color ?? 0xcfeaff) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
    })
    this.mesh = new THREE.Mesh(geo, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  /**
   * 每帧更新水柱两端；topSpeed 为水离开容器口的速度（米/秒）。
   */
  setEnds(start: THREE.Vector3, end: THREE.Vector3, topSpeed = 0.8): void {
    this.tmpDir.subVectors(end, start)
    const len = this.tmpDir.length()
    if (len < 1e-4) {
      this.mesh.visible = false
      return
    }
    this.mesh.visible = true
    this.tmpDir.divideScalar(len)
    this.tmpMid.addVectors(start, end).multiplyScalar(0.5)
    this.mesh.position.copy(this.tmpMid)
    this.mesh.quaternion.setFromUnitVectors(this.up, this.tmpDir)
    this.mesh.scale.set(this.topRadius, len, this.topRadius)
    // 连续性方程：v(s)=√(v₀²+2gs)，r(s)=r₀·√(v₀/v(s))，逐截面在顶点着色器中求解
    this.mat.uniforms.uV0.value = Math.max(topSpeed, 0.05) // 防止除零
    this.mat.uniforms.uLen.value = len
  }

  set visible(v: boolean) {
    this.mesh.visible = v
  }

  update(dt: number, _t: number): void {
    const u = this.mat.uniforms
    u.uTime.value += dt
    // 公共字段 → uniform 同步（允许运行中直接改字段，几个 float 写入开销可忽略）
    u.uTopR.value = this.topRadius
    u.uGravity.value = this.gravity
    u.uBeading.value = this.beading
    u.uBreakup.value = this.breakup
    u.uSway.value = this.sway
    u.uJitter.value = this.jitter
    u.uSkirt.value = this.skirt
    u.uGradient.value = this.gradient
  }
}
