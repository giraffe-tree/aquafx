---
name: aquafx-water
description: 使用 AquaFX（澜动）TypeScript 水体渲染框架在 Web 页面中构建真实感 3D 水效果。当用户要求以下任务时使用本技能：(1) 在网页/Three.js 项目中添加海洋、波浪、海浪泡沫；(2) 倒水入容器、水流、水花飞溅、液面上升；(3) 水在不同材质（玻璃/金属/石材/荷叶等）上的湿润、成珠、粘连、水痕表现；(4) 涟漪、气泡、瀑布、漩涡等水效；(5) 修改或扩展本仓库 src/aquafx 框架。触发词：水效、水体渲染、3D 水、海浪、水花、倒水、湿润、粘连、AquaFX。
---

# AquaFX（澜动）水体框架使用指南

AquaFX 是一个 TypeScript + Three.js 的真实感水体渲染框架，默认参数全部来自真实物理
（深水色散 ω²=gk、连续性方程、杨氏接触角方程）。框架源码在 `src/aquafx/`，
理论文档在 `docs/AAA水体渲染技术白皮书.md`（修改渲染行为前先读它对应章节）。

## 架构地图（修改代码前先定位到正确的域）

| 域 | 路径 | 职责 |
|---|---|---|
| core | `src/aquafx/core/WaterEngine.ts` | renderer/scene/相机/渲染循环/dispose；距离雾 setFog、高度雾 applyHeightFog |
| core | `src/aquafx/core/Sky.ts` | 程序化天空穹顶（atmospheric：Rayleigh 梯度+Mie 光晕+太阳圆盘+程序化云；legacy 渐变）+ 距离雾 |
| waves | `src/aquafx/waves/Gerstner.ts` | Gerstner 波 GLSL + CPU 镜像采样器（同公式）；波陡 Σq² 钳制、jacobian()/breaking() 破碎判据 |
| materials | `src/aquafx/materials/OceanMaterial.ts` | 海洋 shader：Schlick Fresnel/Beer–Lambert/浪峰 SSS/GGX 双瓣+波光/白帽泡沫+残留拖尾 |
| materials | `src/aquafx/materials/glsl.ts` | 共享 GLSL：噪声/fbm（+fbmWarp/flowNoise/ridgedFbm/foamPattern）/天空色/焦散 |
| surfaces | `src/aquafx/surfaces/OceanSurface.ts` | 海洋网格实体（Object3D + Updatable） |
| particles | `src/aquafx/particles/SplashParticles.ts` | 弹道水花粒子（容器碰撞、反重力气泡、粒径阻力、mist 雾化、拉伸 billboard、二次飞溅） |
| stream | `src/aquafx/stream/WaterStream.ts` | 倒流水柱（连续性方程自动变细、Plateau–Rayleigh 珠化/断裂、水裙、渐变透明） |
| physics | `src/aquafx/physics/buoyancy.ts` | 浮力体（单点跟随 / floatPoints 多点弹簧-阻尼：浮沉+横摇纵摇+随浪漂移） |
| wetness | `src/aquafx/wetness/profiles.ts` | 六种材质 WettingProfile（接触角/滞后/咖啡环/蒸发速率等） |
| wetness | `src/aquafx/wetness/WetTrail.ts` | 水痕贴花池（径向渐变、咖啡环、锐利边界、非线性蒸发） |
| wetness | `src/aquafx/wetness/DropletSystem.ts` | 液滴 InstancedMesh（球冠形态/钉扎滑动/合并断珠/扩散蒸发/留痕接线） |

现成 demo 场景（可作为新效果的模板）：
`src/demos/ocean/OceanScene.ts`、`src/demos/pour/PourScene.ts`、`src/demos/materials/MaterialsScene.ts`。

## 最小用法

