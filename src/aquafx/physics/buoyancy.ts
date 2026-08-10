import * as THREE from 'three'
import type { Updatable } from '../core/WaterEngine'
import { GRAVITY, type GerstnerSampler } from '../waves/Gerstner'

/** 浮力采样点（物体局部坐标），如船头/船尾/左右舷 */
export interface FloatPoint {
  /** 物体局部坐标（米） */
  position: THREE.Vector3 | [number, number, number]
  /** 浮力权重（默认 1），可用于头尾配平 */
  strength?: number
}

export interface BuoyancyOptions {
  /** 竖直跟随增益（1 = 完全贴波面） */
  bobScale?: number
  /** 倾斜跟随增益 0..1 */
  tilt?: number
  /** 单点模式：跟随阻尼（越大越僵硬）；多点模式：弹簧刚度 k（单位质量，力 = k·吃水深度） */
  stiffness?: number
  /** 相对波面的吃水偏移（米） */
  baseY?: number
  /**
   * 浮力采样点（物体局部坐标）；缺省时退化为单点跟随（旧行为）。
   * 提供 ≥2 个点时启用多点模式：各点独立采样波面高度，合力产生浮沉，
   * 合力矩产生横摇 roll 与纵摇 pitch。
   */
  floatPoints?: FloatPoint[]
  /** 多点模式：线速度阻尼系数 c，每点阻尼力 = c·该点垂直速度（默认 2.5） */
  linearDamping?: number
  /** 多点模式：角速度阻尼，ω 每帧按 exp(-angularDamping·dt) 衰减（默认 3） */
  angularDamping?: number
  /** 多点模式：水平漂移阻力，水平速度按 exp(-driftDrag·dt) 衰减（默认 0.8） */
  driftDrag?: number
  /** 多点模式：随浪漂移增益 0..1，沿波面坡度下滑的加速度比例（默认 0.25） */
  driftScale?: number
  /** 多点模式：随浪倾斜平滑速率（每秒向波面法线对齐的指数速率，默认 1.5；0 = 关闭） */
  tiltSmoothing?: number
}

interface InternalPoint {
  pos: THREE.Vector3
  strength: number
}

/**
 * 浮力体（阿基米德简化）：CPU 端用与 GPU 同公式的 GerstnerSampler
 * 采样波面高度与法线，带阻尼地驱动物体浮沉与倾斜。
 * 关键工程点：CPU/GPU 同公式同参数 ⇒ 船不会陷入或悬浮于看到的浪。
 *
 * 两种模式：
 * - 单点模式（默认，向后兼容）：位置/姿态以 lerp 跟随波面高度与法线；
 * - 多点模式（传入 floatPoints）：弹簧-阻尼模型逼近阿基米德浮力——
 *   每点浮力 F = k·吃水深度 − c·垂直速度（真实浮力 F = ρgV浸，对浅吃水船体
 *   V浸 近似正比于吃水深度，故用线性弹簧逼近），各点竖直力对质心的合力矩
 *   驱动横摇/纵摇，波面坡度产生水平漂移并被 driftDrag 阻尼。
 */
export class BuoyancyBody implements Updatable {
  readonly object: THREE.Object3D
  private readonly sampler: GerstnerSampler
  private readonly opts: Required<Omit<BuoyancyOptions, 'floatPoints'>>
  private readonly points: InternalPoint[] | null
  private readonly tmpN = new THREE.Vector3()
  private readonly tmpQ = new THREE.Quaternion()
  private readonly up = new THREE.Vector3(0, 1, 0)
  // 多点模式状态与临时量
  private readonly vel = new THREE.Vector3()
  private readonly angVel = new THREE.Vector3()
  private readonly tmpW = new THREE.Vector3()
  private readonly tmpR = new THREE.Vector3()
  private readonly tmpPV = new THREE.Vector3()
  private readonly avgN = new THREE.Vector3()

  constructor(object: THREE.Object3D, sampler: GerstnerSampler, opts: BuoyancyOptions = {}) {
    this.object = object
    this.sampler = sampler
    this.opts = {
      bobScale: opts.bobScale ?? 1,
      tilt: opts.tilt ?? 0.65,
      stiffness: opts.stiffness ?? 5,
      baseY: opts.baseY ?? 0,
      linearDamping: opts.linearDamping ?? 2.5,
      angularDamping: opts.angularDamping ?? 3,
      driftDrag: opts.driftDrag ?? 0.8,
      driftScale: opts.driftScale ?? 0.25,
      tiltSmoothing: opts.tiltSmoothing ?? 1.5,
    }
    this.points =
      opts.floatPoints && opts.floatPoints.length > 0
        ? opts.floatPoints.map((fp) => ({
            pos: Array.isArray(fp.position) ? new THREE.Vector3(...fp.position) : fp.position.clone(),
            strength: fp.strength ?? 1,
          }))
        : null
  }

