import * as THREE from 'three'

/** 每帧可更新对象（dt 秒，t 引擎运行总秒数） */
export interface Updatable {
  update(dt: number, t: number): void
}

export interface WaterEngineOptions {
  /** 色调映射曝光，默认 1.0 */
  exposure?: number
  /** 色调映射算子，默认 ACESFilmicToneMapping（电影感高光滚降，适合 HDR 水面反射） */
  toneMapping?: THREE.ToneMapping
  /** 输出色彩空间，默认 SRGBColorSpace */
  outputColorSpace?: THREE.ColorSpace
  /**
   * 物理光照阴影贴图：默认关闭。
   * true 启用 PCFSoftShadowMap，也可直接传入 ShadowMapType。
   * （three r155+ 光照已默认使用物理单位，此处仅暴露阴影这一可选开销项）
   */
  shadows?: boolean | THREE.ShadowMapType
  antialias?: boolean
  cameraFov?: number
  cameraPosition?: [number, number, number]
  cameraNear?: number
  cameraFar?: number
}

/** setFog 的参数：线性距离雾（默认）或指数距离雾 */
export interface EngineFogOptions {
  /** 'linear'（默认）：THREE.Fog，需 near/far；'exp2'：THREE.FogExp2，需 density */
  type?: 'linear' | 'exp2'
  /** 雾色，通常取 Sky.horizon，默认 0xbfd9e8 */
  color?: THREE.ColorRepresentation
  /** linear：雾起始距离，默认 100 */
  near?: number
  /** linear：雾完全距离，默认 800 */
  far?: number
  /** exp2：密度，典型 0.0015~0.004，默认 0.0025 */
  density?: number
}

/** applyHeightFog 的参数：高度雾（近地浓、高处稀） */
export interface HeightFogOptions {
  /** 雾色，通常取 Sky.horizon，默认 0xbfd9e8 */
  color?: THREE.ColorRepresentation
  /** 基础密度 ρ0，默认 0.02 */
  density?: number
  /** 雾底高度（世界 Y），默认 0 */
  base?: number
  /** 高度衰减系数 k，默认 0.08（越大雾越贴地） */
  falloff?: number
}

/**
 * AquaFX 引擎：封装 renderer / scene / camera / 渲染循环。
 * 一个 <canvas> 对应一个引擎实例；dispose() 后画布可复用。
 */
export class WaterEngine {
  readonly canvas: HTMLCanvasElement
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  private readonly clock = new THREE.Clock()
  private readonly updatables: Updatable[] = []
  private raf = 0
  private disposed = false
  private readonly resizeHandler: () => void
  /** 高度雾共享 uniform：所有注入材质引用同一份，改一次全场景生效 */
  private heightFogUniforms: {
    uAfxHeightFogColor: { value: THREE.Color }
    uAfxHeightFogDensity: { value: number }
    uAfxHeightFogBase: { value: number }
    uAfxHeightFogFalloff: { value: number }
  } | null = null

  constructor(canvas: HTMLCanvasElement, opts: WaterEngineOptions = {}) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: opts.antialias ?? true,
      powerPreference: 'high-performance',
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = opts.outputColorSpace ?? THREE.SRGBColorSpace
    this.renderer.toneMapping = opts.toneMapping ?? THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = opts.exposure ?? 1.0
    if (opts.shadows) {
      this.renderer.shadowMap.enabled = true
      this.renderer.shadowMap.type =
        typeof opts.shadows === 'boolean' ? THREE.PCFSoftShadowMap : opts.shadows
    }

    this.camera = new THREE.PerspectiveCamera(
      opts.cameraFov ?? 55,
      1,
      opts.cameraNear ?? 0.1,
      opts.cameraFar ?? 4000,
    )
    const p = opts.cameraPosition ?? [10, 5, 14]
    this.camera.position.set(p[0], p[1], p[2])

