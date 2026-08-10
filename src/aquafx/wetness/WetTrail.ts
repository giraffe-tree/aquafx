import * as THREE from 'three'
import type { Updatable } from '../core/WaterEngine'

export interface TrailSpawnOptions {
  /** 初始尺寸（米） */
  size: number
  /** 寿命（秒，即蒸发时间） */
  life: number
  color: THREE.ColorRepresentation
  /** 峰值不透明度（即"变暗度"，明度下降，与饱和度偏移分离控制） */
  opacity: number
  /** 生长速率（多孔材质的洇开扩散，0 = 不扩散） */
  grow?: number
  /** 咖啡环强度 0..1：钉扎接触线处蒸发通量发散，向外的毛细流把溶质/水膜
   *  输运到边缘形成暗环（Deegan et al., *Nature* 389, 1997）。
   *  >0 时径向渐变变为"边缘暗环、核内浅"的双层结构 */
  ring?: number
  /** 边界锐利度 0..1：对应接触角滞后 Δθ——滞后越大三相线钉扎越牢，
   *  干燥前沿越整齐，水痕边界越清晰（0 = 柔和羽化） */
  edge?: number
  /** 湿润饱和度提升 0..1：与变暗（opacity）分离——水膜置换孔隙空气 ⇒
   *  折射率匹配、散射减少 ⇒ 明度降的同时彩度升（Lekner & Dorf, Appl. Opt. 1988） */
  saturation?: number
}

export interface WetTrailOptions {
  /** 非线性蒸发（默认 true）：末段液膜变薄加速消退、边缘先干内缩、噪声破圆；
   *  传 false 恢复旧的线性匀速淡出 */
  edgeDry?: boolean
}

const QUAD = new THREE.PlaneGeometry(1, 1)

/** 贴图缓存：ring/edge 量化后键控，避免无限生成 canvas */
const TEX_CACHE = new Map<string, THREE.CanvasTexture>()

/**
 * 径向渐变贴图：让每块水痕是柔软的圆斑，而不是硬边方块。
 * ring > 0 时改为"边缘暗环、核内浅"的双层渐变（咖啡环：边缘蒸发快 ⇒
 * 水膜/溶质在钉扎线堆积变暗，核内先变薄变浅）。
 */
function discTexture(ring: number, edge: number): THREE.CanvasTexture {
  // 量化为有限档位：ring 5 档 × edge 3 档，最多 15 张 128² 贴图
  const rq = Math.round(THREE.MathUtils.clamp(ring, 0, 1) * 4) / 4
  const eq = Math.round(THREE.MathUtils.clamp(edge, 0, 1) * 2) / 2
  const key = `${rq}:${eq}`
  const cached = TEX_CACHE.get(key)
  if (cached) return cached

  const c = document.createElement('canvas')
  c.width = c.height = 128
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 62)
  // 边界锐利度：滞后大 ⇒ 衰减带外移收窄（钉扎线清晰），但始终保持软过渡
  const falloff = THREE.MathUtils.lerp(0.55, 0.82, eq)
  // 核内不透明度：咖啡环越强调水越多堆积到边缘，核内越浅
  const core = 1 - rq * 0.45
  g.addColorStop(0, `rgba(255,255,255,${core})`)
  g.addColorStop(falloff * 0.8, `rgba(255,255,255,${core})`)
  if (rq > 0) {
    // 暗环峰：紧贴钉扎线内侧（Deegan 1997 的边缘通量发散区）
    g.addColorStop(falloff, `rgba(255,255,255,${Math.min(1, core + rq * 0.5)})`)
    g.addColorStop(Math.min(0.97, falloff + 0.12), `rgba(255,255,255,${0.45 * (1 - rq * 0.4)})`)
  } else {
    g.addColorStop(falloff, 'rgba(255,255,255,0.8)')
  }
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  const tex = new THREE.CanvasTexture(c)
  TEX_CACHE.set(key, tex)
  return tex
}

let NOISE_TEX: THREE.CanvasTexture | null = null
/**
 * 低频斑块 alphaMap：表面粗糙度/表面能的微观起伏 ⇒ 干燥前沿不均匀，
 * 让蒸发过程破开完美圆形（多层软斑块叠乘，只产生柔和浓淡、无硬边）。
 */
function noiseAlphaTexture(): THREE.CanvasTexture {
  if (NOISE_TEX) return NOISE_TEX
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, 128, 128)
  ctx.globalCompositeOperation = 'multiply'
  for (let i = 0; i < 24; i++) {
    const x = 14 + Math.random() * 100
    const y = 14 + Math.random() * 100
    const r = 12 + Math.random() * 26
    // 斑块中心最深处 alpha ≈ 0.55..0.9，边缘平滑回到 1
    const v = Math.round((0.55 + Math.random() * 0.35) * 255)
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, `rgb(${v},${v},${v})`)
    g.addColorStop(1, 'rgb(255,255,255)')
    ctx.fillStyle = g
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }
  ctx.globalCompositeOperation = 'source-over'
  NOISE_TEX = new THREE.CanvasTexture(c)
  return NOISE_TEX
}

