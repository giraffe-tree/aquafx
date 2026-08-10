import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { DropletSystem, WETTING_PROFILES, WaterEngine, WetTrail } from '@/aquafx'
import type { Updatable, WettingKey } from '@/aquafx'
import type { DemoHandle } from '../types'

/**
 * Demo 3 · 水 × 材质：湿润、成珠与粘连
 * 同一场雨落在四块斜板上——玻璃（亲水留长痕）、抛光金属（中性快滚）、
 * 石材（毛细吸收、洇开变深、咖啡环暗边）、荷叶（超疏水滚珠、断珠无尾痕）。
 * 液滴形态/滑速/留痕全部由 WettingProfile（接触角、滞后、蒸发等物理参数）驱动。
 */

const PLATE_W = 2.2
const PLATE_H = 3.0
/** 板面倾角：偏陡让滑动/滚落/断珠的材质差异更戏剧化（荷叶一滑而光、玻璃断续下行） */
const TILT_DEG = 48

interface PlateDef {
  key: WettingKey
  x: number
  makeMaterial: () => THREE.Material
}

/** 程序化石材纹理（Canvas 噪声斑） */
function makeStoneTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#8d867b'
  ctx.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 2600; i++) {
    const g = 110 + Math.random() * 60
    ctx.fillStyle = `rgba(${g}, ${g - 6}, ${g - 14}, ${0.12 + Math.random() * 0.22})`
    const r = 0.5 + Math.random() * 2.2
    ctx.beginPath()
    ctx.arc(Math.random() * 256, Math.random() * 256, r, 0, Math.PI * 2)
    ctx.fill()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(2, 3)
  return tex
}

/** 板上方的中文标签（CanvasTexture Sprite） */
function makeLabel(text: string): THREE.Sprite {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 128
  const ctx = c.getContext('2d')!
  ctx.fillStyle = 'rgba(10, 16, 22, 0.55)'
  ctx.beginPath()
  ctx.roundRect(56, 22, 400, 84, 18)
  ctx.fill()
  ctx.fillStyle = '#eaf4fb'
  ctx.font = '500 46px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 256, 66)
  const tex = new THREE.CanvasTexture(c)
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }))
  sprite.scale.set(2.1, 0.52, 1)
  return sprite
}

export function createMaterialsScene(canvas: HTMLCanvasElement): DemoHandle {
  const engine = new WaterEngine(canvas, { exposure: 0.88, cameraPosition: [0, 3.4, 9.2] })
  engine.scene.background = new THREE.Color(0x10161d)
  engine.scene.fog = new THREE.Fog(0x10161d, 16, 42)

  const pmrem = new THREE.PMREMGenerator(engine.renderer)
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  engine.scene.environment = envTex

  const controls = new OrbitControls(engine.camera, canvas)
  controls.target.set(0, 1.15, 0)
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.minDistance = 4
  controls.maxDistance = 18
  controls.maxPolarAngle = Math.PI * 0.55

  const key = new THREE.DirectionalLight(0xfff1dd, 1.2)
  key.position.set(4, 6, 5)
  engine.add(key)
  const rim = new THREE.DirectionalLight(0x9fc4e8, 0.5)
  rim.position.set(-5, 3, -4)
  engine.add(rim)
  engine.add(new THREE.HemisphereLight(0x9fb8cc, 0x1a2129, 0.35))

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(30, 48),
    new THREE.MeshStandardMaterial({ color: 0x141b22, roughness: 1 }),
  )
  ground.rotation.x = -Math.PI / 2
  engine.add(ground)

  const plates: PlateDef[] = [
    {
      key: 'glass',
      x: -3.75,
      makeMaterial: () =>
        new THREE.MeshPhysicalMaterial({
          color: 0xc9dfe9,
          roughness: 0.05,
          metalness: 0.1,
          transparent: true,
          opacity: 0.6,
          clearcoat: 1,
          clearcoatRoughness: 0.05,
        }),
    },
    {
      key: 'metal',
      x: -1.25,
      makeMaterial: () => new THREE.MeshStandardMaterial({ color: 0xaeb8c2, metalness: 0.95, roughness: 0.22 }),
    },
    {
      key: 'stone',
      x: 1.25,
      makeMaterial: () =>
        new THREE.MeshStandardMaterial({ map: makeStoneTexture(), color: 0xffffff, roughness: 0.98 }),
    },
    {
      key: 'lotus',
      x: 3.75,
      makeMaterial: () =>
        new THREE.MeshPhysicalMaterial({ color: 0x3f8a4c, roughness: 0.5, clearcoat: 0.55, clearcoatRoughness: 0.3 }),
    },
  ]

  const systems: { drops: DropletSystem; trail: WetTrail; timer: number; interval: number }[] = []

  for (const def of plates) {
    const profile = WETTING_PROFILES[def.key]
    const group = new THREE.Group()
    group.position.set(def.x, 1.35, 0)
    group.rotation.x = -THREE.MathUtils.degToRad(TILT_DEG)
    engine.add(group)

    const plate = new THREE.Mesh(new THREE.PlaneGeometry(PLATE_W, PLATE_H), def.makeMaterial())
    group.add(plate)

    const trail = new WetTrail()
    group.add(trail.group)

    const drops = new DropletSystem(profile, trail, [PLATE_W, PLATE_H], TILT_DEG)
    group.add(drops.mesh)

    const label = makeLabel(profile.label)
    label.position.set(0, PLATE_H / 2 + 0.55, 0.4)
    group.add(label)

    systems.push({ drops, trail, timer: Math.random() * 0.5, interval: 0.3 + Math.random() * 0.25 })
  }

  /** 持续降雨：每块板各自节奏地落下水滴 */
  const rain: Updatable = {
    update(dt: number, _t: number) {
      for (const s of systems) {
        s.timer -= dt
        if (s.timer <= 0) {
          s.timer = s.interval
          const x = (Math.random() - 0.5) * (PLATE_W * 0.8)
          const y = PLATE_H / 2 - 0.15 - Math.random() * 0.3
          // 偶发大水滴：重力 ∝ r³ 更容易克服钉扎，触发滚动/合并/断珠，放大材质差异
          const r = Math.random() < 0.2 ? 0.13 + Math.random() * 0.06 : 0.05 + Math.random() * 0.06
          s.drops.spawn(x, y, r)
        }
        s.drops.update(dt, _t)
        s.trail.update(dt, _t)
      }
    },
  }
  engine.addUpdatable(rain)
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
