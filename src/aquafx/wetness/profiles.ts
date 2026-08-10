/**
 * 湿润材质档案：水在不同材质上的表现由表面能决定。
 * 接触角 θ 依据杨氏方程（Young, *An Essay on the Cohesion of Fluids*, 1805）：
 *   γ_sv = γ_sl + γ_lv·cosθ
 * 即固-气界面能 = 固-液界面能 + 液-气界面能×cosθ，θ 是液滴在三相接触线处的平衡角。
 * 参数均为物理可解释量，直接驱动 DropletSystem 的形态/运动与 WetTrail 的留痕。
 */
export interface WettingProfile {
  /** 显示名 */
  label: string
  /** 接触角 θ（度，杨氏方程平衡角）：<90° 亲水铺展，>90° 疏水成珠，>150° 超疏水滚珠 */
  contactAngle: number
  /** 成珠度 0..1：决定液滴球冠的高径比（0 摊成膜，1 近完美球） */
  beading: number
  /** 相对滑速（接触角滞后的倒数）：亲水慢、疏水快 */
  slideSpeed: number
  /** 毛细吸收率 0..1：多孔材质把水"吸进去"（液滴收缩、表面洇开变深） */
  absorbency: number
  /** 湿润变暗度 0..1：水膜置换孔隙中的空气 ⇒ 折射率匹配、多次散射减少 ⇒
   *  "湿了颜色变深"（Lekner & Dorf, *Why some things are darker when wet*, Appl. Opt. 1988） */
  darkening: number
  /** 水痕寿命（秒，蒸发时间）；0 = 不留痕 */
  trailDecay: number
  /** 是否形成扩散暗斑（多孔材质的洇开），false = 细线水痕 */
  blotch: boolean
  /** 蒸发速率倍率（1 = 基准薄膜蒸发）：铺展越开、液膜越薄蒸发越快；
   *  多孔材质的水转入孔隙内部，回蒸发慢（<1）；温热表面（皮肤）>1 */
  evaporationRate?: number
  /** 咖啡环/边缘聚集强度 0..1：接触线钉扎时边缘蒸发通量发散，
   *  向外的毛细流把溶质/水膜输运到边缘形成暗环（Deegan et al., *Nature* 389, 1997；
   *  Marangoni 回流可调制该效应，Hu & Larson 2006）。
   *  滞后大、粗糙、多孔 ⇒ 钉扎牢、环明显；超疏水无钉扎 ⇒ 0 */
  marangoni?: number
  /** 接触角滞后 Δθ = θ_前进 − θ_后退（度，Johnson & Dettre 1964 粗糙表面润湿研究）：
   *  决定三相线钉扎强弱，进而决定留痕边界的锐利度（滞后大 ⇒ 边界清晰）与液滴启动难易 */
  hysteresis?: number
  /** 湿润饱和度偏移 0..1：与 darkening 分离控制——同一折射率匹配机理下，
   *  散射光减少使明度下降的同时彩度相对上升（深色石材/布料最明显，Lekner & Dorf 1988） */
  saturationShift?: number
}

export type WettingKey = 'glass' | 'metal' | 'stone' | 'fabric' | 'lotus' | 'skin'

export const WETTING_PROFILES: Record<WettingKey, WettingProfile> = {
  /** 玻璃 θ≈25°：亲水，铺展成扁滴，缓慢断续下滑，留明显长水痕；
   *  薄膜+大铺展面 ⇒ 蒸发略快；洁净玻璃滞后小（Δθ≈15°），痕界中等清晰 */
  glass: {
    label: '玻璃（亲水）',
    contactAngle: 25,
    beading: 0.3,
    slideSpeed: 0.16,
    absorbency: 0,
    darkening: 0.15,
    trailDecay: 14,
    blotch: false,
    evaporationRate: 1.2,
    marangoni: 0.6,
    hysteresis: 15,
    saturationShift: 0.15,
  },
  /** 抛光金属 θ≈75°：中性，扁半球，快速滚落，细短痕；表面光洁 ⇒ 滞后最小（Δθ≈10°） */
  metal: {
    label: '抛光金属（中性）',
    contactAngle: 75,
    beading: 0.55,
    slideSpeed: 0.75,
    absorbency: 0,
    darkening: 0.1,
    trailDecay: 4,
    blotch: false,
    evaporationRate: 1.0,
    marangoni: 0.35,
    hysteresis: 10,
    saturationShift: 0.1,
  },
  /** 多孔石材：亲水 + 毛细吸收，液滴摊开渗入，表面洇开变深；
   *  粗糙多孔 ⇒ 钉扎牢（Δθ≈35°）、咖啡环明显；水入孔隙回蒸发慢 */
  stone: {
    label: '石材（多孔吸收）',
    contactAngle: 55,
    beading: 0.18,
    slideSpeed: 0.02,
    absorbency: 0.85,
    darkening: 0.42,
    trailDecay: 20,
    blotch: true,
    evaporationRate: 0.6,
    marangoni: 0.7,
    hysteresis: 35,
    saturationShift: 0.35,
  },
  /** 布料：强毛细，几乎立即渗透成晕圈；纤维芯吸把溶质带到洇圈外缘 ⇒ 环最强；
   *  孔隙储水深 ⇒ 回蒸发最慢；湿布"颜色又深又艳" ⇒ 饱和度偏移最大 */
  fabric: {
    label: '布料（渗透）',
    contactAngle: 80,
    beading: 0.1,
    slideSpeed: 0,
    absorbency: 1,
    darkening: 0.5,
    trailDecay: 30,
    blotch: true,
    evaporationRate: 0.5,
    marangoni: 0.8,
    hysteresis: 40,
    saturationShift: 0.4,
  },
  /** 荷叶 θ>150°：超疏水（微纳复合结构+蜡质），近完美球，一滑而光、不留痕；
   *  Cassie-Baxter 态几乎无钉扎 ⇒ 滞后极小（Δθ≈5°），自清洁无咖啡环 */
  lotus: {
    label: '荷叶（超疏水）',
    contactAngle: 155,
    beading: 0.98,
    slideSpeed: 1.6,
    absorbency: 0,
    darkening: 0,
    trailDecay: 0,
    blotch: false,
    evaporationRate: 0.8,
    marangoni: 0,
    hysteresis: 5,
    saturationShift: 0,
  },
  /** 皮肤 θ≈80°：中性偏疏，半球，中速；皮温（≈33°C）加速蒸发；
   *  纹理粗糙度带来中等滞后（Δθ≈20°） */
  skin: {
    label: '皮肤（中性偏疏）',
    contactAngle: 80,
    beading: 0.6,
    slideSpeed: 0.4,
    absorbency: 0.05,
    darkening: 0.08,
    trailDecay: 8,
    blotch: false,
    evaporationRate: 1.4,
    marangoni: 0.3,
    hysteresis: 20,
    saturationShift: 0.2,
  },
}