/**
 * 水痕贴花池：附着在某一表面（作为其子节点，局部 XY 坐标）。
 * 液滴滑过留痕、多孔材质洇开暗斑、随蒸发淡出——
 * 渲染上对应 wetness mask 驱动的 albedo 变暗。
 * 蒸发模型：非线性——前期近似平台（液膜厚、蒸发通量稳定），末段液膜变薄 +
 * 三相线脱钉 ⇒ 快速消退，且边缘先干内缩（edgeDry，可用噪声打破圆形）。
 */
export class WetTrail implements Updatable {
  readonly group = new THREE.Group()

  private readonly capacity: number
  private readonly edgeDry: boolean
  private readonly items: {
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
    age: number
    life: number
    grow: number
    maxOpacity: number
    size: number
    /** 水平翻转 ±1：配合随机旋转，让共享噪声图在每块贴花上图样不同 */
    flipX: number
  }[] = []
  private readonly pool: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = []
  private zCounter = 0
  private readonly tmpColor = new THREE.Color()
  private readonly hsl = { h: 0, s: 0, l: 0 }

  constructor(capacity = 160, opts: WetTrailOptions = {}) {
    this.capacity = capacity
    this.edgeDry = opts.edgeDry ?? true
  }

  private acquire(): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
    const m = this.pool.pop()
    if (m) {
      m.visible = true
      return m
    }
    return new THREE.Mesh(
      QUAD,
      new THREE.MeshBasicMaterial({
        map: discTexture(0, 0),
        alphaMap: noiseAlphaTexture(),
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    )
  }

  spawn(x: number, y: number, opts: TrailSpawnOptions): void {
    if (this.items.length >= this.capacity) {
      const oldest = this.items.shift()
      if (oldest) this.release(oldest.mesh)
    }
    const mesh = this.acquire()
    // 材质始终带 map/alphaMap，换图只是换纹理引用，不触发重编译
    mesh.material.map = discTexture(opts.ring ?? 0, opts.edge ?? 0)
    if (opts.saturation && opts.saturation > 0) {
      // 变暗与饱和度分离：明度由 opacity（darkening）控制，此处只抬彩度
      this.tmpColor.set(opts.color)
      this.tmpColor.getHSL(this.hsl)
      this.tmpColor.setHSL(
        this.hsl.h,
        THREE.MathUtils.clamp(this.hsl.s + opts.saturation * 0.5, 0, 1),
        this.hsl.l,
      )
      mesh.material.color.copy(this.tmpColor)
    } else {
      mesh.material.color.set(opts.color)
    }
    mesh.material.opacity = 0
    mesh.position.set(x, y, 0.004 + (this.zCounter++ % 48) * 0.0004)
    mesh.rotation.z = Math.random() * Math.PI * 2
    mesh.scale.setScalar(opts.size)
    this.group.add(mesh)
    this.items.push({
      mesh,
      age: 0,
      life: opts.life,
      grow: opts.grow ?? 0,
      maxOpacity: opts.opacity,
      size: opts.size,
      flipX: Math.random() < 0.5 ? -1 : 1,
    })
  }

  private release(mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>): void {
    mesh.visible = false
    this.group.remove(mesh)
    this.pool.push(mesh)
  }

  update(dt: number, _t: number): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i]
      it.age += dt
      if (it.age >= it.life) {
        this.release(it.mesh)
        this.items.splice(i, 1)
        continue
      }
      // 快速润湿 → 平台期 → 非线性蒸发：
      // 末段液膜变薄 + 脱钉 ⇒ 消退加速（类比液滴蒸发 D² 定律的次线性收尾，
      // 用 (1-t)^1.5 的幂次让水痕"最后干得很快"）
      const fadeIn = Math.min(1, it.age * 8)
      const fadeOut = this.edgeDry
        ? Math.pow(1 - THREE.MathUtils.smoothstep(it.age, it.life * 0.5, it.life), 1.5)
        : 1 - THREE.MathUtils.smoothstep(it.age, it.life * 0.55, it.life)
      it.mesh.material.opacity = it.maxOpacity * fadeIn * fadeOut
      let s = it.size * (1 + it.grow * it.age)
      if (this.edgeDry) {
        // 边缘先干：接触线脱钉内缩，半径最多回缩 ~18%；
        // alphaMap 噪声使内缩前沿不成正圆
        s *= 1 - 0.18 * Math.pow(THREE.MathUtils.smoothstep(it.age, it.life * 0.55, it.life), 2)
      }
      it.mesh.scale.set(s * it.flipX, s, 1)
    }
  }

  get activeCount(): number {
    return this.items.length
  }
}
