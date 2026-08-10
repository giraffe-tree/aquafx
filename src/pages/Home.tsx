import { Link } from 'react-router'
import { DEMOS } from '@/demos/registry'

/** 十二种典型水效，按"水的四种性格"分组（物理依据见 docs/AAA水体渲染技术白皮书.md） */
const EFFECT_GROUPS = [
  {
    key: '浪',
    name: '浪 · 波与海',
    note: '给水面以形体',
    items: [
      ['开阔海浪', 'Gerstner 叠加 + 深水色散 ω²=gk'],
      ['白帽泡沫与飞沫', '波陡 Q·k·A→1 的破碎判据'],
      ['交互涟漪', '浅水波动方程 ∂²h/∂t²=c²∇²h'],
      ['漩涡', '强迫涡 / 自由涡液面下凹'],
    ],
  },
  {
    key: '溅',
    name: '溅 · 流与落',
    note: '给流体以聚散',
    items: [
      ['水花飞溅', '弹道粒子 + 容器碰撞约束'],
      ['倒水与容器盛水', '连续性方程 + 体积守恒'],
      ['雨滴落水面', '离散冲击 + 涟漪统计叠加'],
      ['瀑布与急流', '拉伸水缕 + 底部雾化'],
      ['沸腾与蒸汽', '气泡成核上浮 + 气溶胶雾'],
    ],
  },
  {
    key: '光',
    name: '光 · 折与吸',
    note: '给水下以呼吸',
    items: [
      ['焦散亮网', '折射聚焦的程序化近似'],
      ['水下氛围', 'Beer–Lambert 吸收 + 光柱'],
    ],
  },
  {
    key: '触',
    name: '触 · 润与附',
    note: '给接触以分寸',
    items: [['湿润与粘连', '杨氏接触角 × 毛细吸收']],
  },
] as const

const MATERIALS = [
  ['玻璃', 'θ≈25°', '亲水铺展，缓滑留长痕'],
  ['抛光金属', 'θ≈75°', '扁半球，快速滚落'],
  ['石材', '多孔', '毛细吸收，洇开变深'],
  ['布料', '渗透', '立即洇成晕圈'],
  ['荷叶', 'θ>150°', '超疏水滚珠，不留痕'],
  ['皮肤', 'θ≈80°', '中性偏疏，半球中速'],
] as const

