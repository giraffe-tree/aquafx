import * as THREE from 'three'
import type { Updatable } from '../core/WaterEngine'
import type { WettingProfile } from './profiles'
import type { WetTrail } from './WetTrail'

interface Droplet {
  alive: boolean
  x: number
  y: number
  /** 下滑速度（米/秒，沿板面向下为正） */
  v: number
  /** 等体积球半径（米）；体积 V = (4π/3)·r³ 在合并/断珠/蒸发中守恒 */
  r: number
  wobble: number
  sinceTrail: number
  /** 是否已克服接触角滞后（钉扎力）进入滑动 */
  sliding: boolean
  /** 尾迹流失累积的体积（用于断珠生成小卫星滴） */
  satAcc: number
}

/**
 * 液滴系统的可选行为开关（纯加法：省略时全部取默认值，旧调用不受影响）
 */
export interface DropletSystemOptions {
  /** 液滴合并：滑动液滴扫过更小液滴时吸收合并、体积守恒地变大变快（默认 true） */
  merging?: boolean
  /** 滑动尾迹变细并断出小卫星滴（默认 true；只在会留痕的非吸收材质上发生） */
  satellites?: boolean
}

// —— 物理常量与标定（场景单位 ≈ 米，液滴为风格化尺寸，系数按 demo 观感标定）——
/**
 * 钉扎力标定系数。依据 Furmidge 判据（Furmidge 1962）：
 * 液滴开始滑动的条件是重力分量克服接触角滞后产生的毛细钉扎力——
 *   m·g·sinα ≥ γ·w·(cosθ_R − cosθ_A)
 * 其中 w 为接触线宽度（∝ 足迹半径 a），cosθ_R − cosθ_A = 2·sinθ·sin(Δθ/2)。
 */
const PIN_K = 0.11
/**
 * 终端速度标定。粘性（润滑层）耗散下 v_t ∝ r²：
 * v ∝ ρg·V·sinα / (η·a)，V ∝ r³、a ∝ r ⇒ v ∝ r² —— 小滴慢、大滴快。
 */
const VTERM_K = 1.0
/** 终端速度参考半径（米） */
const VTERM_R_REF = 0.12
/** 下滑硬上限（米/秒，沿用旧行为） */
const V_MAX = 4
/**
 * 扩散控制蒸发系数。静止液滴的蒸发受蒸气扩散限制（Picknett & Bexon 1977）：
 *   dV/dt ∝ −r  ⇒  dr/dt = −k / r
 * 即 r² 随时间线性下降。
 */
const EVAP_K = 6e-5
/** 每次留痕带走的体积分数（滑动尾迹变细） */
const TAIL_LOSS = 0.03
/** 断珠概率（每次留痕时，若累积流失体积足够大） */
const SATELLITE_PROB = 0.35
/** 滞后参考角（度）：Δθ ≈ 45° 视为完全钉扎，用于把 hysteresis 归一化为留痕边界锐利度 0..1 */
const HYSTERESIS_EDGE_REF = 45

/** profiles.ts 新增的可选字段；此处防御性读取以兼容尚未带字段的旧档案 */
type ProfileExtras = {
  /** 蒸发速率倍率（1 = 基准薄膜蒸发）：驱动 dr/dt = −k/r 的扩散蒸发，并调制水痕寿命 */
  evaporationRate?: number
  /** 接触角滞后 Δθ = θ_A − θ_R（度）：决定钉扎力，越小越容易滚落；归一化后控制留痕边界锐利度 */
  hysteresis?: number
  /** 咖啡环/边缘聚集强度 0..1：钉扎接触线处蒸发通量发散，溶质向边缘输运成暗环 */
  marangoni?: number
  /** 湿润饱和度偏移 0..1：与变暗分离，湿处彩度相对上升 */
  saturationShift?: number
}

