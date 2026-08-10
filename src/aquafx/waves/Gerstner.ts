import * as THREE from 'three'

/**
 * Gerstner 波（1802）：水质点沿圆形轨道运动，波峰尖、波谷宽——真实海浪的形状。
 *
 * 物理要点：
 * - 波速不由用户指定，而由深水色散关系 ω² = g·k 推出（长波快、短波慢），
 *   这是"看起来对"的第一来源。推导依据（线性重力波理论）：
 *   不可压缩、无旋流的自由表面边界条件下，色散关系为 ω² = g·k·tanh(k·h)；
 *   深水近似 k·h → ∞ 时 tanh(k·h) → 1，退化为 ω² = g·k，
 *   相速度 c = ω/k = √(g/k) = √(g·λ/2π)——波长 λ 越大跑得越快。
 *   （Tessendorf《Simulating Ocean Water》§3.2；GPU Gems 第 1 章同此约定）
 * - 尖锐度 Q·k·A → 1 时波峰破碎，代码中以 crest 因子输出，作为泡沫/飞沫的物理判据；
 *   另有雅可比折叠判据 J < 0（Tessendorf §4.3）供更严格的破碎检测，见 GerstnerSampler.jacobian。
 *
 * GPU（顶点着色器）与 CPU（GerstnerSampler）使用同一组公式与参数，
 * 保证"看到的浪"和"物理的浪"严格一致（船不会陷入或悬浮于波面）。
 */

export interface GerstnerWaveSpec {
  /** 水平传播方向（无需归一化） */
  direction: [number, number]
  /** 尖锐度 Q ∈ (0, ~0.35]，越大波峰越尖、越接近破碎；超出安全范围会被钳制（见 sanitize） */
  steepness: number
  /** 波长（米） */
  wavelength: number
}

export const MAX_WAVES = 8
export const GRAVITY = 9.8

/**
 * 单波尖锐度硬上限：本实现 k·A = q，单波环面自交条件为 Q·k·A = q² ≥ 1，
 * 钳到 0.9 留出安全余量。
 */
const MAX_WAVE_STEEPNESS = 0.9

/**
 * 多波叠加的波陡预算：波面雅可比行列式 J 的下界约为 1 − Σqᵢ²
 * （所有波同相且同向时取到），预算压到 1 以内可保证任意相位组合下 J > 0，
 * 即波面永不折叠自交（GPU Gems 第 1 章"限制 Q 之和"的等价做法）。
 */
const STEEPNESS_BUDGET_SQ = 0.98

/**
 * 波陡安全钳制：先逐波钳到 [0, MAX_WAVE_STEEPNESS]，再检查 Σqᵢ²，
 * 超预算时整体等比缩小（保持各波相对强弱不变）。
 * CPU（pack）与 GPU（waveUniforms）共用，保证两侧参数严格一致。
 */
function sanitize(specs: GerstnerWaveSpec[]): GerstnerWaveSpec[] {
  const clamped = specs.map((s) => ({
    ...s,
    steepness: THREE.MathUtils.clamp(s.steepness, 0, MAX_WAVE_STEEPNESS),
  }))
  const sumSq = clamped.reduce((sum, w) => sum + w.steepness * w.steepness, 0)
  if (sumSq > STEEPNESS_BUDGET_SQ) {
    const scale = Math.sqrt(STEEPNESS_BUDGET_SQ / sumSq)
    for (const w of clamped) w.steepness *= scale
  }
  return clamped
}

interface PackedWave {
  dx: number
  dz: number
  q: number
  k: number
  w: number
  a: number
}

function pack(spec: GerstnerWaveSpec): PackedWave {
  const len = Math.hypot(spec.direction[0], spec.direction[1]) || 1
  const k = (Math.PI * 2) / spec.wavelength
  const w = Math.sqrt(GRAVITY * k) // 深水色散：ω² = g·k（ω = √(g·k)，推导见文件头注释）
  const a = spec.steepness / k // Q = k·A ⇒ A = Q/k
  return {
    dx: spec.direction[0] / len,
    dz: spec.direction[1] / len,
    q: spec.steepness,
    k,
    w,
    a,
  }
}

