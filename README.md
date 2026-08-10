# AquaFX 澜动 · 真实感 Web 水体渲染框架

把 3A 游戏的水体技术带进浏览器：物理可信的波浪、水花、倒水与湿润材质。
TypeScript + Three.js，零原生依赖，任何 `<canvas>` 皆可使用。

## 快速开始

```bash
npm install
npm run dev        # 演示中心 http://localhost:3000
```

- `/` —— 演示中心（框架介绍 + 12 种水效 + 材质速查表）
- `/demo/ocean` —— 真实海洋（Gerstner 群波、白帽泡沫、浪尖飞沫、浮标浮沉、礁石水线湿润带）
- `/demo/pour` —— 倒水入杯（物理变细水柱、水花飞溅、液面上升、涟漪环、泡沫环、上浮气泡）
- `/demo/materials` —— 水×材质（玻璃/金属/石材/荷叶四板对比：接触角、成珠、粘连、洇开变暗）

## 在你的页面中使用

```ts
import { WaterEngine, OceanSurface, GerstnerSampler, BuoyancyBody } from './aquafx'

const engine = new WaterEngine(canvas)
const ocean = new OceanSurface({ size: 400, segments: 256, waves: [...] })
engine.add(ocean).addUpdatable(ocean)
engine.addUpdatable(new BuoyancyBody(ship, new GerstnerSampler(ocean.waves)))
engine.start()
```

框架源码位于 `src/aquafx/`，按六域分层，可整体拷贝进任何 Web 项目：
`core`（引擎/天空）· `waves`（Gerstner 波 GLSL+CPU 同公式）· `materials`（海洋 shader/共享 GLSL）·
`surfaces`（水面实体）· `particles`（弹道水花）· `stream`（倒流水柱）· `physics`（浮力）· `wetness`（湿润材质）。

## 目录结构

```
aquafx/
├── docs/AAA水体渲染技术白皮书.md   # 3A 水体渲染技术文档（物理原理 + 12 种水效 + 材质交互）
├── skills/aquafx-water/SKILL.md    # 框架使用技能（给 AI 代理的操作手册）
├── src/aquafx/                     # ★ 框架本体（可独立发布的库）
├── src/demos/                      # 三个真实感 demo 场景
└── src/pages/                      # 演示中心首页 + demo 容器页
```

## 物理依据

- 深水色散 `ω²=gk`：波速由波长推导（长波快、短波慢）
- Gerstner 波：波峰尖、波谷宽；雅可比破碎判据（`J<0` 波面折叠）+ Σq² 波陡钳制保证任意相位下波面不折叠，泡沫/飞沫按 `breaking()` 破碎概率触发
- Schlick Fresnel（F₀=0.02）/ Beer–Lambert 吸收 / 浪峰 SSS 背光：水的颜色与"翡翠浪"透光
- GGX 双瓣高光（锐利太阳闪 + 宽环境闪）+ 波光 glitter、泡沫残留拖尾
- 大气天空：Rayleigh 幂次梯度 + Mie（Henyey–Greenstein）前向散射光晕 + 太阳圆盘 + 程序化云层
- 连续性方程 `r∝√(v₀/v)`：倒水下落自动变细；Plateau–Rayleigh 失稳（λ≈9.02r）起珠并断裂成滴
- 弹道水花 + 粒径阻力（二次/斯托克斯）+ 出射湍流扰动；mist 雾化发射
- 杨氏接触角方程：液滴球冠形态/滑速/留痕由材质表面能决定；Furmidge 钉扎判据（小滴钉住、大滴滑）、扩散蒸发 `dr/dt=−k/r`、咖啡环（Deegan 1997）与湿润变暗（Lekner & Dorf）
- 多点浮力弹簧-阻尼力矩模型：浮沉 + 横摇/纵摇 + 随浪漂移，CPU 与 GPU 同公式采样

详见 `docs/AAA水体渲染技术白皮书.md`。