    this.resizeHandler = () => this.resize()
    window.addEventListener('resize', this.resizeHandler)
    this.resize()
  }

  add(obj: THREE.Object3D): this {
    this.scene.add(obj)
    return this
  }

  addUpdatable(u: Updatable): this {
    this.updatables.push(u)
    return this
  }

  /** 运行时切换色调映射；exposure 省略时保持当前值 */
  setToneMapping(mapping: THREE.ToneMapping, exposure?: number): this {
    this.renderer.toneMapping = mapping
    if (exposure !== undefined) this.renderer.toneMappingExposure = exposure
    return this
  }

  /**
   * 场景距离雾：'linear'（默认）或 'exp2' 指数雾。
   * 会覆盖 Sky.applyFog 设置的雾（后调用者生效）。
   */
  setFog(opts: EngineFogOptions = {}): this {
    const color = opts.color ?? 0xbfd9e8
    if (opts.type === 'exp2') {
      this.scene.fog = new THREE.FogExp2(color, opts.density ?? 0.0025)
    } else {
      this.scene.fog = new THREE.Fog(color, opts.near ?? 100, opts.far ?? 800)
    }
    return this
  }

  clearFog(): this {
    this.scene.fog = null
    return this
  }

  /**
   * 高度雾（可选升级）：近地浓、高处稀，通过 onBeforeCompile 注入到指定的内置材质
   * （Standard/Lambert/Phong/Basic 等含 fog 片段的材质；自定义 ShaderMaterial 请自行
   * 在着色器中处理，本方法会跳过）。多次调用会更新同一组共享 uniform，全场景同步。
   * 依据：密度随高度指数衰减 ρ(y) = ρ0·exp(-(y-base)·k)，沿视线用 ρ(y)·dist 保守近似积分。
   */
  applyHeightFog(materials: THREE.Material | THREE.Material[], opts: HeightFogOptions = {}): this {
    if (!this.heightFogUniforms) {
      this.heightFogUniforms = {
        uAfxHeightFogColor: { value: new THREE.Color() },
        uAfxHeightFogDensity: { value: 0.02 },
        uAfxHeightFogBase: { value: 0 },
        uAfxHeightFogFalloff: { value: 0.08 },
      }
    }
    const u = this.heightFogUniforms
    if (opts.color !== undefined) u.uAfxHeightFogColor.value.set(opts.color)
    else if (u.uAfxHeightFogColor.value.getHex() === 0) u.uAfxHeightFogColor.value.set(0xbfd9e8)
    if (opts.density !== undefined) u.uAfxHeightFogDensity.value = opts.density
    if (opts.base !== undefined) u.uAfxHeightFogBase.value = opts.base
    if (opts.falloff !== undefined) u.uAfxHeightFogFalloff.value = opts.falloff

    const list = Array.isArray(materials) ? materials : [materials]
    for (const mat of list) {
      // 保留材质已有的 onBeforeCompile（如湿润度注入），在其基础上追加高度雾
      const prev = mat.onBeforeCompile
      mat.onBeforeCompile = (shader, renderer) => {
        prev?.(shader, renderer)
        if (!shader.fragmentShader.includes('#include <fog_fragment>')) return
        Object.assign(shader.uniforms, u)
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vAfxWorldPos;')
          .replace(
            '#include <project_vertex>',
            '#include <project_vertex>\nvAfxWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
          )
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
             varying vec3 vAfxWorldPos;
             uniform vec3 uAfxHeightFogColor;
             uniform float uAfxHeightFogDensity;
             uniform float uAfxHeightFogBase;
             uniform float uAfxHeightFogFalloff;`,
          )
          .replace(
            '#include <fog_fragment>',
            `{
               float afxDist = length(vAfxWorldPos - cameraPosition);
               float afxH = max(vAfxWorldPos.y - uAfxHeightFogBase, 0.0);
               float afxF = 1.0 - exp(-uAfxHeightFogDensity * exp(-afxH * uAfxHeightFogFalloff) * afxDist);
               gl_FragColor.rgb = mix(gl_FragColor.rgb, uAfxHeightFogColor, clamp(afxF, 0.0, 1.0));
             }`,
          )
      }
      mat.customProgramCacheKey = () => 'afx-height-fog'
      mat.needsUpdate = true
    }
    return this
  }

  private resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth
    const h = this.canvas.clientHeight || window.innerHeight
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  start(): void {
    if (this.raf !== 0) return
    this.clock.start()
    const loop = () => {
      if (this.disposed) return
      this.raf = requestAnimationFrame(loop)
      const dt = Math.min(this.clock.getDelta(), 0.05)
      for (const u of this.updatables) u.update(dt, this.clock.elapsedTime)
      this.renderer.render(this.scene, this.camera)
    }
    loop()
  }

  dispose(): void {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.raf = 0
    window.removeEventListener('resize', this.resizeHandler)
    this.scene.traverse((obj) => {
      const maybeMesh = obj as Partial<THREE.Mesh>
      if (maybeMesh.geometry) maybeMesh.geometry.dispose()
      const mat = maybeMesh.material as THREE.Material | THREE.Material[] | undefined
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
      else if (mat) mat.dispose()
    })
    this.renderer.dispose()
  }
}