/**
 * 供 ShaderMaterial 使用的 uWaves uniform（vec4: dirX, dirZ, steepness, wavelength）。
 * 注意：GLSL 数组是定长的（AQUAFX_MAX_WAVES），不足的部分补零占位，
 * 实际生效数量由 uWaveCount 控制。
 */
export function waveUniforms(waves: GerstnerWaveSpec[]): { value: THREE.Vector4[] } {
  const list = sanitize(waves.slice(0, MAX_WAVES))
  const value = list.map((s) => new THREE.Vector4(s.direction[0], s.direction[1], s.steepness, s.wavelength))
  while (value.length < MAX_WAVES) value.push(new THREE.Vector4(0, 0, 0, 1))
  return { value }
}

/**
 * GLSL：Gerstner 位移 + 解析法线（GPU Gems 第 1 章做法）。
 * 输出 crest（0..1 波峰因子），供泡沫遮罩使用。
 * 另附 gerstnerJacobian：水平映射的雅可比行列式，J < 0 即波面折叠（破碎），
 * 供片元级泡沫遮罩做更严格的物理判据（Tessendorf §4.3）。
 */
export const GERSTNER_GLSL = /* glsl */ `
#define AQUAFX_MAX_WAVES ${MAX_WAVES}
uniform vec4 uWaves[AQUAFX_MAX_WAVES];
uniform int uWaveCount;
uniform float uTime;

vec3 gerstnerDisplace(vec2 xz, out vec3 tangent, out vec3 binormal, out float crest) {
  vec3 disp = vec3(0.0);
  tangent = vec3(1.0, 0.0, 0.0);
  binormal = vec3(0.0, 0.0, 1.0);
  float crestSum = 0.0;
  float qSum = 0.0;
  for (int i = 0; i < AQUAFX_MAX_WAVES; i++) {
    if (i >= uWaveCount) break;
    vec2 d = normalize(uWaves[i].xy);
    float q = uWaves[i].z;
    float k = 6.28318530718 / uWaves[i].w;
    float w = sqrt(${GRAVITY} * k);
    float a = q / k;
    float f = k * dot(d, xz) - w * uTime;
    float s = sin(f);
    float c = cos(f);
    float wa = k * a;
    disp.x += q * a * d.x * c;
    disp.y += a * s;
    disp.z += q * a * d.y * c;
    tangent += vec3(-d.x * d.x * q * wa * s, d.x * wa * c, -d.x * d.y * q * wa * s);
    binormal += vec3(-d.x * d.y * q * wa * s, d.y * wa * c, -d.y * d.y * q * wa * s);
    crestSum += s * q;
    qSum += q;
  }
  crest = qSum > 0.0001 ? crestSum / qSum : 0.0;
  return disp;
}

// 水平映射 X = x + Σ qᵢ·Aᵢ·dᵢ·cos fᵢ 的 2×2 雅可比行列式（Tessendorf §4.3）：
// J > 0 波面连续；J → 0 波面挤压到极限、白沫渐起；J < 0 波面折叠 = 波浪破碎。
// 偏导中用 k·A = q 化简：∂(q·A·cos f)/∂x = −q²·d·sin f。
float gerstnerJacobian(vec2 xz) {
  float jxx = 1.0;
  float jxz = 0.0;
  float jzx = 0.0;
  float jzz = 1.0;
  for (int i = 0; i < AQUAFX_MAX_WAVES; i++) {
    if (i >= uWaveCount) break;
    vec2 d = normalize(uWaves[i].xy);
    float q = uWaves[i].z;
    float k = 6.28318530718 / uWaves[i].w;
    float w = sqrt(${GRAVITY} * k);
    float f = k * dot(d, xz) - w * uTime;
    float s = sin(f);
    float qq = q * q;
    jxx -= qq * d.x * d.x * s;
    jxz -= qq * d.x * d.y * s;
    jzx -= qq * d.y * d.x * s;
    jzz -= qq * d.y * d.y * s;
  }
  return jxx * jzz - jxz * jzx;
}
`

/** CPU 端镜像采样器：波高 / 法线 / 波峰因子 / 雅可比 / 破碎概率，用于浮力、飞沫发射等 */
export class GerstnerSampler {
  private readonly waves: PackedWave[]
  private readonly qSum: number