export default function Home() {
  // 全局序号 01–12，跨分组连续编号
  let effectIndex = 0

  return (
    <div className="caustics-bg min-h-screen bg-[#04121a] text-slate-100">
      {/* 顶部细导航 */}
      <nav className="fixed inset-x-0 top-0 z-40 border-b border-white/5 bg-[#04121a]/70 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <a href="#top" className="flex items-baseline gap-2">
            <span className="font-display text-lg font-bold tracking-wide text-teal-100">AquaFX</span>
            <span className="text-xs tracking-[0.4em] text-teal-300/70">澜动</span>
          </a>
          <div className="flex items-center gap-6 text-xs text-slate-400">
            <a href="#demos" className="transition hover:text-teal-200">演示</a>
            <a href="#effects" className="transition hover:text-teal-200">水效</a>
            <a href="#materials" className="transition hover:text-teal-200">材质</a>
            <a href="#quickstart" className="hidden transition hover:text-teal-200 sm:inline">上手</a>
          </div>
        </div>
      </nav>

      {/* Hero */}
      <header id="top" className="relative overflow-hidden">
        {/* 深海光晕 */}
        <div className="aqua-glow animate-drift absolute -top-32 left-1/2 h-[560px] w-[860px] -translate-x-1/2" />
        <div className="aqua-glow absolute -left-40 top-1/3 h-[420px] w-[420px] opacity-70" />
        <div className="aqua-glow absolute -right-40 bottom-0 h-[420px] w-[420px] opacity-60" />

        {/* 竖排侧饰 */}
        <p className="text-vertical absolute right-8 top-32 hidden select-none font-display text-sm text-teal-200/30 lg:block">
          水无常形 · 因器而成
        </p>

        <div className="relative mx-auto max-w-6xl px-6 pb-28 pt-40 text-center md:pt-48">
          <p className="text-xs font-medium tracking-[0.5em] text-teal-300/80">
            AQUAFX · 澜 动
          </p>
          <h1 className="animate-tide mx-auto mt-8 max-w-4xl bg-gradient-to-br from-teal-50 via-cyan-200 to-emerald-400 bg-clip-text font-display text-6xl font-black leading-[1.15] tracking-tight text-transparent md:text-8xl">
            把一片海
            <br />
            装进浏览器
          </h1>
          <p className="font-display mt-6 text-lg italic text-cyan-100/60 md:text-xl">
            Real-time water, rendered with physical honesty.
          </p>
          <p className="mx-auto mt-8 max-w-2xl leading-loose text-slate-300/85">
            真实感 Web 水体渲染框架：把 3A 游戏的波浪、水花、倒水与湿润材质带进浏览器。
            TypeScript + Three.js，零原生依赖，任何
            <code className="mx-1 rounded bg-white/10 px-1.5 py-0.5 text-teal-200">&lt;canvas&gt;</code>
            皆可使用。
          </p>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-3 text-xs text-slate-400">
            {['深水色散 ω²=gk', '杨氏接触角方程', '连续性方程', 'Fresnel · Beer–Lambert'].map((t) => (
              <span
                key={t}
                className="glass-panel rounded-full px-3.5 py-1.5 transition hover:border-teal-300/40 hover:text-teal-100"
              >
                {t}
              </span>
            ))}
          </div>
          <div className="mt-14">
            <a
              href="#demos"
              className="group inline-flex items-center gap-2 rounded-full border border-teal-300/30 bg-teal-400/10 px-7 py-3 text-sm font-medium text-teal-100 transition hover:border-teal-200/60 hover:bg-teal-300/20"
            >
              潜入演示
              <span className="transition-transform duration-300 group-hover:translate-y-0.5">↓</span>
            </a>
          </div>
        </div>

        {/* 海面分割线 */}
        <div className="relative h-px bg-gradient-to-r from-transparent via-teal-300/40 to-transparent" />
      </header>

      <main className="mx-auto max-w-6xl space-y-32 px-6 py-24">
        {/* 十二种水效 · 四种性格 */}
        <section id="effects" className="scroll-mt-24">
          <p className="text-xs tracking-[0.4em] text-teal-300/60">TWELVE WATERS</p>
          <h2 className="font-display mt-3 text-3xl font-bold text-teal-50 md:text-4xl">
            十二种水效，四种性格
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-400">
            每一种效果背后都有可查的物理依据与 3A 实时近似，详见
            <code className="ml-1 rounded bg-white/10 px-1.5 py-0.5 text-teal-200">docs/AAA水体渲染技术白皮书.md</code>
          </p>

          <div className="mt-12 space-y-14">
            {EFFECT_GROUPS.map((g) => (
              <div key={g.key} className="grid gap-6 md:grid-cols-[180px_1fr]">
                {/* 分组题字 */}
                <div className="flex items-start gap-4 md:flex-col md:gap-2">
                  <span className="font-display bg-gradient-to-b from-teal-200 to-emerald-500 bg-clip-text text-6xl font-black leading-none text-transparent md:text-7xl">
                    {g.key}
                  </span>
                  <div>
                    <p className="mt-1 text-sm font-medium text-teal-100/90">{g.name}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{g.note}</p>
                  </div>
                </div>
                {/* 组内卡片 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {g.items.map(([name, physics]) => {
                    effectIndex += 1
                    return (
                      <div key={name} className="glass-panel water-card rounded-xl p-4">
                        <p className="font-display text-xs italic text-teal-300/60">
                          {String(effectIndex).padStart(2, '0')}
                        </p>
                        <p className="mt-1.5 font-medium text-teal-50">{name}</p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-400">{physics}</p>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 演示 */}
        <section id="demos" className="scroll-mt-24">
          <p className="text-xs tracking-[0.4em] text-teal-300/60">LIVE DEMOS</p>
          <h2 className="font-display mt-3 text-3xl font-bold text-teal-50 md:text-4xl">
            实时演示
          </h2>
          <p className="mt-3 text-sm text-slate-400">
            全部实时渲染 —— 拖动旋转，滚轮缩放，水就在指尖。
          </p>

          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {DEMOS.map((d) => (
              <Link
                key={d.id}
                to={`/demo/${d.id}`}
                className="glass-panel water-card group rounded-2xl p-5"
              >
                {/* 渐变缩略图占位：渐变 + 焦散纹理 + 底部标题 */}
                <div
                  className={`caustics-bg relative mb-5 flex h-36 items-end overflow-hidden rounded-xl bg-gradient-to-br ${d.accent} p-4`}
                >
                  <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-white/10" />
                  <span className="font-display relative text-2xl font-bold text-white drop-shadow-lg transition-transform duration-500 group-hover:-translate-y-1">
                    {d.title}
                  </span>
                </div>
                <p className="text-xs tracking-wide text-teal-300/80">{d.subtitle}</p>
                <p className="mt-2 text-sm leading-relaxed text-slate-300/85">{d.description}</p>
                <p className="mt-5 inline-flex items-center gap-1.5 text-xs font-medium text-teal-200/70 transition group-hover:gap-2.5 group-hover:text-teal-100">
                  进入演示 <span aria-hidden>→</span>
                </p>
              </Link>
            ))}
          </div>
        </section>

        {/* 材质速查 */}
        <section id="materials" className="scroll-mt-24">
          <p className="text-xs tracking-[0.4em] text-teal-300/60">WETTING</p>
          <h2 className="font-display mt-3 text-3xl font-bold text-teal-50 md:text-4xl">
            水与材质的分寸
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-400">
            由表面能（接触角）与毛细吸收决定，框架内置为
            <code className="mx-1 rounded bg-white/10 px-1.5 py-0.5 text-teal-200">WettingProfile</code>。
          </p>

          <div className="glass-panel mt-10 overflow-hidden rounded-2xl">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-teal-200/15 bg-white/[0.04] text-xs tracking-wider text-teal-200/80">
                  <th className="px-5 py-3.5 font-medium">材质</th>
                  <th className="px-5 py-3.5 font-medium">接触角</th>
                  <th className="px-5 py-3.5 font-medium">表现</th>
                </tr>
              </thead>
              <tbody>
                {MATERIALS.map(([m, angle, behavior]) => (
                  <tr key={m} className="border-t border-white/5 transition hover:bg-teal-300/[0.04]">
                    <td className="px-5 py-3 font-medium text-slate-100">{m}</td>
                    <td className="font-display px-5 py-3 italic text-teal-300/90">{angle}</td>
                    <td className="px-5 py-3 text-slate-400">{behavior}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 快速上手 */}
        <section id="quickstart" className="scroll-mt-24">
          <p className="text-xs tracking-[0.4em] text-teal-300/60">QUICKSTART</p>
          <h2 className="font-display mt-3 text-3xl font-bold text-teal-50 md:text-4xl">
            三十秒，让水流动
          </h2>

          <div className="glass-panel mt-10 overflow-hidden rounded-2xl">
            <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-400/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-yellow-400/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-green-400/70" />
              <span className="ml-3 text-xs text-slate-500">your-page.ts</span>
            </div>
            <pre className="overflow-x-auto p-5 text-[13px] leading-relaxed text-slate-300">
{`import { WaterEngine, OceanSurface, GerstnerSampler, BuoyancyBody } from './aquafx'

const engine = new WaterEngine(canvas)
const ocean  = new OceanSurface({ size: 400, segments: 256, waves: [...] })
engine.add(ocean).addUpdatable(ocean)

// CPU 与 GPU 同一组 Gerstner 公式 ⇒ 船跟着"看到的浪"浮沉
engine.addUpdatable(new BuoyancyBody(ship, new GerstnerSampler(ocean.waves)))

engine.start()`}
            </pre>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            框架源码位于
            <code className="mx-1 rounded bg-white/10 px-1.5 py-0.5 text-teal-200">src/aquafx/</code>，
            按 核心 / 波浪 / 材质 / 粒子 / 物理 / 湿润 六域分层，可整体拷贝进任何 Web 项目。
          </p>
        </section>
      </main>

      <footer className="relative border-t border-white/5">
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/30 to-transparent" />
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-3 px-6 py-12 text-center">
          <p className="font-display text-lg italic text-teal-100/50">still waters, rendered deep</p>
          <p className="text-xs text-slate-500">
            AquaFX 澜动 · 3A 级水体渲染技术白皮书 + TypeScript 框架 + 真实感演示
          </p>
        </div>
      </footer>
    </div>
  )
}