  update(dt: number, t: number): void {
    if (this.points) this.updateMulti(dt, t)
    else this.updateSingle(dt, t)
  }

  /** 单点跟随模式（旧行为，保持不变） */
  private updateSingle(dt: number, t: number): void {
    const p = this.object.position
    const targetY = this.opts.baseY + this.sampler.height(p.x, p.z, t) * this.opts.bobScale
    const k = Math.min(1, dt * this.opts.stiffness)
    p.y += (targetY - p.y) * k

    // 沿波面法线倾斜
    this.sampler.normal(p.x, p.z, t, this.tmpN)
    this.tmpN.lerpVectors(this.up, this.tmpN, this.opts.tilt).normalize()
    this.tmpQ.setFromUnitVectors(this.up, this.tmpN)
    this.object.quaternion.slerp(this.tmpQ, k)
  }

  /** 多点弹簧-阻尼模式：浮沉 + 横摇 roll + 纵摇 pitch + 水平漂移 */
  private updateMulti(dt: number, t: number): void {
    // 显式欧拉积分对 dt 敏感，限制单步时长保证稳定（依据：半隐式欧拉稳定域）
    dt = Math.min(dt, 1 / 30)
    if (dt <= 0) return
    const o = this.opts
    const center = this.object.position
    this.object.updateWorldMatrix(true, false)

    let fy = 0
    let tx = 0
    let tz = 0
    this.avgN.set(0, 0, 0)

    for (const fp of this.points!) {
      // 浮点世界坐标与相对质心的力臂 r
      this.tmpW.copy(fp.pos).applyMatrix4(this.object.matrixWorld)
      this.tmpR.subVectors(this.tmpW, center)
      // 该点世界速度 = 质心速度 + ω × r（刚体运动学）
      this.tmpPV.copy(this.angVel).cross(this.tmpR).add(this.vel)

      const waterY = o.baseY + this.sampler.height(this.tmpW.x, this.tmpW.z, t) * o.bobScale
      // 吃水深度（正 = 低于目标水线）；弹簧-阻尼：F = k·d − c·v_y
      const draft = waterY - this.tmpW.y
      const fyi = fp.strength * (o.stiffness * draft - o.linearDamping * this.tmpPV.y)
      fy += fyi
      // 力矩 τ = r × F，F 仅竖直分量 ⇒ τ = (-r.z·F, 0, r.x·F)
      tx += -this.tmpR.z * fyi
      tz += this.tmpR.x * fyi

      this.sampler.normal(this.tmpW.x, this.tmpW.z, t, this.tmpN)
      this.avgN.add(this.tmpN)
    }
    this.avgN.normalize()

    // 随浪水平漂移：斜面上物体下滑加速度 ≈ g·n.xz（小角度近似，∇h = -n.xz），
    // 由 driftDrag 指数阻尼形成终端漂移速度
    this.vel.x += GRAVITY * this.avgN.x * o.driftScale * dt
    this.vel.z += GRAVITY * this.avgN.z * o.driftScale * dt
    // 竖直合力积分（单位质量）
    this.vel.y += fy * dt
    // 水平漂移阻力（指数衰减，帧率无关）
    const dragK = Math.exp(-o.driftDrag * dt)
    this.vel.x *= dragK
    this.vel.z *= dragK
    center.addScaledVector(this.vel, dt)

    // 角速度积分（单位转动惯量）+ 角阻尼
    this.angVel.x += tx * dt
    this.angVel.z += tz * dt
    this.angVel.multiplyScalar(Math.exp(-o.angularDamping * dt))
    // 姿态积分：q ← q + ½·(ω ⊗ q)·dt（四元数微分方程一阶离散）
    this.tmpQ.set(this.angVel.x, this.angVel.y, this.angVel.z, 0).multiply(this.object.quaternion)
    const q = this.object.quaternion
    q.set(
      q.x + 0.5 * this.tmpQ.x * dt,
      q.y + 0.5 * this.tmpQ.y * dt,
      q.z + 0.5 * this.tmpQ.z * dt,
      q.w + 0.5 * this.tmpQ.w * dt,
    ).normalize()

    // 随浪倾斜：向"按 tilt 混合后的波面法线"做指数平滑对齐，
    // 既保证静水上回正，又抑制力矩积分的残余振荡
    if (o.tiltSmoothing > 0 && o.tilt > 0) {
      this.tmpN.lerpVectors(this.up, this.avgN, o.tilt).normalize()
      this.tmpQ.setFromUnitVectors(this.up, this.tmpN)
      q.slerp(this.tmpQ, 1 - Math.exp(-o.tiltSmoothing * dt))
    }
  }
}