/**
 * 液滴系统（InstancedMesh）：液滴形态与行为完全由 WettingProfile 驱动——
 * - 形态：接触角 ⇒ 球冠几何（杨氏方程），θ 小摊平成膜、θ 大近完美球（beading）
 * - 滑动：重力分量超过接触角滞后（钉扎力）才启动；粘性摩擦限制出终端速度，小滴慢、大滴快
 * - 合并：滑动路径扫过更小液滴时吸收，体积守恒（r' = ∛(r₁³+r₂³)）地变大变快
 * - 尾迹：留痕材质上滑动时体积流失（尾迹变细），并可断出小卫星滴
 * - 蒸发：扩散控制 dr/dt = −k/r；多孔材质另有毛细吸收（收缩 + 洇开暗斑）
 * - 留痕：滑过处在 WetTrail 中留下水痕（亲水长痕、疏水无痕）；
 *   marangoni ⇒ 咖啡环、hysteresis ⇒ 边界锐利度、saturationShift ⇒ 彩度偏移，
 *   evaporationRate 同时调制液滴蒸发与水痕寿命
 */
export class DropletSystem implements Updatable {
  readonly mesh: THREE.InstancedMesh

  private readonly profile: WettingProfile
  private readonly trail: WetTrail
  /** 板面尺寸 [宽, 高]（局部 XY，米） */
  private readonly plateSize: [number, number]
  /** 板面倾角（度，0 = 水平，90 = 竖直） */
  private readonly tiltDeg: number
  private readonly merging: boolean
  private readonly satellites: boolean

  // —— 由接触角预计算的球冠系数（形态与钉扎共用）——
  /** 足迹半径系数：a = r · footprintK */
  private readonly footprintK: number
  /** 球冠高度系数：h = r · heightK */
  private readonly heightK: number
  /** 滞后强度 cosθ_R − cosθ_A = 2·sinθ·sin(Δθ/2) */
  private readonly deltaCos: number
  /** 蒸发系数 k（dr/dt = −k/r） */
  private readonly evapK: number
  /** 留痕咖啡环强度 0..1（profile.marangoni） */
  private readonly trailRing: number
  /** 留痕边界锐利度 0..1（profile.hysteresis 归一化） */
  private readonly trailEdge: number
  /** 留痕饱和度偏移 0..1（profile.saturationShift） */
  private readonly trailSaturation: number
  /** 有效水痕寿命（秒）：trailDecay 按蒸发速率倍率调制——蒸发快 ⇒ 痕干得快 */
  private readonly trailLife: number

  private readonly drops: Droplet[] = []
  private readonly dummy = new THREE.Object3D()
  private readonly trailColor = new THREE.Color()

