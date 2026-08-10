import type { DemoHandle } from './types'
import { createOceanScene } from './ocean/OceanScene'
import { createPourScene } from './pour/PourScene'
import { createMaterialsScene } from './materials/MaterialsScene'

export interface DemoInfo {
  id: string
  title: string
  subtitle: string
  description: string
  /** 演示中可观察到的技术点 */
  points: string[]
  /** 卡片渐变（tailwind 类） */
  accent: string
  create: (canvas: HTMLCanvasElement) => DemoHandle
}

export const DEMOS: DemoInfo[] = [
  {
    id: 'ocean',
    title: '真实海洋',
    subtitle: 'Gerstner 群波 · 白帽泡沫 · 浪尖飞沫',
    description: '开阔海面：六种波长叠加，波速由深水色散 ω²=gk 推导；逆光波峰透出翡翠绿，浮标与礁石随浪起伏。',
    points: [
      'Gerstner 波叠加：波峰尖、波谷宽的真实浪形',
      '波陡破碎判据 → 白帽泡沫与浪尖飞沫粒子',
      'Fresnel 反射 / SSS 翡翠透光 / 太阳闪光',
      'CPU 同公式采样：浮标浮沉与看到的浪严格一致',
      '礁石水线湿润带（albedo 变暗）',
      '岸线泡沫环 + 浮标尾迹泡沫（HDRP/Crest 思路）',
    ],
    accent: 'from-cyan-500 to-blue-700',
    create: createOceanScene,
  },
  {
    id: 'pour',
    title: '倒水入杯',
    subtitle: '物理变细水柱 · 水花飞溅 · 液面上升',
    description: '水壶倾倒：水柱按连续性方程上粗下细，冲击点水花受杯壁约束反弹，液面升起伴随涟漪、泡沫环与上浮气泡。',
    points: [
      '连续性方程 r∝√(v₀/v)：水柱下落自动变细',
      '弹道水花：杯壁碰撞、液面反弹',
      '体积守恒：液面匀速上升 + 晃动（sloshing）',
      '冲击涟漪环 / 扩散泡沫环 / 成核气泡上浮',
      '玻璃杯 PBR 透射（transmission）',
    ],
    accent: 'from-sky-400 to-indigo-600',
    create: createPourScene,
  },
  {
    id: 'materials',
    title: '水 × 材质',
    subtitle: '接触角 · 成珠 · 粘连 · 湿润变暗',
    description: '同一场雨落在四块斜板上：玻璃留长水痕、金属快速滚落、石材洇开变深、荷叶滚珠不留痕——全部由接触角等物理参数驱动。',
    points: [
      '杨氏方程接触角 θ → 液滴球冠形态',
      '亲水玻璃：扁滴缓滑、明显水痕',
      '多孔石材：毛细吸收、洇开变深、缓慢蒸发',
      '超疏水荷叶：近完美滚珠、一滑而光',
      '湿润 = albedo 变暗 + roughness 下降',
    ],
    accent: 'from-teal-400 to-emerald-600',
    create: createMaterialsScene,
  },
]

export function getDemo(id: string | undefined): DemoInfo | undefined {
  return DEMOS.find((d) => d.id === id)
}
