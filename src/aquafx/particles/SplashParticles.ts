import * as THREE from 'three'
import type { Updatable } from '../core/WaterEngine'

/**
 * 圆柱形容器约束：水珠碰壁反射、落到"液面"反弹、升到"顶"消亡（气泡）。
 */
export interface CylinderBounds {
  center: THREE.Vector3
  radius: number
  /** 粒子低于此高度反弹（如水面、地面） */
  floorY?: number
  /** 粒子高于此高度消亡（气泡浮出水面） */
  ceilY?: number
  /** 反弹能量保留 0..1 */
  bounce?: number
}

/** 发射模式：spray 弹道水珠（默认）；mist 雾化——低速、高阻力、快速淡出 */
export type SplashParticleMode = 'spray' | 'mist'

export interface SpawnOptions {
  origin: THREE.Vector3
  count?: number
  /** 平均喷射方向（默认竖直向上），自动归一化 */
  direction?: THREE.Vector3
  /** 方向离散度 0..1 */
  spread?: number
  /** 初速区间 [min, max]，米/秒 */
  speed?: [number, number]
  /** 寿命区间（秒） */
  life?: [number, number]
  /** 世界尺寸区间（米） */
  size?: [number, number]
  /**
   * 出射湍流扰动强度 0..1（默认 0，保持旧的均匀锥散布）。
   * 在均匀散布之上叠加高斯角度抖动与对数正态速率抖动，
   * 消除"喷泉太整齐"的假感（湍流射流的瞬时涨落近似为高斯，见白皮书 03 节）。
   */
  turbulence?: number
  /** 发射模式，默认 'spray'；'mist' 为低速高阻力快速淡出的水雾 */
  mode?: SplashParticleMode
}

/** 构造参数（全部为可选项，默认值保持旧版行为） */
export interface SplashParticleOptions {
  color?: THREE.ColorRepresentation
  /** 重力加速度，负值下落；传正值即为"气泡"（上浮） */
  gravity?: number
  pixelScale?: number
  /**
   * 阻力总强度（默认 1，传 0 退回纯弹道）。
   * 按粒径自动区分流态：大水珠以二次阻力为主近乎弹道，
   * 小雾滴斯托克斯线性阻力主导、迅速减速悬停。
   */
  drag?: number
  /** 撞击膨胀系数 0..2（默认 0）：水花刚溅起时液膜摊开、尺寸短暂放大 */
  grow?: number
  /** 蒸发收缩幅度 0..1（默认 0.3）：寿命末期因蒸发/破碎尺寸衰减 */
  shrink?: number
  /**
   * 速度拉伸强度（默认 0 = 关闭）。>0 时渲染路径切换为实例化四边形，
   * billboard 长轴对齐速度方向（运动模糊感），宽度随拉伸略收以保持面积近似守恒。
   */
  stretch?: number
  /**
   * 气泡摆动强度（仅 gravity>0 时生效，默认 1；gravity<=0 时默认 0）。
   * 真实气泡上升走"之"字/螺旋路径（尾迹失稳），用正弦横向偏移近似。
   */
  wobble?: number
  /** 二次飞溅概率 0..1（默认 0）：水珠撞击液面时按概率弹出一颗更小的子水珠 */
  secondary?: number
  /**
   * 水面滑行系数 0..1（默认 0 = 旧行为，总是反弹）。
   * 当入射角足够掠（|vy| < slide · 切向速度）时不反弹，贴液面滑行并受摩擦衰减。
   */
  slide?: number
}

const VERT = /* glsl */ `
uniform float uPixelScale;
attribute float aSize;
attribute float aAlpha;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelScale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}
`

const FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float alpha = smoothstep(0.5, 0.12, d) * vAlpha;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(uColor, alpha);
}
`

// 速度拉伸 billboard（实例化四边形）路径
const QUAD_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iVel;
attribute float aSize;
attribute float aAlpha;
uniform float uStretch;
varying float vAlpha;
varying vec2 vUv;
void main() {
  vUv = uv;
  vAlpha = aAlpha;
  vec4 mvC = modelViewMatrix * vec4(iPos, 1.0);
  vec3 vView = (modelViewMatrix * vec4(iVel, 0.0)).xyz;
  float speed = length(vView);
  vec3 toCam = normalize(-mvC.xyz);
  // 速度方向投影到屏幕平面，作为 billboard 长轴
  vec3 vd = speed > 1e-4 ? vView / speed : vec3(0.0, 1.0, 0.0);
  vec3 axisA = vd - toCam * dot(vd, toCam);
  float al = length(axisA);
  axisA = al > 1e-3 ? axisA / al : normalize(cross(toCam, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
  vec3 axisB = cross(toCam, axisA);
  float s = min(speed, 8.0);
  float len = aSize * (1.0 + uStretch * s);          // 沿速度拉长
  float wid = aSize / (1.0 + 0.35 * uStretch * s);   // 横向略收，面积近似守恒
  vec3 p = mvC.xyz + axisB * (position.x * wid) + axisA * (position.y * len);
  gl_Position = projectionMatrix * vec4(p, 1.0);
}
`