```ts
import { WaterEngine, OceanSurface, GerstnerSampler, BuoyancyBody } from './aquafx'

const engine = new WaterEngine(canvas)
const ocean = new OceanSurface({ size: 400, segments: 256, waves: [
  { direction: [1, 0.2], steepness: 0.16, wavelength: 62 }, // 波速由 ω²=gk 自动推导
  // ...4~8 个波，波长从大到小，方向围绕风向散开
] })
engine.add(ocean).addUpdatable(ocean)
engine.addUpdatable(new BuoyancyBody(ship, new GerstnerSampler(ocean.waves)))
engine.start()
// 卸载时：handle.dispose()（必须停 RAF + dispose renderer，画布才可复用）
```

## 配方

### 海洋
`OceanSurface` + `Sky`（同一调色板/sunDir 传给两者，反射才与天空一致）+ `GerstnerSampler`（浮力、飞沫发射）。
泡沫强度用 `foamAmount`，白帽阈值 `foamThreshold`（默认 0.45），残留拖尾 `foamTrail`（默认 0.55）；
飞沫在 `sampler.breaking(x, z, t)`（[0,1] 破碎概率，雅可比折叠+波峰双通道）高处按概率发射，比固定阈值过渡自然。

### 天空大气模型与云
```ts
const sky = new Sky({ sunDir: [0.45, 0.3, 0.85], cloudCover: 0.4, cloudDrift: [0.01, 0.004] })
engine.add(sky.mesh).addUpdatable(sky) // 云漂移必须 addUpdatable(sky)（uTime 由 update 驱动）
sky.applyExpFog(engine.scene, 0.0025)  // 或 applyFog(scene, near, far) / engine.setFog()
```
`model` 默认 `'atmospheric'`（Rayleigh 梯度 + Mie(HG, g≈0.76) 光晕 + 太阳圆盘 + 可选云层）；
要与旧版水体反射（`SKY_GLSL` 的 `skyColor()`）逐像素一致时传 `model: 'legacy'`。
其他参数：`hazeStrength` 0.6、`mieIntensity` 1.0、`cloudScale` 1.4。

### 海洋材质新参数（OceanMaterialOptions，全部可选、向后兼容）
| 参数 | 默认 | 作用 |
|---|---|---|
| `fresnelF0` / `fresnelPower` | 0.02 / 5 | Schlick Fresnel：垂直入射反射率与幂次 |
| `absorption` | 0.55 | Beer–Lambert 吸收系数 σ，越大水色越深越偏深水色 |
| `sssAmount` / `sssPower` | 0.55 / 3 | 浪峰 SSS 背光（翡翠透光）强度与逆光集中度 |
| `specIntensity` / `specRoughness` | 0.15 / 0.08 | GGX 锐利太阳闪主瓣（roughness 越小越锐利） |
| `envSpecIntensity` / `envSpecRoughness` | 0.12 / 0.32 | GGX 宽环境闪次瓣（天空漫反射扫光） |
| `glitterIntensity` / `glitterAmount` / `glitterScale` | 0.4 / 0.5 / 3.1 | 波光 glitter：高频法线扰动的闪烁高光 |
| `foamTrail` | 0.55 | 泡沫残留拖尾：破碎后时间衰减的白色拖尾（0 关闭） |

### 倒水入容器
`WaterStream.setEnds(壶嘴, 液面冲击点, topSpeed)`（水柱按 r∝√(v₀/v) 自动变细）+
`SplashParticles`（`bounds` 设圆柱：radius=杯内径、floorY=液面、ceilY=液面给气泡）+
液面 = 圆盘 + 涟漪 shader（见 PourScene 的 makeSurfaceMaterial）。
`WaterStreamOptions` 新字段（构造后也可直接改同名公共字段，逐帧同步 uniform）：
`beading` 0.55（Plateau–Rayleigh 珠状起伏，λ≈9.02r）、`breakup` 0（末端断裂为液滴段）、
`sway` 1、`jitter` 0.5、`skirt` 0（冲击点水裙）、`gradient` 0.6（渐变透明）、`gravity` 9.8。

