import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { SplashParticles, WaterEngine, WaterStream } from '@/aquafx'
import type { Updatable } from '@/aquafx'
import type { DemoHandle } from '../types'

/**
 * Demo 2 · 倒水入杯
 * 物理变细水柱（连续性方程）+ 珠状起伏/末端断裂/冲击水裙 + 液面上升（体积守恒）+
 * 冲击水花（弹道粒子、湍流扰动、速度拉伸、二次飞溅、杯壁约束、液面反弹）+ 冲击点薄水雾
 * + 涟漪环与晃动液面 + 泡沫环 + 上升气泡。循环演示：靠近→倾倒→静置→排水。
 */

const GLASS_R = 0.9 // 杯外径
const INNER_R = 0.78 // 杯内半径
const GLASS_H = 2.2
const LEVEL_MIN = 0.12
const LEVEL_MAX = 1.85
const CYCLE = 16.5

function smooth01(x: number): number {
  const c = THREE.MathUtils.clamp(x, 0, 1)
  return c * c * (3 - 2 * c)
}

/** 杯内液面：冲击涟漪环 + 整体晃动 + Fresnel/太阳高光 */
function makeSurfaceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uImpact: { value: new THREE.Vector2(-0.15, 0) },
      uAgitation: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.75, 0.4).normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vLocal;
      varying vec3 vWorldPos;
      void main() {
        vLocal = position.xz;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec2 uImpact;
      uniform float uAgitation;
      uniform vec3 uSunDir;
      varying vec2 vLocal;
      varying vec3 vWorldPos;
      void main() {
        vec2 d = vLocal - uImpact;
        float r = length(d) + 1e-4;
        vec2 dir = d / r;
        // 冲击点同心涟漪环：向外扩散并按 e^-r 衰减
        float ring = sin(r * 42.0 - uTime * 12.0) * exp(-r * 2.4);
        // 杯内晃动（sloshing）：倒水后缓慢衰减的驻波
        vec2 slosh = vec2(sin(uTime * 1.9), cos(uTime * 1.55)) * 0.07;
        vec2 grad = (dir * ring * 0.6 + slosh) * (0.12 + 0.88 * uAgitation);
        vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);
        float fres = 0.03 + 0.97 * pow(1.0 - max(dot(N, V), 0.0), 4.0);
        vec3 deep = vec3(0.05, 0.33, 0.47);
        vec3 skyRef = vec3(0.72, 0.86, 0.93);
        vec3 col = mix(deep, skyRef, fres);
        col += vec3(0.9, 0.97, 1.0) * max(ring, 0.0) * 0.3 * uAgitation;
        col += vec3(1.0, 0.96, 0.86) * pow(max(dot(R, uSunDir), 0.0), 200.0) * 1.6;
        gl_FragColor = vec4(col, 0.97);
      }
    `,
  })
}

/** 液面泡沫环：冲击点处生成、扩散、淡出 */
class FoamRings implements Updatable {
  private readonly rings: { mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; age: number }[] = []
  private readonly pool: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = []
  private readonly parent: THREE.Group
  private readonly surfaceY: () => number
  private readonly impactX: () => number

  constructor(parent: THREE.Group, surfaceY: () => number, impactX: () => number) {
    this.parent = parent
    this.surfaceY = surfaceY
    this.impactX = impactX
  }

  spawn(): void {
    let mesh = this.pool.pop()
    if (!mesh) {
      const geo = new THREE.RingGeometry(0.72, 0.98, 48)
      geo.rotateX(-Math.PI / 2)
      mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: 0xf4fbff,
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      )
    }
    mesh.visible = true
    mesh.position.set(this.impactX(), this.surfaceY() + 0.004, 0)
    mesh.scale.setScalar(0.12)
    mesh.material.opacity = 0.5
    this.parent.add(mesh)
    this.rings.push({ mesh, age: 0 })
  }

  update(dt: number, _t: number): void {
    const LIFE = 1.15
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]
      r.age += dt
      if (r.age >= LIFE) {
        r.mesh.visible = false
        this.parent.remove(r.mesh)
        this.pool.push(r.mesh)
        this.rings.splice(i, 1)
        continue
      }
      const k = r.age / LIFE
      r.mesh.scale.setScalar(0.12 + (0.85 - 0.12) * (1 - (1 - k) * (1 - k)))
      r.mesh.material.opacity = 0.5 * (1 - k)
      r.mesh.position.y = this.surfaceY() + 0.004
    }
  }
}

export function createPourScene(canvas: HTMLCanvasElement): DemoHandle {
  const engine = new WaterEngine(canvas, { exposure: 1.0, cameraPosition: [4.7, 3.1, 5.7] })
  engine.scene.background = new THREE.Color(0x0f141a)
  engine.scene.fog = new THREE.Fog(0x0f141a, 14, 38)

  // PBR 环境（玻璃透射必需）
  const pmrem = new THREE.PMREMGenerator(engine.renderer)
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  engine.scene.environment = envTex

  const controls = new OrbitControls(engine.camera, canvas)
  controls.target.set(0, 1.25, 0)
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.minDistance = 2.5
  controls.maxDistance = 14
  controls.maxPolarAngle = Math.PI * 0.52

  // 光照
  const key = new THREE.DirectionalLight(0xfff1dd, 2.2)
  key.position.set(4, 7, 4)
  engine.add(key)
  engine.add(new THREE.HemisphereLight(0x9fb8cc, 0x1c232b, 0.5))

  // 桌面与地面
  const table = new THREE.Mesh(
    new THREE.BoxGeometry(12, 0.25, 12),
    new THREE.MeshStandardMaterial({ color: 0x39434e, roughness: 0.55, metalness: 0.15 }),
  )
  table.position.y = -0.125
  engine.add(table)
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.MeshStandardMaterial({ color: 0x11171d, roughness: 1 }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.25
  engine.add(floor)

  // 玻璃杯（清透薄壁；深度写入关闭以免遮住杯内水体与水花）
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xdff2ff,
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
  const glass = new THREE.Group()
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(GLASS_R, GLASS_R * 0.92, GLASS_H, 64, 1, true), glassMat)
  wall.position.y = GLASS_H / 2 + 0.05
  const bottom = new THREE.Mesh(new THREE.CylinderGeometry(GLASS_R * 0.92, GLASS_R * 0.92, 0.08, 64), glassMat)
  bottom.position.y = 0.09
  glass.add(wall, bottom)
  engine.add(glass)

  // 杯中水体（侧面）与液面（涟漪 shader）
  const waterBody = new THREE.Mesh(
    new THREE.CylinderGeometry(INNER_R, INNER_R, 1, 48),
    new THREE.MeshPhysicalMaterial({
      color: 0x2f9ec4,
      roughness: 0.08,
      transparent: true,
      opacity: 0.6,
    }),
  )
  engine.add(waterBody)
  const surfaceGeo = new THREE.CircleGeometry(INNER_R, 48)
  surfaceGeo.rotateX(-Math.PI / 2)
  const surfaceMat = makeSurfaceMaterial()
  const surface = new THREE.Mesh(surfaceGeo, surfaceMat)
  engine.add(surface)

  // 水壶（Lathe 曲线壶身）
  const profile = [
    new THREE.Vector2(0.0, 0),
    new THREE.Vector2(0.5, 0.02),
    new THREE.Vector2(0.62, 0.25),
    new THREE.Vector2(0.66, 0.7),
    new THREE.Vector2(0.5, 1.05),
    new THREE.Vector2(0.38, 1.2),
    new THREE.Vector2(0.4, 1.34),
    new THREE.Vector2(0.45, 1.38),
  ]
  const pitcher = new THREE.Mesh(
    new THREE.LatheGeometry(profile, 40),
    new THREE.MeshStandardMaterial({ color: 0x9fb4c0, metalness: 0.85, roughness: 0.3 }),
  )
  const pitcherGroup = new THREE.Group()
  pitcherGroup.add(pitcher)
  pitcherGroup.position.set(-3.6, 1.3, 0)
  engine.add(pitcherGroup)

  // 水柱（新形态参数：珠状起伏 + 末端断裂 + 抖动/摆动微调 + 冲击水裙 + 渐变透明）
  const stream = new WaterStream({
    topRadius: 0.105,
    color: 0x9fd8f5,
    beading: 0.55, // Plateau–Rayleigh 珠状起伏（默认已开，显式声明以展示）
    breakup: 0.45, // 末端断裂为离散液滴段：水柱长时 grow 足够才明显，短柱自动收敛
    sway: 0.9, // 低频微风摆动略收，避免与水壶运动抢戏
    jitter: 0.5, // 壶嘴高频抖动（默认）
    skirt: 0.5, // 冲击点"水裙"扩张，配合液面涟漪
    gradient: 0.6, // 渐变透明：顶端亮、末端因拉伸变薄更透
  })
  engine.add(stream.mesh)
  engine.addUpdatable(stream)

  // 水花（杯壁约束 + 液面反弹；新能力：粒径阻力 + 速度拉伸 billboard + 二次飞溅）
  const splash = new SplashParticles(2600, {
    color: 0xdff3ff,
    drag: 1, // 粒径阻力：大水珠近弹道、小雾滴快速减速
    stretch: 0.5, // 速度拉伸 billboard：运动模糊感（实例四边形路径，同一份粒子数组）
    secondary: 0.3, // 二次飞溅：撞击液面时按概率弹出更小的子水珠
  })
  splash.bounds = { center: new THREE.Vector3(0, 0, 0), radius: INNER_R - 0.05, floorY: 0.2, bounce: 0.28 }
  engine.add(splash.points)
  engine.addUpdatable(splash)

  // 冲击点薄水雾（独立小粒子池，spawnMist 低速高阻快速淡出）
  const mist = new SplashParticles(400, { color: 0xf4fbff, drag: 1 })
  mist.bounds = { center: new THREE.Vector3(0, 0, 0), radius: INNER_R - 0.03, floorY: 0.2, bounce: 0 }
  engine.add(mist.points)
  engine.addUpdatable(mist)

  // 气泡（反重力 = 上浮，浮出水面消亡）
  const bubbles = new SplashParticles(500, { color: 0xeaffff, gravity: 2.2 })
  bubbles.bounds = { center: new THREE.Vector3(0, 0, 0), radius: INNER_R - 0.06, ceilY: 0.2, bounce: 0 }
  engine.add(bubbles.points)
  engine.addUpdatable(bubbles)

  // 泡沫环
  const ringsGroup = new THREE.Group()
  engine.add(ringsGroup)

  // ---- 时间线导演 ----
  let level = LEVEL_MIN
  let agitation = 0
  let spawnAcc = 0
  let bubbleAcc = 0
  let mistAcc = 0
  let ringTimer = 0
  const tip = new THREE.Vector3()
  const impact = new THREE.Vector3()
  const rings = new FoamRings(ringsGroup, () => 0.1 + level, () => impact.x)

  const director: Updatable = {
    update(dt: number, t: number) {
      const tt = t % CYCLE
      const approach = smooth01(tt / 1.3)
      const retreat = smooth01((tt - 9.0) / 1.3)
      const pouring = tt >= 1.3 && tt < 9.0
      const draining = tt >= 13.3 && tt < 14.8

      // 水壶：靠近 → 倾倒 → 撤回
      const px = THREE.MathUtils.lerp(-3.6, -1.55, approach) + THREE.MathUtils.lerp(0, -2.05, retreat)
      const py = THREE.MathUtils.lerp(1.3, 2.2, approach) + THREE.MathUtils.lerp(0, -0.9, retreat)
      pitcherGroup.position.set(px, py, 0)
      pitcherGroup.rotation.z = -0.98 * (smooth01((tt - 0.4) / 0.9) - smooth01((tt - 9.0) / 0.9))

      // 液位
      if (pouring) {
        level = LEVEL_MIN + (LEVEL_MAX - LEVEL_MIN) * smooth01((tt - 1.3) / 7.7)
      } else if (draining) {
        level = THREE.MathUtils.lerp(LEVEL_MAX, LEVEL_MIN, smooth01((tt - 13.3) / 1.5))
      } else if (tt >= 14.8) {
        level = LEVEL_MIN
      }
      const surfaceY = 0.1 + level

      // 水体与液面网格
      waterBody.scale.y = level
      waterBody.position.y = 0.1 + level / 2
      waterBody.visible = level > 0.02
      surface.position.y = surfaceY + 0.002

      // 壶嘴与冲击点
      tip.set(0.55, 1.32, 0)
      pitcherGroup.localToWorld(tip)
      impact.set(tip.x, surfaceY, tip.z)

      // 水柱：只在倾倒时出现；随液面上升而缩短（变细程度实时由连续性方程决定）
      if (pouring && tip.y > surfaceY + 0.05) {
        stream.setEnds(tip, impact, 0.6)
      } else {
        stream.visible = false
      }

      // 扰动强度：倾倒=1，静置后衰减到 0.12
      const agTarget = pouring ? 1 : tt >= 14.8 ? 0.1 : 0.12
      agitation += (agTarget - agitation) * Math.min(1, dt * (pouring ? 4 : 0.9))
      surfaceMat.uniforms.uTime.value = t
      surfaceMat.uniforms.uAgitation.value = agitation
      surfaceMat.uniforms.uImpact.value.set(impact.x, impact.z)

      // 水花：冲击点持续喷射，受杯壁约束、在液面反弹
      splash.bounds!.floorY = surfaceY
      mist.bounds!.floorY = surfaceY
      if (pouring) {
        spawnAcc += 150 * dt
        while (spawnAcc >= 1) {
          spawnAcc -= 1
          splash.spawn({
            origin: impact,
            count: 1,
            spread: 0.95,
            speed: [1.0, 3.2],
            life: [0.3, 0.8],
            size: [0.04, 0.14],
            turbulence: 0.45, // 湍流扰动：高斯角度/速率抖动，消除"喷泉太整齐"的假感
          })
        }
        // 冲击点薄水雾：低速高阻、快速淡出的一层细密雾滴
        mistAcc += 40 * dt
        while (mistAcc >= 1) {
          mistAcc -= 1
          mist.spawnMist({
            origin: impact,
            count: 1,
            spread: 0.9,
            turbulence: 0.5,
            life: [0.4, 0.9],
            size: [0.03, 0.1],
          })
        }
        // 泡沫环
        ringTimer -= dt
        if (ringTimer <= 0) {
          ringTimer = 0.4
          rings.spawn()
        }
      }

      // 气泡：杯底成核、上浮、浮出水面消亡
      bubbles.bounds!.ceilY = surfaceY - 0.02
      bubbleAcc += (pouring ? 55 : 6) * dt
      while (bubbleAcc >= 1) {
        bubbleAcc -= 1
        const a = Math.random() * Math.PI * 2
        const rr = Math.random() * 0.45
        impact.set(Math.cos(a) * rr, 0.16, Math.sin(a) * rr)
        bubbles.spawn({
          origin: impact,
          count: 1,
          spread: 0.15,
          speed: [0.05, 0.3],
          life: [2.5, 6],
          size: [0.02, 0.055],
        })
        impact.set(tip.x, surfaceY, tip.z) // 还原
      }

      rings.update(dt, t)
    },
  }
  engine.addUpdatable(director)
  engine.addUpdatable({ update: () => controls.update() })
  engine.start()

  return {
    dispose() {
      controls.dispose()
      envTex.dispose()
      pmrem.dispose()
      engine.dispose()
    },
  }
}
