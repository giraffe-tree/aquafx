import * as THREE from 'three'
import { OceanMaterial } from '../materials/OceanMaterial'
import type { OceanMaterialOptions } from '../materials/OceanMaterial'
import type { Updatable } from '../core/WaterEngine'
import type { GerstnerWaveSpec } from '../waves/Gerstner'

export interface OceanOptions extends OceanMaterialOptions {
  /** 海面边长（米） */
  size?: number
  /** 每边网格分段；桌面 256~384，移动端 96~128 */
  segments?: number
}

/**
 * 海洋水面实体：一张 XZ 平面网格 + OceanMaterial。
 * 既是 Object3D（add 进场景）又是 Updatable（addUpdatable 驱动波浪时间）。
 */
export class OceanSurface extends THREE.Mesh implements Updatable {
  readonly waterMaterial: OceanMaterial
  readonly waves: GerstnerWaveSpec[]

  constructor(opts: OceanOptions) {
    const size = opts.size ?? 400
    const segments = opts.segments ?? 256
    const geo = new THREE.PlaneGeometry(size, size, segments, segments)
    geo.rotateX(-Math.PI / 2) // 放到 XZ 平面，position.xz 即水平坐标
    const mat = new OceanMaterial(opts)
    super(geo, mat)
    this.waterMaterial = mat
    this.waves = opts.waves
    this.frustumCulled = false
  }

  update(_dt: number, t: number): void {
    this.waterMaterial.time = t
  }
}
