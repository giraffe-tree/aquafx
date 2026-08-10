# Unity 水体方案拆解 · 参考清单 · AquaFX 持续优化路线

> 本文回答三个问题：**Unity 是怎么做水的**、**有哪些值得研读的参考**、**AquaFX（澜动）接下来怎么持续优化**。
> 写作时点：2026-08。Unity 各版本功能以官方手册为准，本文标注的是功能首次出现的代际而非精确小版本号。

---

## 1. Unity 水体全景：三条渲染管线，三种命运

Unity 没有"一个统一的水"。水体能力完全取决于你站在哪条渲染管线上：

| 管线 | 内置水体 | 现状 |
|---|---|---|
| Built-in（内置管线） | Standard Assets 里的 `Water` / `Water4`（FX/Water 着色器） | 遗产级。折射+反射 rendertexture 双摄象机方案，移动端基本不可用，官方已停止维护 |
| URP（通用管线） | **没有内置水体** | 官方只给了示例工程 BoatAttack，实战靠第三方插件（AQUAS、Stylized Water 2、KWS…） |
| HDRP（高清管线） | **内置 Water System**（Unity 2022 LTS 代际正式落地） | 3A 级。仿真频段 + 泡沫 + 焦散 + 水下，全部官方维护 |

所以"Unity 怎么做水"的真正答案是：**HDRP 看内置 Water System，URP 看 Crest/BoatAttack/插件生态**。下面逐个拆。

---

## 2. HDRP Water System：官方 3A 水体长什么样

HDRP 的 Water System 是目前 Unity 体系内最完整的水体框架，它的参数体系就是一张"3A 水体该考虑哪些维度"的检查表。

### 2.1 三种水体类型

| Surface Type | 形状 | 典型用途 |
|---|---|---|
| **Ocean / Sea / Lake** | 无限平面（跟着相机走的网格） | 开阔海面 |
| **River** | 沿样条线（Spline）挤出的条带，有流向 | 河流 |
| **Pool** | 闭合样条线围成的有界区域 | 泳池、池塘 |

**AquaFX 对照**：我们的 `OceanSurface` 对应第一种；River 的"沿样条线 + 流向贴图"思路，正好对应我们白皮书里枚举的第 8 种效果（河流/溪流的流向扰动），是未来 `RiverSurface` 的直接蓝本。

### 2.2 仿真频段（Simulation Bands）—— 多尺度波叠加

HDRP 把海浪拆成**多个频段分别做频谱仿真**再相加：

- **Swell（涌浪）**：两个独立频段，大波长、主导形体，参数是振幅/波长/方向；
- **Ripples（碎波）**：第三个频段，小波长细节，可单独用 Distance Fade 远处淡出；
- **Agitation（扰动，新版本）**：局部风扰碎波。

这与 AquaFX 的 `GerstnerWaveSpec[]` 数组同构——我们用 6 组不同波长/波陡的 Gerstner 波叠加，哲学完全一致：**"真实海洋 = 多个尺度的波叠加，而不是一个波调得很复杂"**。HDRP 用频谱（FFT 家族）合成，我们用解析 Gerstner，殊途同归（频谱更真实、解析波更便宜且天然支持 CPU 同公式采样）。

### 2.3 泡沫（Foam）参数体系

HDRP 泡沫的可调参数非常值得抄：

- **Simulation Foam**：由仿真波自动产生，`Amount` 控制总量、`Smoothness` 控制**泡沫寿命/拖尾**（值越大泡沫消散越慢、拖尾越长）、`Wind Speed Dimmer` 让低风速时泡沫减少；
- **Surface Foam**：手工铺的泡沫贴图，用于岸线、礁石周围；
- **Deformer**（新版）：可以在水面上压出局部变形并配合泡沫，用于船体排开水面。