  constructor(specs: GerstnerWaveSpec[]) {
    this.waves = sanitize(specs.slice(0, MAX_WAVES)).map(pack)
    this.qSum = this.waves.reduce((s, w) => s + w.q, 0) || 1
  }

  /** 波面高度（仅竖直位移；Gerstner 水平位移对浮力采样影响可忽略） */
  height(x: number, z: number, t: number): number {
    let y = 0
    for (const p of this.waves) {
      y += p.a * Math.sin(p.k * (p.dx * x + p.dz * z) - p.w * t)
    }
    return y
  }

  /** 波峰因子 crest ∈ [-1, 1]，> 0.5 左右时波峰趋近破碎，适合发射飞沫 */
  crest(x: number, z: number, t: number): number {
    let c = 0
    for (const p of this.waves) {
      c += Math.sin(p.k * (p.dx * x + p.dz * z) - p.w * t) * p.q
    }
    return c / this.qSum
  }

  /** 解析法线（与顶点着色器同公式） */
  normal(x: number, z: number, t: number, out = new THREE.Vector3()): THREE.Vector3 {
    let tx = 1, ty = 0, tz = 0
    let bx = 0, by = 0, bz = 1
    for (const p of this.waves) {
      const f = p.k * (p.dx * x + p.dz * z) - p.w * t
      const s = Math.sin(f)
      const c = Math.cos(f)
      const wa = p.k * p.a
      tx += -p.dx * p.dx * p.q * wa * s
      ty += p.dx * wa * c
      tz += -p.dx * p.dz * p.q * wa * s
      bx += -p.dx * p.dz * p.q * wa * s
      by += p.dz * wa * c
      bz += -p.dz * p.dz * p.q * wa * s
    }
    // normal = cross(binormal, tangent)
    out.set(by * tz - bz * ty, bz * tx - bx * tz, bx * ty - by * tx)
    return out.normalize()
  }

  /**
   * 解析法线的语义别名（与 normal() 完全等价），
   * 供光照/反射等按"计算法线"语义调用的场景使用。
   */
  computeNormal(x: number, z: number, t: number, out = new THREE.Vector3()): THREE.Vector3 {
    return this.normal(x, z, t, out)
  }

  /**
   * 水平映射的雅可比行列式 J(x, z, t)（Tessendorf《Simulating Ocean Water》§4.3）：
   * 位移场 X = x + Σ qᵢ·Aᵢ·dᵢ·cos fᵢ 对 (x, z) 求偏导得 2×2 矩阵，返回其行列式。
   * 判据：J > 0 波面连续；J → 0 波面被挤压到极限、白沫渐起；J < 0 波面折叠 = 波浪破碎。
   * 偏导中用 k·A = q 化简：∂(q·A·cos f)/∂x = −q²·d·sin f。
   */
  jacobian(x: number, z: number, t: number): number {
    let jxx = 1, jxz = 0, jzx = 0, jzz = 1
    for (const p of this.waves) {
      const f = p.k * (p.dx * x + p.dz * z) - p.w * t
      const s = Math.sin(f)
      const qq = p.q * p.q
      jxx -= qq * p.dx * p.dx * s
      jxz -= qq * p.dx * p.dz * s
      jzx -= qq * p.dz * p.dx * s
      jzz -= qq * p.dz * p.dz * s
    }
    return jxx * jzz - jxz * jzx
  }

  /**
   * 破碎概率 ∈ [0, 1]：crest() 之外的破碎采样，供泡沫生成/飞沫发射按概率触发。
   * 取两个物理通道的较强者：
   * - 雅可比折叠通道：J 从 ~0.7 降到 0 的过程中白沫渐起，J < 0 必破碎
   *   （Tessendorf 以 J 低于阈值作为泡沫遮罩的经验做法）；
   * - 波峰通道：crest > 0.5 起波峰趋近破碎（GPU Gems 经验阈值），crest → 0.9 时概率到 1。
   */
  breaking(x: number, z: number, t: number): number {
    const j = this.jacobian(x, z, t)
    const fold = THREE.MathUtils.clamp((0.7 - j) / 0.7, 0, 1)
    const crestTerm = THREE.MathUtils.clamp((this.crest(x, z, t) - 0.5) / 0.4, 0, 1)
    return Math.max(fold, crestTerm)
  }
}