### 水花粒子新字段（SplashParticles）
`SplashParticleOptions`：`drag` 1（粒径阻力：大水珠二次阻力近弹道、小雾滴斯托克斯悬停，0 退回纯弹道）、
`grow` 0（撞击膨胀）、`shrink` 0.3（蒸发收缩）、`stretch` 0（>0 切换为速度拉伸 billboard，运动模糊感）、
`wobble`（气泡摆动，gravity>0 时默认 1）、`secondary` 0（二次飞溅概率）、`slide` 0（掠射角贴液面滑行）。
`SpawnOptions` 新增 `turbulence` 0（高斯角度+对数正态速率抖动，消除"喷泉太整齐"）、`mode` `'spray'|'mist'`；
雾化发射用 `spawnMist(opts)`（低速/小粒径/阻力×6/快速淡出，未显式给参时取雾化默认值）。

### 多点浮力（floatPoints）
```ts
new BuoyancyBody(ship, sampler, {
  floatPoints: [ // ≥2 个点启用多点模式；缺省退化为旧单点跟随
    { position: [1.2, 0, 0] },              // 物体局部坐标，strength 默认 1
    { position: [-1.2, 0, 0], strength: 1.2 },
  ],
  stiffness: 5,        // 多点模式：弹簧刚度 k，每点浮力 = k·吃水深度 − c·垂直速度
  linearDamping: 2.5, angularDamping: 3,   // 线/角速度阻尼（角速度按 exp(-c·dt) 衰减）
  driftDrag: 0.8, driftScale: 0.25,        // 水平漂移阻力 / 随浪漂移增益
  tiltSmoothing: 1.5,  // 向波面法线指数平滑回正速率（0 关闭）
})
```
效果：浮沉 + 横摇 roll + 纵摇 pitch + 沿波面坡度漂移；各点仍用与 GPU 同公式的采样器。

### 水×材质
`WetTrail`（作为板面 Mesh 的子节点，局部 XY 坐标）+ `DropletSystem(profile, trail, [宽,高], 倾角°)`。
材质行为只改 `profiles.ts` 的物理参数（接触角/beading/slideSpeed/absorbency/darkening/trailDecay + 新字段），不要改系统逻辑。
profile 新字段（可选，旧档案缺省时 DropletSystem 防御性回退）：
- `evaporationRate`（1=基准薄膜蒸发）：驱动液滴扩散蒸发 dr/dt=−k/r，并把有效水痕寿命调为 `trailDecay/evaporationRate`；
- `hysteresis`（接触角滞后 Δθ，度）：决定 Furmidge 钉扎力（小滴钉住、大滴滑），并按 Δθ/45° 归一化为水痕边界锐利度；
- `marangoni` 0..1：咖啡环强度 → `WetTrail.spawn` 的 `ring`（边缘暗环、核内浅的双层渐变）；
- `saturationShift` 0..1：湿润彩度偏移 → `WetTrail.spawn` 的 `saturation`（与变暗 opacity 分离控制）。
以上接线由 DropletSystem 自动完成；`DropletSystemOptions` 可关 `merging`/`satellites`（均默认 true，液滴合并/尾迹断卫星滴）；
`WetTrailOptions.edgeDry`（默认 true）控制非线性蒸发（末段加速消退+边缘先干内缩），传 false 回旧线性淡出。

### 新效果扩展点
- 涟漪：`SplashParticles` + 涟漪环贴花（PourScene 的 FoamRings 即模板）；
- 气泡/蒸汽：`SplashParticles` 传正 gravity（气泡自带 wobble 摆动上升）；冲击点薄雾用 `spawnMist`；
- 瀑布：`WaterStream` 拉长（开 `beading`/`breakup`）+ 底部 `SplashParticles` 雾化；
- 漩涡：在 `OceanMaterial` 顶点阶段加径向下凹位移项；
- 焦散：`glsl.ts` 的 `caustic()` 叠加到水底材质；
- 泡沫纹理：`glsl.ts` 的 `foamPattern()`/`ridgedFbm()` 配波峰因子做自定义泡沫遮罩；
- 大气一致反射：自定义水体材质引入 `ATMOSPHERIC_SKY_GLSL` 的 `atmosphericSkyColor()`（前 4 个 uniform 与 SKY_GLSL 同约定）。

