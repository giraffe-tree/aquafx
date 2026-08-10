import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  BuoyancyBody,
  GERSTNER_GLSL,
  GerstnerSampler,
  NOISE_GLSL,
  OceanSurface,
  Sky,
  SplashParticles,
  WaterEngine,
  waveUniforms,
} from '@/aquafx'
import type { GerstnerWaveSpec, Updatable } from '@/aquafx'
import type { DemoHandle } from '../types'

/**
 * Demo 1 · 真实海洋
 * Gerstner 多波叠加（深水色散调速）+ 解析法线 + Schlick Fresnel 天空反射
 * + 大气模型天空（Rayleigh/Mie + 漂移云层）+ GGX 双瓣高光与波光 glitter
 * + 逆光翡翠透光（SSS 近似）+ 波陡白帽与残留泡沫 + 破碎概率驱动的浪尖飞沫
 * + 多点弹簧-阻尼浮力（横摇/纵摇）+ 礁石水线湿润带
 * + 礁石岸线泡沫环（HDRP Surface Foam 思路）+ 浮标尾迹泡沫（Crest 注入思路）。
 */

const WAVES: GerstnerWaveSpec[] = [
  { direction: [1.0, 0.2], steepness: 0.14, wavelength: 62 },
  { direction: [0.9, -0.45], steepness: 0.16, wavelength: 31 },
  { direction: [0.8, 0.6], steepness: 0.18, wavelength: 18 },
  { direction: [1.1, -0.85], steepness: 0.2, wavelength: 9 },
  { direction: [0.7, 1.0], steepness: 0.22, wavelength: 5 },
  { direction: [1.3, 0.5], steepness: 0.24, wavelength: 2.6 },
]

/** 浪尖飞沫：CPU 采样破碎概率（雅可比折叠 + 波峰因子双通道），在破碎波峰上发射白色水雾 */
class SprayEmitter implements Updatable {
  private readonly tmp = new THREE.Vector3()
  private readonly spray: SplashParticles
  private readonly sampler: GerstnerSampler

  constructor(spray: SplashParticles, sampler: GerstnerSampler) {
    this.spray = spray
    this.sampler = sampler
  }

  update(_dt: number, t: number): void {
    for (let tries = 0; tries < 26; tries++) {
      const x = (Math.random() - 0.5) * 280
      const z = (Math.random() - 0.5) * 280
      // breaking() 返回 [0,1] 破碎概率：概率越高发射越密集，比固定阈值过渡更自然
      const p = this.sampler.breaking(x, z, t)
      if (p > 0.2 && Math.random() < p * 0.45) {
        this.tmp.set(x, this.sampler.height(x, z, t) + 0.25, z)
        this.spray.spawn({
          origin: this.tmp,
          count: 3,
          spread: 0.8,
          speed: [1.2, 3.2],
          life: [0.5, 1.2],
          size: [0.18, 0.5],
          turbulence: 0.55, // 湍流角度/速率抖动，消除"喷泉太整齐"的假感
        })
      }
    }
  }
}

/** 岸线泡沫环着色器：极坐标 fbm，圆周方向无缝，缓慢漂移 + 脉动 */
const FOAM_RING_VERT = /* glsl */ `
varying vec2 vLocal;
${GERSTNER_GLSL}
void main() {
  vLocal = position.xy; // RingGeometry 默认位于 XY 平面
  // 逐顶点 Gerstner 竖直位移：泡沫环与波面严格贴合，不会被浪淹没
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 tan0;
  vec3 bin0;
  float crest0;
  wp.y += gerstnerDisplace(wp.xz, tan0, bin0, crest0).y + 0.14;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

const FOAM_RING_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform vec3 uColor;
varying vec2 vLocal;
${NOISE_GLSL}
void main() {
  // 0..1 横跨泡沫带（几何内径 0.9、外径 1.75）
  float r = clamp((length(vLocal) - 0.9) / 0.85, 0.0, 1.0);
  float ang = atan(vLocal.y, vLocal.x);
  float falloff = smoothstep(0.0, 0.25, r) * smoothstep(1.0, 0.55, r);
  // 用单位圆坐标采样噪声，绕环一周无缝；随时间缓慢旋转漂移
  vec2 p = vec2(cos(ang), sin(ang)) * (1.7 + r * 1.1);
  float n = fbm(p + vec2(uSeed * 13.7, uSeed * 7.3) + vec2(uTime * 0.09, -uTime * 0.055));
  float pulse = 0.72 + 0.28 * sin(uTime * 1.15 + uSeed * 31.0);
  // 常驻泡沫领圈 + 噪声亮斑，双重层次；岸线泡沫在真实海面上是厚实的亮白色
  float alpha = falloff * (0.45 + 0.55 * smoothstep(0.3, 0.6, n)) * pulse;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(uColor, alpha);
}
`