**AquaFX 对照**：我们目前只有"波峰因子判据"的仿真泡沫（对应 Simulation Foam），**岸线泡沫环**就是 Surface Foam 的思路——本次优化已把它做进海洋 demo（见 §6）。Smoothness 的"拖尾寿命"概念对应粒子系统的 `life` 参数。

### 2.4 散射与透光：把 SSS 拆成五项

HDRP 把水体散射细分得非常专业：

- **Ambient / Height / Displacement / Direct light body scattering**：不同来源光进入水体的散射；
- **Direct light tip scattering**：**掠射角下波尖透光**——太阳低角度时，浪花尖端透出翠绿色光。

这正是 AquaFX `OceanMaterial` 里 `sssColor`（翡翠透光）项的出处：逆光方向、波峰越高透光越强。我们目前是单项近似，后续可按这五细分拆。

### 2.5 焦散与水下

- **Caustics**：可选绑定某个仿真频段，用 `Virtual Plane Distance` 投影到水底——即"焦散贴花"思想；
- **Underwater**：体积雾 + 吸收系数（`absorptionDistance`，光在水中传播多远被吸收到 1/e）+ 水下折射扰动。

**AquaFX 对照**：`CAUSTIC_GLSL` 已有双噪声相乘的焦散近似（白皮书效果 #7），但还没接到水底物体上；`absorptionDistance` 就是我们 `deepColor/shallowColor` 按水深插值的物理解释（Beer-Lambert 定律）。

### 2.6 HDRP 已知局限（官方承认的）

- 不支持碎浪拍岸（breaking waves）、侧视水体（如水族馆玻璃缸侧壁）；
- 不能在水面上"开洞"（船舱进水、井中水面）；
- 泡沫与焦散是单色的；
- 没有真浮力物理，只提供 `WaterSurface` 脚本 API 的**高度查询**，浮力自己算。

**AquaFX 对照**：我们用 `GerstnerSampler` CPU 同公式采样 + `BuoyancyBody` 做了浮力，这一条已经走在 HDRP 内置能力前面（Crest 也是同样思路）。

---

## 3. Crest：最值得精读的开源海洋架构