const QUAD_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  float d = length((vUv - 0.5) * 2.0);
  float alpha = smoothstep(1.0, 0.25, d) * vAlpha;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(uColor, alpha);
}
`

/**
 * 阻力系数（demo 尺度下的艺术化缩放，物理形式不变）：
 * - 二次阻力 a = Cq·|v|·v，球滴 Cq = 3ρa·Cd / (8ρw·r) ∝ 1/r
 *   （ρa 空气密度、Cd≈0.5 球滴阻力系数、ρw 水密度）——大水珠为主，近乎弹道；
 * - 斯托克斯阻力 a = Cl·v，Cl = 9η / (2ρw·r²) ∝ 1/r²
 *   （η 空气粘度）——仅微小雾滴显著，使其迅速减速悬停。
 * 真实系数在米级场景下数值过小不可见，故按下式重标定：
 */
const DRAG_Q = 0.01 // Cq = DRAG_Q / r
const DRAG_S = 0.25 // Cl = DRAG_S · max(0, 1/r − 1/rRef)
const DRAG_R_REF = 0.04 // 大于此半径斯托克斯项忽略
const DRAG_L_MAX = 12 // 线性阻力上限（1/s），防止极小粒径数值爆炸
/** mist 模式的阻力加成倍数 */
const MIST_DRAG_BOOST = 6

/**
 * 弹道水花粒子（3A 实战模型）：速度锥喷射 + 湍流扰动 + 重力 + 粒径阻力 + 容器碰撞。
 * 观众无法区分抛物线水滴与真 SPH，但性能差两个数量级。
 * gravity 传正值即为"气泡"（demo2 容器内上升气泡就是这么做的，附摆动上升）。
 */
export class SplashParticles implements Updatable {
  readonly points: THREE.Points
  bounds: CylinderBounds | null = null

  private readonly max: number
  private readonly gravity: number
  private readonly drag: number
  private readonly grow: number
  private readonly shrink: number
  private readonly stretch: number
  private readonly wobble: number
  private readonly secondary: number
  private readonly slide: number
  private time = 0
  private alive = 0
  private readonly pos: Float32Array
  private readonly vel: Float32Array
  private readonly life: Float32Array
  private readonly maxLife: Float32Array
  private readonly baseSize: Float32Array
  /** 每粒子随机种子（湍流相位、摆动相位） */
  private readonly seed: Float32Array
  /** 每粒子斯托克斯线性阻力系数（1/s） */
  private readonly dragLin: Float32Array
  /** 每粒子二次阻力系数（1/m） */
  private readonly dragQuad: Float32Array
  /** 0 = spray，1 = mist */
  private readonly kind: Float32Array
  private readonly posAttr: THREE.BufferAttribute
  private readonly sizeAttr: THREE.BufferAttribute
  private readonly alphaAttr: THREE.BufferAttribute
  private readonly tmp = new THREE.Vector3()
  // 拉伸 billboard 路径（stretch > 0 时启用）
  private quadMesh: THREE.Mesh | null = null
  private quadGeo: THREE.InstancedBufferGeometry | null = null
  private iPosAttr: THREE.InstancedBufferAttribute | null = null
  private iVelAttr: THREE.InstancedBufferAttribute | null = null
  private iSizeAttr: THREE.InstancedBufferAttribute | null = null
  private iAlphaAttr: THREE.InstancedBufferAttribute | null = null

  constructor(max = 4096, opts: SplashParticleOptions = {}) {
    this.max = max
    this.gravity = opts.gravity ?? -9.8
    this.drag = opts.drag ?? 1
    this.grow = opts.grow ?? 0
    this.shrink = opts.shrink ?? 0.3
    this.stretch = opts.stretch ?? 0
    this.wobble = opts.wobble ?? (this.gravity > 0 ? 1 : 0)
    this.secondary = opts.secondary ?? 0
    this.slide = opts.slide ?? 0
    this.pos = new Float32Array(max * 3)
    this.vel = new Float32Array(max * 3)
    this.life = new Float32Array(max)
    this.maxLife = new Float32Array(max)
    this.baseSize = new Float32Array(max)
    this.seed = new Float32Array(max)
    this.dragLin = new Float32Array(max)
    this.dragQuad = new Float32Array(max)
    this.kind = new Float32Array(max)

    const geo = new THREE.BufferGeometry()
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage)
    this.sizeAttr = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('position', this.posAttr)
    geo.setAttribute('aSize', this.sizeAttr)
    geo.setAttribute('aAlpha', this.alphaAttr)
    geo.setDrawRange(0, 0)

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(opts.color ?? 0xffffff) },
        uPixelScale: { value: opts.pixelScale ?? 900 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
    })
    this.points = new THREE.Points(geo, mat)
    this.points.frustumCulled = false

    if (this.stretch > 0) this.buildQuadPath()
  }

  /** 拉伸 billboard：实例化四边形作为 points 的子节点，共享同一份粒子数组 */
  private buildQuadPath(): void {
    const quad = new THREE.PlaneGeometry(1, 1)
    const igeo = new THREE.InstancedBufferGeometry()
    igeo.index = quad.index
    igeo.setAttribute('position', quad.getAttribute('position'))
    igeo.setAttribute('uv', quad.getAttribute('uv'))
    this.iPosAttr = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage)
    this.iVelAttr = new THREE.InstancedBufferAttribute(this.vel, 3).setUsage(THREE.DynamicDrawUsage)
    this.iSizeAttr = new THREE.InstancedBufferAttribute(
      this.sizeAttr.array as Float32Array,
      1,
    ).setUsage(THREE.DynamicDrawUsage)
    this.iAlphaAttr = new THREE.InstancedBufferAttribute(
      this.alphaAttr.array as Float32Array,
      1,
    ).setUsage(THREE.DynamicDrawUsage)
    igeo.setAttribute('iPos', this.iPosAttr)
    igeo.setAttribute('iVel', this.iVelAttr)
    igeo.setAttribute('aSize', this.iSizeAttr)
    igeo.setAttribute('aAlpha', this.iAlphaAttr)
    igeo.instanceCount = 0
    this.quadGeo = igeo

    const baseUniforms = (this.points.material as THREE.ShaderMaterial).uniforms
    const qmat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: baseUniforms.uColor, // 共享颜色 uniform，外部改色两条路径同时生效
        uStretch: { value: this.stretch },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: QUAD_FRAG,
    })
    this.quadMesh = new THREE.Mesh(igeo, qmat)
    this.quadMesh.frustumCulled = false
    // 挂在 points 下：外部只需 add(points)，points 自身 drawRange 恒为 0
    this.points.add(this.quadMesh)
  }

  private rand(min: number, max: number): number {
    return min + Math.random() * (max - min)
  }

  /** Box-Muller 高斯采样（均值 0、方差 1），用于湍流扰动 */
  private randGauss(): number {
    let u = 0
    while (u === 0) u = Math.random()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random())
  }

  /** 按粒径写入斯托克斯/二次阻力系数（公式见文件头注释） */
  private setDrag(i: number, size: number, boost: number): void {
    const r = Math.max(size * 0.5, 0.004)
    const k = this.drag * boost
    this.dragQuad[i] = (k * DRAG_Q) / r
    this.dragLin[i] = Math.min(DRAG_L_MAX, k * DRAG_S * Math.max(0, 1 / r - 1 / DRAG_R_REF))
  }

  spawn(opts: SpawnOptions): void {
    const mode = opts.mode ?? 'spray'
    const isMist = mode === 'mist'
    const count = opts.count ?? 10
    const spread = opts.spread ?? 0.5
    // mist：低速、短寿命、小粒径，未显式给参时取雾化默认值
    const speed = opts.speed ?? (isMist ? [0.15, 0.6] : [1.5, 3.5])
    const life = opts.life ?? (isMist ? [0.3, 0.7] : [0.5, 1.1])
    const size = opts.size ?? (isMist ? [0.02, 0.07] : [0.06, 0.18])
    const turb = opts.turbulence ?? 0
    const dir = this.tmp.copy(opts.direction ?? new THREE.Vector3(0, 1, 0)).normalize()

    for (let n = 0; n < count; n++) {
      if (this.alive >= this.max) return
      const i = this.alive++
      const i3 = i * 3
      // 速度锥：平均方向 + 均匀随机偏移
      let rx = (Math.random() - 0.5) * 2 * spread
      let ry = (Math.random() - 0.5) * 2 * spread
      let rz = (Math.random() - 0.5) * 2 * spread
      // 湍流扰动：叠加高斯角度抖动，消除"喷泉太整齐"的假感
      if (turb > 0) {
        rx += this.randGauss() * turb * 0.5
        ry += this.randGauss() * turb * 0.5
        rz += this.randGauss() * turb * 0.5
      }
      let sp = this.rand(speed[0], speed[1])
      // 速率对数正态抖动（湍流能谱下速率涨落近似乘性）
      if (turb > 0) sp *= Math.exp(this.randGauss() * turb * 0.45)
      let vx = (dir.x + rx) * sp
      let vy = (dir.y + ry) * sp
      let vz = (dir.z + rz) * sp
      const vl = Math.hypot(vx, vy, vz) || 1
      vx = (vx / vl) * sp
      vy = (vy / vl) * sp
      vz = (vz / vl) * sp

      const sz = this.rand(size[0], size[1])
      this.pos[i3] = opts.origin.x
      this.pos[i3 + 1] = opts.origin.y
      this.pos[i3 + 2] = opts.origin.z
      this.vel[i3] = vx
      this.vel[i3 + 1] = vy
      this.vel[i3 + 2] = vz
      this.maxLife[i] = this.rand(life[0], life[1])
      this.life[i] = this.maxLife[i]
      this.baseSize[i] = sz
      this.seed[i] = Math.random()
      this.kind[i] = isMist ? 1 : 0
      this.setDrag(i, sz, isMist ? MIST_DRAG_BOOST : 1)
    }
  }

  /** 雾化发射便捷入口：等价于 spawn({ ...opts, mode: 'mist' }) */
  spawnMist(opts: Omit<SpawnOptions, 'mode'>): void {
    this.spawn({ ...opts, mode: 'mist' })
  }

  /** 二次飞溅子水珠：直接写入数组尾部，不经过 spawn 的锥散布 */
  private spawnChild(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number): void {
    if (this.alive >= this.max) return
    const i = this.alive++
    const i3 = i * 3
    this.pos[i3] = x
    this.pos[i3 + 1] = y
    this.pos[i3 + 2] = z
    this.vel[i3] = vx
    this.vel[i3 + 1] = vy
    this.vel[i3 + 2] = vz
    this.maxLife[i] = life
    this.life[i] = life
    this.baseSize[i] = size
    this.seed[i] = Math.random()
    this.kind[i] = 0
    this.setDrag(i, size, 1)
  }

  private kill(i: number): void {
    const last = this.alive - 1
    if (i !== last) {
      const i3 = i * 3
      const l3 = last * 3
      for (let c = 0; c < 3; c++) {
        this.pos[i3 + c] = this.pos[l3 + c]
        this.vel[i3 + c] = this.vel[l3 + c]
      }
      this.life[i] = this.life[last]
      this.maxLife[i] = this.maxLife[last]
      this.baseSize[i] = this.baseSize[last]
      this.seed[i] = this.seed[last]
      this.dragLin[i] = this.dragLin[last]
      this.dragQuad[i] = this.dragQuad[last]
      this.kind[i] = this.kind[last]
    }
    this.alive = last
  }

  update(dt: number): void {
    this.time += dt
    const b = this.bounds
    const bounce = b?.bounce ?? 0.35
    const doWobble = this.wobble > 0 && this.gravity > 0
    let i = 0
    while (i < this.alive) {
      const i3 = i * 3
      this.life[i] -= dt
      if (this.life[i] <= 0) {
        this.kill(i)
        continue
      }
      this.vel[i3 + 1] += this.gravity * dt

      // 粒径阻力：斯托克斯线性项 + 二次项，后向欧拉系数 1/(1+k·dt) 保证大阻尼稳定
      const dl = this.dragLin[i]
      const dq = this.dragQuad[i]
      if (dl > 0 || dq > 0) {
        const sp = Math.hypot(this.vel[i3], this.vel[i3 + 1], this.vel[i3 + 2])
        if (sp > 1e-5) {
          const f = 1 / (1 + (dl + dq * sp) * dt)
          this.vel[i3] *= f
          this.vel[i3 + 1] *= f
          this.vel[i3 + 2] *= f
        }
      }

      let x = this.pos[i3] + this.vel[i3] * dt
      let y = this.pos[i3 + 1] + this.vel[i3 + 1] * dt
      let z = this.pos[i3 + 2] + this.vel[i3 + 2] * dt

      // 气泡摆动上升：真实气泡尾迹失稳走"之"字/螺旋路径，用正弦横向偏移近似
      if (doWobble) {
        const ph = this.seed[i] * 6.2832 + this.time * (5 + this.seed[i] * 4)
        const amp = this.wobble * 0.35
        x += Math.sin(ph) * amp * dt
        z += Math.cos(ph) * amp * dt
      }

      let dead = false
      if (b) {
        if (b.floorY !== undefined && y < b.floorY) {
          y = b.floorY
          const impactVy = this.vel[i3 + 1] // 碰前竖直速度（向下为负）
          const tangential = Math.hypot(this.vel[i3], this.vel[i3 + 2])
          if (this.slide > 0 && Math.abs(impactVy) < this.slide * tangential) {
            // 掠射角撞击：贴液面滑行，切向受摩擦衰减
            this.vel[i3 + 1] = 0
            this.vel[i3] *= 0.9
            this.vel[i3 + 2] *= 0.9
          } else {
            this.vel[i3 + 1] = Math.abs(impactVy) * bounce
            this.vel[i3] *= 0.72
            this.vel[i3 + 2] *= 0.72
            // 二次飞溅：撞击动能足够时按概率弹出一颗更小的子水珠
            if (this.secondary > 0 && Math.abs(impactVy) > 0.8 && Math.random() < this.secondary) {
              const jx = (Math.random() - 0.5) * 0.6
              const jz = (Math.random() - 0.5) * 0.6
              this.spawnChild(
                x,
                y,
                z,
                this.vel[i3] * 0.5 + jx,
                Math.abs(impactVy) * this.rand(0.3, 0.6),
                this.vel[i3 + 2] * 0.5 + jz,
                this.baseSize[i] * this.rand(0.25, 0.5),
                this.maxLife[i] * this.rand(0.3, 0.5),
              )
            }
          }
        }
        if (b.ceilY !== undefined && y > b.ceilY) {
          dead = true // 气泡浮出水面
        }
        const dx = x - b.center.x
        const dz = z - b.center.z
        const r = Math.hypot(dx, dz)
        if (!dead && r > b.radius && r > 1e-6) {
          const nx = dx / r
          const nz = dz / r
          x = b.center.x + nx * b.radius
          z = b.center.z + nz * b.radius
          const vr = this.vel[i3] * nx + this.vel[i3 + 2] * nz
          if (vr > 0) {
            this.vel[i3] -= (1 + bounce) * vr * nx
            this.vel[i3 + 2] -= (1 + bounce) * vr * nz
          }
        }
      }
      if (dead) {
        this.kill(i)
        continue
      }
      this.pos[i3] = x
      this.pos[i3 + 1] = y
      this.pos[i3 + 2] = z
      i++
    }

    // 写入渲染缓冲
    const sizes = this.sizeAttr.array as Float32Array
    const alphas = this.alphaAttr.array as Float32Array
    for (let p = 0; p < this.alive; p++) {
      const ratio = this.life[p] / this.maxLife[p]
      const age = 1 - ratio
      if (this.kind[p] === 1) {
        // mist：快速淡出，尺寸随蒸发/扩散膨胀变淡
        alphas[p] = Math.min(1, age * 8) * Math.pow(ratio, 1.6) * 0.75
        sizes[p] = this.baseSize[p] * (1 + 1.1 * age * age)
      } else {
        alphas[p] = Math.min(1, age * 12) * Math.min(1, ratio * 2.2)
        // 尺寸曲线：撞击膨胀（初期指数衰减的放大）× 蒸发收缩（末期二次衰减）
        // grow=0、shrink=0.3 时退化为旧曲线（端点 1.0 → 0.7 一致）
        sizes[p] = this.baseSize[p] * (1 + this.grow * Math.exp(-age * 5)) * (1 - this.shrink * age * age)
      }
    }

    if (this.quadMesh) {
      // 拉伸 billboard 路径：points 自身不绘制，实例四边形绘制
      this.iPosAttr!.needsUpdate = true
      this.iVelAttr!.needsUpdate = true
      this.iSizeAttr!.needsUpdate = true
      this.iAlphaAttr!.needsUpdate = true
      this.quadGeo!.instanceCount = this.alive
    } else {
      this.posAttr.needsUpdate = true
      this.sizeAttr.needsUpdate = true
      this.alphaAttr.needsUpdate = true
      this.points.geometry.setDrawRange(0, this.alive)
    }
  }
}