  constructor(
    profile: WettingProfile,
    trail: WetTrail,
    plateSize: [number, number],
    tiltDeg: number,
    capacity = 96,
    options: DropletSystemOptions = {},
  ) {
    this.profile = profile
    this.trail = trail
    this.plateSize = plateSize
    this.tiltDeg = tiltDeg
    this.merging = options.merging ?? true
    this.satellites = options.satellites ?? true

    // —— 球冠几何（接触角 θ 驱动形态，替代旧的 beading 线性插值）——
    // 球冠体积 V = (4π/3)R³·f(θ)，f = (2 − 3cosθ + cos³θ)/4；
    // 足迹 a = R·sinθ，高度 h = R·(1 − cosθ)。令 V = (4π/3)r³ ⇒ R = r·f^(−1/3)。
    const extras = profile as WettingProfile & ProfileExtras
    const thetaDeg = THREE.MathUtils.clamp(
      extras.contactAngle ?? THREE.MathUtils.lerp(15, 170, profile.beading),
      15,
      175,
    )
    const theta = THREE.MathUtils.degToRad(thetaDeg)
    const cosT = Math.cos(theta)
    const f = (2 - 3 * cosT + cosT * cosT * cosT) / 4
    const rCurv = Math.pow(f, -1 / 3) // 等体积曲率半径比 R/r
    this.footprintK = rCurv * Math.sin(theta)
    this.heightK = rCurv * (1 - cosT)

    // 接触角滞后：未提供时按滑速估计（亲水滞后大、超疏水滞后小）
    const hysteresisDeg =
      extras.hysteresis ??
      THREE.MathUtils.lerp(30, 3, THREE.MathUtils.clamp(profile.slideSpeed / 1.6, 0, 1))
    this.deltaCos = 2 * Math.sin(theta) * Math.sin(THREE.MathUtils.degToRad(hysteresisDeg / 2))

    this.evapK = (extras.evaporationRate ?? 0.2) * EVAP_K

    // —— 留痕参数（全部 ?? 防御性读取，旧档案缺省时维持旧行为）——
    // 咖啡环强度直接取 marangoni；滞后 Δθ 按 45° 参考归一化为边界锐利度（钉扎越牢痕界越清晰）
    this.trailRing = extras.marangoni ?? 0
    this.trailEdge = THREE.MathUtils.clamp(hysteresisDeg / HYSTERESIS_EDGE_REF, 0, 1)
    this.trailSaturation = extras.saturationShift ?? 0
    // 蒸发速率倍率同时调制水痕寿命：玻璃/皮肤蒸发快 ⇒ 痕短；石材/布料水入孔隙 ⇒ 痕长
    this.trailLife = profile.trailDecay / (extras.evaporationRate ?? 1)

    const geo = new THREE.SphereGeometry(1, 20, 14)
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xcfe4ff,
      roughness: 0.02,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.55,
    })
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    this.mesh.frustumCulled = false
    for (let i = 0; i < capacity; i++) {
      this.drops.push({ alive: false, x: 0, y: 0, v: 0, r: 0, wobble: 0, sinceTrail: 0, sliding: false, satAcc: 0 })
    }
    // 水痕颜色：中性深灰（湿润处 albedo 变暗的贴花近似）
    this.trailColor.setRGB(0.08, 0.1, 0.13)
  }

  spawn(x: number, y: number, r: number): void {
    const d = this.drops.find((dd) => !dd.alive)
    if (!d) return
    d.alive = true
    d.x = x
    d.y = y
    d.v = 0
    d.r = r
    d.wobble = Math.random() * 10
    d.sinceTrail = 0
    d.sliding = false
    d.satAcc = 0
  }

  /** 当前存活液滴数（调试/统计用） */
  get activeCount(): number {
    let n = 0
    for (const d of this.drops) if (d.alive) n++
    return n
  }

  private stampBlotch(d: Droplet, final: boolean): void {
    const p = this.profile
    this.trail.spawn(d.x, d.y, {
      size: d.r * (p.blotch ? 1.9 : 1.6),
      life: this.trailLife,
      color: this.trailColor,
      opacity: p.darkening,
      grow: p.blotch ? (final ? 0.22 : 0.28) : 0,
      ring: this.trailRing,
      edge: this.trailEdge,
      saturation: this.trailSaturation,
    })
  }

  /**
   * 滑动液滴吸收路径上的更小液滴：体积、位置、动量均按体积加权守恒。
   * 合并后 r 变大 ⇒ 终端速度（∝ r²）随之变大 —— "滚雪球"式加速。
   */
  private tryMerge(d: Droplet, prevY: number): void {
    let aD = d.r * this.footprintK
    for (const e of this.drops) {
      if (e === d || !e.alive || e.r > d.r) continue
      const reach = (aD + e.r * this.footprintK) * 0.75
      if (Math.abs(e.x - d.x) > reach) continue
      // 扫掠判定：本帧从 prevY 滑到 d.y，路径覆盖才吸收（防穿透）
      if (e.y > prevY + reach || e.y < d.y - reach) continue
      const v1 = d.r * d.r * d.r
      const v2 = e.r * e.r * e.r
      const vSum = v1 + v2
      d.x = (d.x * v1 + e.x * v2) / vSum
      d.y = (d.y * v1 + e.y * v2) / vSum
      // 动量按体积加权 + 少量合并加速（表面能释放），随后被终端速度收敛
      d.v = (d.v * v1 + e.v * v2) / vSum + 0.25 * this.profile.slideSpeed * (v2 / vSum)
      d.r = Math.cbrt(vSum)
      e.alive = false
      aD = d.r * this.footprintK
    }
  }

  update(dt: number, _t: number): void {
    const p = this.profile
    const gSlope = 9.8 * Math.sin(THREE.MathUtils.degToRad(this.tiltDeg))
    const halfH = this.plateSize[1] / 2

    // —— 第 1 遍：模拟（收缩 / 滑动 / 留痕 / 合并 / 消亡）——
    for (const d of this.drops) {
      if (!d.alive) continue

      // 扩散控制蒸发：dV/dt ∝ −r ⇒ dr/dt = −k/r（小滴相对蒸发更快）
      if (this.evapK > 0) {
        d.r -= (this.evapK / Math.max(d.r, 0.01)) * dt
      }

      // 毛细吸收：液滴收缩，原地洇出暗斑
      if (p.absorbency > 0) {
        d.r -= p.absorbency * 0.028 * dt
        d.sinceTrail += dt
        if (d.sinceTrail > 0.22) {
          d.sinceTrail = 0
          this.stampBlotch(d, false)
        }
      }

      // —— 钉扎判据（接触角滞后）：F_g ∝ r³·g·sinα，F_pin ∝ a·(cosθ_R − cosθ_A) ——
      // 只有重力分量超过钉扎力才启动滑动；滞后小（荷叶）几乎立即启动
      const grav = d.r * d.r * d.r * gSlope
      const pin = d.r * this.footprintK * this.deltaCos * PIN_K
      if (!d.sliding) {
        if (grav > pin) d.sliding = true
        else d.v = 0
      } else if (grav <= pin) {
        // 再钉扎：蒸发/断珠使液滴变小后，钉扎力重新占上风 ⇒ 停在板面
        d.sliding = false
        d.v = 0
      }

      let dy = 0
      const prevY = d.y
      if (d.sliding) {
        // 驱动加速度 = 重力分量 × 材质滑速 × 半径增益，再扣除滞后阻力占比 (1 − F_pin/F_g)
        const drive = gSlope * p.slideSpeed * (0.35 + d.r * 5.0) * Math.max(0, 1 - pin / grav)
        d.v += drive * dt
        // 粘性摩擦 ⇒ 终端速度 v_t ∝ r²·slideSpeed（润滑耗散），小滴慢、大滴快
        const vTerm = Math.min(
          VTERM_K * p.slideSpeed * (d.r / VTERM_R_REF) * (d.r / VTERM_R_REF),
          V_MAX,
        )
        if (d.v > vTerm) d.v = Math.max(vTerm, d.v - (d.v - vTerm) * Math.min(1, dt * 10))
        if (d.v > V_MAX) d.v = V_MAX
        dy = d.v * dt
        d.y -= dy
      }
      d.wobble += dt * (5 + d.v * 8)

      if (p.absorbency === 0 && p.trailDecay > 0 && d.v > 0.04) {
        // 非吸收材质：按滑动距离留细痕
        d.sinceTrail += dy
        if (d.sinceTrail > 0.07) {
          d.sinceTrail = 0
          this.stampBlotch(d, false)
          if (this.satellites) {
            // 尾迹变细：留痕带走体积；流失体积累积后断出小卫星滴（体积小 ⇒ 被钉扎留下）
            const lost = d.r * d.r * d.r * TAIL_LOSS
            d.r = Math.cbrt(d.r * d.r * d.r - lost)
            d.satAcc += lost
            const satR = Math.cbrt(d.satAcc)
            if (satR >= 0.02 && Math.random() < SATELLITE_PROB) {
              this.spawn(
                d.x + (Math.random() - 0.5) * d.r * this.footprintK,
                d.y + d.r * this.footprintK * 0.6,
                satR,
              )
              d.satAcc = 0
            }
          }
        }
      }

      // 液滴合并：滑动路径扫过更小液滴时吸收（体积守恒）
      if (this.merging && d.v > 0.02) {
        this.tryMerge(d, prevY)
      }

      if (d.r <= 0.012) {
        if (p.blotch) this.stampBlotch(d, true)
        d.alive = false
        continue
      }
      if (d.y < -halfH - 0.05) {
        d.alive = false
        continue
      }
    }

    // —— 第 2 遍：渲染（压扁的球冠 = 椭圆体近似，足迹 a、高度 h 由接触角决定）——
    let idx = 0
    for (const d of this.drops) {
      if (!d.alive) continue
      const footprint = d.r * this.footprintK
      const height = d.r * this.heightK
      const stretch = 1 + Math.min(d.v * 0.18, 0.55)
      const wob = 1 + Math.sin(d.wobble) * 0.06
      this.dummy.position.set(d.x, d.y, height * 0.82)
      this.dummy.scale.set(footprint * wob, footprint * stretch, height)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(idx++, this.dummy.matrix)
    }

    this.mesh.count = idx
    this.mesh.instanceMatrix.needsUpdate = true
  }
}