/**
 * 岸线泡沫环（借鉴 HDRP Surface Foam / Crest 岸线泡沫）：
 * 礁石水线处的程序化泡沫贴片，顶点级 Gerstner 位移让泡沫贴着波面起伏。
 */
class ShoreFoamRing implements Updatable {
  readonly mesh: THREE.Mesh
  private readonly mat: THREE.ShaderMaterial

  constructor(x: number, z: number, radius: number, waves: GerstnerWaveSpec[], seed: number) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uWaves: waveUniforms(waves),
        uWaveCount: { value: Math.min(waves.length, 8) },
        uSeed: { value: seed },
        uColor: { value: new THREE.Color(0xf4fbff) },
      },
      vertexShader: FOAM_RING_VERT,
      fragmentShader: FOAM_RING_FRAG,
    })
    this.mesh = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.75, 96, 3), this.mat)
    this.mesh.rotation.x = -Math.PI / 2
    this.mesh.scale.setScalar(radius)
    this.mesh.position.set(x, 0, z)
    this.mesh.renderOrder = 3
  }

  update(_dt: number, t: number): void {
    this.mat.uniforms.uTime.value = t
  }
}

/**
 * 浮标尾迹/拍击泡沫（Crest 输入注入系统的简化版）：
 * 跟随浮体水线位置，低速率持续产零重力漂浮泡沫粒子，随寿命消散。
 */
class WakeEmitter implements Updatable {
  private readonly foam: SplashParticles
  private readonly sampler: GerstnerSampler
  private readonly target: THREE.Object3D
  private readonly tmp = new THREE.Vector3()
  private acc = 0

  constructor(foam: SplashParticles, sampler: GerstnerSampler, target: THREE.Object3D) {
    this.foam = foam
    this.sampler = sampler
    this.target = target
  }

  update(dt: number, t: number): void {
    this.acc += dt
    if (this.acc < 0.09) return
    this.acc = 0
    if (Math.random() > 0.8) return
    const p = this.target.position
    this.tmp.set(p.x + (Math.random() - 0.5) * 1.1, 0, p.z + (Math.random() - 0.5) * 1.1)
    this.tmp.y = this.sampler.height(this.tmp.x, this.tmp.z, t) + 0.1
    this.foam.spawn({
      origin: this.tmp,
      count: 4,
      direction: new THREE.Vector3(0.6, 0.06, 0.4),
      spread: 1.0,
      speed: [0.05, 0.3],
      life: [1.4, 2.6],
      size: [0.22, 0.55],
    })
  }
}

/** 礁石材质：水线以下自动变深变蓝（湿润带），与波面高度无关的物理近似 */
function makeRockMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x6b7076, roughness: 0.92, flatShading: true })
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vWorldY;')
      .replace(
        '#include <project_vertex>',
        'vWorldY = (modelMatrix * vec4(transformed, 1.0)).y;\n#include <project_vertex>',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWorldY;')
      .replace(
        '#include <dithering_fragment>',
        `float wet = 1.0 - smoothstep(0.1, 1.2, vWorldY);
         gl_FragColor.rgb *= mix(1.0, 0.36, wet);
         gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(0.75, 0.9, 1.0), wet * 0.6);
         #include <dithering_fragment>`,
      )
  }
  return m
}