## 已踩过的坑（必须遵守）

1. **GLSL 数组 uniform 必须定长补齐**：`uWaves[AQUAFX_MAX_WAVES]` 声明 8 个就要给 8 个 Vector4，
   不足补零占位，实际数量用 `uWaveCount` 控制。否则 three.js 展开数组时 `undefined.toArray` 崩溃。
2. **共享 skyColor() 输入必须先 normalize**：天空穹顶传的是半径尺度的原始坐标，不归一化会导致
   `clamp(dir.y,0,1)` 恒为 1、整片天空只剩天顶色。
3. **React 页面不要包 StrictMode**：其开发期双挂载会在同一 canvas 上重复创建/销毁 WebGLRenderer，
   可能中止 RAF 渲染循环。本仓库 main.tsx 已移除。
4. **后台标签页 RAF 会被 Chrome 节流暂停**：用 WebBridge 截图验证时若画面不动，
   先 `cdp Page.bringToFront` 再截图，不是代码坏了。
5. **透明玻璃容器**：壁厚材质用 `transparent+低 opacity+depthWrite:false`，不要用 transmission——
   磨砂透射会遮住杯内的水柱/水花/气泡。
6. **水痕贴花必须是软圆斑**：WetTrail 用径向渐变 CanvasTexture，硬边方块一眼假。
7. **验证流程**：改完 shader/场景后 `npm run build`（tsc 严格模式，禁构造函数参数属性——
   tsconfig 开了 `erasableSyntaxOnly`），再用 WebBridge 打开 `http://localhost:<port>/demo/<id>`
   截图目检。
8. **波陡会被静默钳小**：波参数打包时先逐波钳 q≤0.9，再把 Σqᵢ² 压到 ≤0.98 等比缩小（CPU/GPU 共用）。
   调试"波为什么不够尖/振幅对不上"时先算一遍 Σq²，不是渲染坏了。
9. **atmospheric 天空与 OceanMaterial 反射不逐像素一致**：材质内置反射仍走 legacy `skyColor()` 渐变。
   要严格对齐：Sky 传 `model:'legacy'`，或自定义材质改用 `ATMOSPHERIC_SKY_GLSL` 的 `atmosphericSkyColor()`。
10. **云不动是没 addUpdatable(sky)**：云层的 uTime 由 `Sky.update()` 驱动，只 `engine.add(sky.mesh)` 云是静止的。
11. **stretch>0 后 points 不再直接绘制**：渲染切换为 points 子节点下的实例化四边形（共享同一份粒子数组，
    points 自身 drawRange 恒为 0）。外部仍只需 `add(points)`，但改 points 材质的顶点着色器不会影响拉伸路径。
12. **jacobian()/breaking() 是 CPU 采样**：逐像素泡沫别调它（片元用 crest 代理 + foamTrail 残留）；
    它适合发射器按概率触发，注意每帧采样次数预算（OceanScene 的 SprayEmitter 每帧 26 次随机尝试）。

## 运行与预览

```bash
cd <项目根>/aquafx
npm install
npm run dev -- --port <空闲端口>   # 演示中心 /，三个 demo 在 /demo/ocean|pour|materials
```

## 性能预算

水面网格 ≤ 288² 分段、波 4~8 个、粒子 ≤ 8k、液滴实例 ≤ 96/板、零强制全屏后处理。
移动端降级：`segments` 降到 96~128，关飞沫，pixelRatio 已内置 clamp 到 2。