[Crest](https://github.com/wave-harmonic/crest)（wave-harmonic/crest）是 Unity 海洋的事实标准之一，架构极具参考价值（Crest 5 起支持 Unity 6，核心架构多年未变）。

### 3.1 LOD Clipmap 瓦片系统

海面不是一张大网格，而是**以相机为中心的同心 LOD 瓦片环**：近处网格密、远处网格稀，配合 `ShiftingOrigin`（相机走远了就把整个世界平移回来）解决浮点精度。

> AquaFX 目前是单张 288 段均匀网格。**Clipmap LOD 是性价比最高的大优化**：同样顶点预算下，近处细节可以提升 4 倍。

### 3.2 双波形引擎可切换

- **FFT 频谱**：更真实，含随机相位，可吹出"海的感觉"；
- **Gerstner**：更便宜、可精确查询、美术可控；
- 创作工具是"**equalizer（均衡器）**"式界面：像调音台一样推每个波长的能量。

这印证了我们白皮书的判断：Gerstner 与 FFT 不是替代关系而是**预算与真实感的连续谱**。AquaFX 的 `GerstnerWaveSpec` 就是手工均衡器。

### 3.3 动态波纹模拟（Dynamic Wave Sim）

Crest 有一个独立的 ripple simulation：一张 ping-pong 的模拟纹理，船、落水物体向里**注入扰动**，向外传播成涟漪——船尾迹、螺旋桨浪都从这里来。泡沫、法线细节也有类似的"输入注入"系统（mesh / trail / line / particle 四种注入器）。

> AquaFX 目前浪尖飞沫是"只出不进"的粒子。**下一步可做的是 2D 高度场 ping-pong 注入**（白皮书效果 #4 的真实版）：WebGL2 的浮点 rendertarget 完全支持，成本比 Crest 在 Unity 里做更低（没有跨引擎抽象税）。

### 3.4 查询系统与浮力

Crest 把"水面多高"做成**异步 GPU 回读 / CPU 解析近似**两档查询，供浮力物理消费。与 AquaFX `GerstnerSampler` + `BuoyancyBody` 完全同构，但 Crest 多一个异步回读路径（GPU 波形真值，延迟一帧）。

### 3.5 其他值得抄的细节

- **岸线泡沫**：泡沫贴图按水深（岸距）程序化生成；
- **Underwater meniscus**：水下视角的"吃水线"弯月面分界线；
- **Flow 流场**：全局/局部流向贴图，驱动泡沫与细节法线平流；
- **浅水衰减**：波高按水深自动压低、波长变短（shoaling，白皮书 §物理部分已讲原理）。

---

## 4. URP 现实：BoatAttack 与插件生态

### 4.1 BoatAttack（官方 URP 示例）

[Unity-Technologies/BoatAttack](https://github.com/Unity-Technologies/BoatAttack) 是 Unity 官方的小艇竞速示例，水体方案非常"实战派"：

- Gerstner 波叠加的水面（与 AquaFX 同源）；
- **船体交互不做真流体**，而是在船周围局部叠加几道 Gerstner 波（数量有硬上限）；
- 浪花 = 粒子系统 + 一张 `WaterFxMap`（把粒子轰过的区域混进法线贴图，让水面"看起来被搅动过"）。

> 这正是 AquaFX demo2 倒水花 + demo3 涟漪粒子的思想来源，也验证了我们"弹道粒子以假乱真"路线的行业正统性。

### 4.2 主流商业插件速览

| 插件 | 管线 | 特点 |
|---|---|---|
| **AQUAS Water/River** | Built-in/URP | 轻量、移动端友好、浅水网格水 |
| **Stylized Water 2/3** | URP | 风格化水的标杆，泡沫边缘、色相分层极其丰富 |
| **KWS Water System** | URP/HDRP | 写实向，FFT、焦散、 volumetric 水下 |
| **Oceanology** | 全管线 | 大型开放海洋，浮力、船尾迹完整 |
| **R.A.M.（River Auto Material）** | 全管线 | 样条线河流/瀑布/湖，河流场景标配 |

---

## 5. Unity 系游戏的水体案例

这些游戏都是 Unity 做的，水体口碑极佳，值得截图逐帧拆解：

- **Subnautica（深海迷航）**：水面 + 水下体积光 + 海面浪花。它的"海面从水下往上看"的银亮镜面（全反射）是最常被引用的镜头；
- **Raft（木筏求生）**：风格化 Gerstner 海，浪尖泡沫节奏感极佳，证明"波不用真，节奏对就真"；
- **Stranded Deep（荒岛求生）**：Crest 的早期实战用户之一，岛礁岸线泡沫 + 浅滩色带是教科书级参考。

（注意：常被拿来举例的 Sea of Thieves 是 Rare 自研引擎，不是 Unity，别在 Unity 语境里引用它。）

---

## 6. AquaFX 对照表与持续优化路线

### 6.1 已经对齐的（AquaFX 现状）

| HDRP / Crest 特性 | AquaFX 对应 | 状态 |
|---|---|---|
| 多频段波叠加（Swell+Ripples） | `GerstnerWaveSpec[]` 六波叠加 | ✅ |
| 波高/流速 CPU 查询（浮力） | `GerstnerSampler` + `BuoyancyBody` | ✅ 且 HDRP 内置都没有浮力 |
| Tip scattering（波尖透光） | `sssColor` 逆光翡翠项 | ✅ 单项近似 |
| Simulation Foam（波峰泡沫判据） | crest 因子泡沫 + 浪尖飞沫粒子 | ✅ |
| 岸边湿润带 | 礁石水线 `wet` 渐变着色 | ✅ |
| 弹道水花（BoatAttack 同款思路） | `SplashParticles` + 容器约束 | ✅ |
| 材质湿润档案（接触角） | `WETTING_PROFILES` 杨氏方程 | ✅ Unity 全系都没有的概念 |

### 6.2 本轮已落地的优化（2026-08-10）

| 优化 | 借鉴来源 | 实现 |
|---|---|---|
| **礁石岸线泡沫环** | HDRP Surface Foam / Crest 岸线泡沫 | `ShoreFoamRing`：环形几何 + fbm 噪声 alpha + 缓慢旋转脉动，水线处自发光泡沫 |
| **浮标尾迹泡沫流** | Crest 输入注入系统（简化版） | `WakeEmitter`：跟随浮体位置持续产低速率白色泡沫粒子，水面漂浮消散 |

### 6.3 后续路线（按性价比排序）

1. **2D 高度场 ping-pong 涟漪注入**（Crest ripple sim 思想）：倒水/物体落水点向模拟纹理注入扰动，得到真正会传播的涟漪，替代现在的"粒子纯视觉"。WebGL2 float RT 直接支持，预计一个 `RippleSim` 类 + 水面材质读一张高度图。
2. **焦散贴花**（HDRP Virtual Plane 思想）：把 `CAUSTIC_GLSL` 投到容器底/海底物体上，demo2 玻璃杯底收益最大。
3. **Clipmap LOD 网格**（Crest）：相机中心 LOD 环，`OceanSurface` 加一个 `lodRings` 选项，近处细节 ×4。
4. **RiverSurface**（HDRP River / R.A.M. 思想）：样条线挤出 + 流向 UV 平流，覆盖白皮书效果 #8。
5. **水下 meniscus 与银亮仰视面**（Subnautica 镜头）：`UnderwaterView` 后处理 + 全反射上半球。
6. **泡沫拖尾寿命**（HDRP Foam Smoothness）：波峰泡沫改为"生成后按寿命衰减的贴片"，而非即时判据，浪破碎后白色拖尾更持久。
7. **浅水 shoaling 衰减**：岸线附近波高压低、波长变短，配合岸线泡沫让"靠近岸"这件事可读。

### 6.4 为什么暂不做什么（明确取舍）

- **不做真 FFT 频谱**：Web 端 compute shader（WebGPU 普及前）成本高，Gerstner 已覆盖 90% 观感，且保留 CPU 同公式采样这一浮力优势；
- **不做全屏 ripple sim**：先用小尺寸局部模拟纹理（路线 1）验证性价比，避免 Crest 式"全海洋模拟纹理"的显存开销；
- **不做 SPH 真流体**：白皮书已论证——观众分不清弹道水花与 SPH，性能差两个数量级（BoatAttack 同结论）。

---

## 7. 参考清单（按研读优先级）

**一手文档 / 源码**

1. Crest 源码与文档 — https://github.com/wave-harmonic/crest （架构最值得精读，先读 `OceanRenderer` 与 LOD 系统）
2. Unity HDRP Water System 官方手册 — https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@latest （搜 "Water System"，参数体系逐条过）
3. BoatAttack — https://github.com/Unity-Technologies/BoatAttack （URP 实战，看 `WaterFxMap` 与局部 Gerstner 交互）

**原理经典**

4. Tessendorf, *Simulating Ocean Water*（FFT 海洋的原始论文，SIGGRAPH 讲义）
5. GPU Gems 1, Chapter 1 *Effective Water Simulation from Physical Models*（Gerstner 波的标准出处，AquaFX 也引它）
6. GPU Gems 2, Chapter 18 *Using Vertex Texture Displacement for Realistic Water Rendering*

**中文源码解析**

7. Crest 阅读笔记 — https://www.cnblogs.com/hont/p/19356302.html
8. 水体开源项目清单 — https://github.com/study-game-engines/cool （含 Ceto、OceanCommunity、fft-ocean、whitecaps、WaterSurfaceWavelets 等）

**美术参考（逐帧截图对象）**

9. Subnautica / Raft / Stranded Deep 的海面镜头（Unity 系水体三剑客）