export function createOceanScene(canvas: HTMLCanvasElement): DemoHandle {
  const engine = new WaterEngine(canvas, { exposure: 1.15, cameraPosition: [17, 5.5, 21] })

  const controls = new OrbitControls(engine.camera, canvas)
  controls.target.set(0, 0.6, 0)
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.maxPolarAngle = Math.PI * 0.495
  controls.minDistance = 6
  controls.maxDistance = 120
  controls.autoRotate = true
  controls.autoRotateSpeed = 0.35

  // 天空与雾（大气模型：Rayleigh 梯度 + Mie 光晕 + 雾霾带 + 适度云层）
  const sky = new Sky({
    sunDir: [0.45, 0.42, 0.85],
    zenith: 0x2f6ba3,
    horizon: 0xcfe3ee,
    sunColor: 0xfff2d8,
    cloudCover: 0.38, // 适度云量：点缀远景又不抢海面主体
  })
  engine.add(sky.mesh)
  engine.addUpdatable(sky) // 驱动云层漂移
  sky.applyFog(engine.scene, 110, 720)

  // 海洋
  const ocean = new OceanSurface({
    size: 850,
    segments: 288,
    waves: WAVES,
    deepColor: 0x08314a,
    shallowColor: 0x14708a,
    sssColor: 0x2ec4a0,
    foamColor: 0xf4fbff,
    foamAmount: 1.35,
    zenithColor: sky.zenith,
    horizonColor: sky.horizon,
    sunColor: sky.sunColor,
    sunDir: sky.sunDir,
    fogNear: 110,
    fogFar: 720,
    // --- 新 shading 参数：只覆盖观感提升明显的几项，其余保留默认值 ---
    // （fresnelF0=0.02 为水体物理值、absorption=0.55、foamThreshold=0.45 均维持默认）
    sssAmount: 0.72, // 默认 0.55：加强逆光波峰的翡翠透光
    specIntensity: 0.3, // 默认 0.15：太阳锐利闪更醒目
    envSpecIntensity: 0.2, // 默认 0.12：天空宽环境闪在大浪面上的扫光
    glitterIntensity: 0.65, // 默认 0.4：波光碎钻闪烁
    foamTrail: 0.75, // 默认 0.55：浪碎过后的白色残留拖尾更持久
  })
  engine.add(ocean).addUpdatable(ocean)

  const sampler = new GerstnerSampler(WAVES)

  // 光照（PBR 物体用；水面 shader 自己算光）
  const sun = new THREE.DirectionalLight(0xfff2d8, 2.4)
  sun.position.copy(sky.sunDir).multiplyScalar(200)
  engine.add(sun)
  engine.add(new THREE.HemisphereLight(0xbfd9e8, 0x16303e, 0.6))

  // 礁石群（水线湿润带）
  const rockMat = makeRockMaterial()
  const rockSpots: [number, number, number, number][] = [
    [-7.5, 0.4, -4, 2.3],
    [9, 0.8, -8, 3.1],
    [-3, -0.2, 8.5, 1.5],
  ]
  for (const [x, y, z, s] of rockSpots) {
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), rockMat)
    rock.position.set(x, y, z)
    rock.scale.set(s, s * 1.15, s * 0.9)
    rock.rotation.set(Math.random(), Math.random() * 6, Math.random() * 0.4)
    engine.add(rock)
  }

  // 礁石岸线泡沫环（借鉴 HDRP Surface Foam / Crest 岸线泡沫）
  for (const [x, , z, s] of rockSpots) {
    const ring = new ShoreFoamRing(x, z, s * 1.15, WAVES, Math.random())
    engine.add(ring.mesh)
    engine.addUpdatable(ring)
  }

  // 浮标：多点弹簧-阻尼浮力（三点采样合力浮沉 + 合力矩产生横摇/纵摇）
  const buoy = new THREE.Group()
  const buoyRed = new THREE.MeshStandardMaterial({ color: 0xd9433b, roughness: 0.5 })
  const buoyWhite = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5 })
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.56, 1.15, 20), buoyRed)
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.47, 0.2, 20), buoyWhite)
  band.position.y = 0.12
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), buoyRed)
  dome.position.y = 0.72
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.7, 8), buoyWhite)
  pole.position.y = 1.1
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffd76a, emissive: 0xffb830, emissiveIntensity: 1.6 }),
  )
  lamp.position.y = 1.5
  buoy.add(body, band, dome, pole, lamp)
  buoy.position.set(5.5, 0, 3.5)
  engine.add(buoy)
  engine.addUpdatable(
    new BuoyancyBody(buoy, sampler, {
      baseY: 0.5,
      tilt: 0.72,
      stiffness: 3.2,
      // 绕浮标水线均匀分布的三个浮力点（局部坐标）：独立采样波面高度，
      // 合力驱动浮沉，合力矩驱动横摇 roll / 纵摇 pitch
      floatPoints: [
        { position: [0.32, 0, 0] },
        { position: [-0.16, 0, 0.28] },
        { position: [-0.16, 0, -0.28] },
      ],
      linearDamping: 3.0, // 每点垂直速度阻尼，抑制浮沉振荡
      angularDamping: 4.0, // 角速度指数衰减，摇晃更快收敛
      driftDrag: 0.9, // 水平随浪漂移阻力
    }),
  )

  // 浮标尾迹泡沫：零重力漂浮粒子，贴着波面缓慢漂移消散
  const wakeFoam = new SplashParticles(1024, { color: 0xf4fbff, gravity: 0 })
  engine.add(wakeFoam.points)
  engine.addUpdatable(wakeFoam)
  engine.addUpdatable(new WakeEmitter(wakeFoam, sampler, buoy))

  // 浪尖飞沫：粒径阻力 + 平均水面反弹/二次飞溅
  const spray = new SplashParticles(4096, { color: 0xeaf6ff, drag: 0.7, secondary: 0.3 })
  // 平面水面约束（floorY=0 平均水面）：水珠落回水面反弹，并按概率弹出更小的二次子水珠
  spray.bounds = { center: new THREE.Vector3(0, 0, 0), radius: 400, floorY: 0 }
  engine.add(spray.points)
  engine.addUpdatable(spray)
  engine.addUpdatable(new SprayEmitter(spray, sampler))

  engine.addUpdatable({ update: () => controls.update() })
  engine.start()

  return {
    dispose() {
      controls.dispose()
      engine.dispose()
    },
  }
}
