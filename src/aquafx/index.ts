/**
 * AquaFX（澜动）—— 真实感 Web 水体渲染框架
 *
 * 分层组合：波（waves）× 材质（materials）× 粒子（particles）× 湿润（wetness），
 * 默认参数全部来自真实物理（深水色散 ω²=gk、连续性方程、杨氏接触角方程）。
 *
 * 30 秒上手：
 * ```ts
 * const engine = new WaterEngine(canvas)
 * const ocean = new OceanSurface({ size: 400, segments: 256, waves: [...] })
 * engine.add(ocean).addUpdatable(ocean)
 * engine.addUpdatable(new BuoyancyBody(ship, new GerstnerSampler(ocean.waves)))
 * engine.start()
 * ```
 */

export { WaterEngine } from './core/WaterEngine'
export type { Updatable, WaterEngineOptions, EngineFogOptions, HeightFogOptions } from './core/WaterEngine'

export { Sky, ATMOSPHERIC_SKY_GLSL } from './core/Sky'
export type { SkyOptions } from './core/Sky'

export { GERSTNER_GLSL, GRAVITY, GerstnerSampler, MAX_WAVES, waveUniforms } from './waves/Gerstner'
export type { GerstnerWaveSpec } from './waves/Gerstner'

export { NOISE_GLSL, SKY_GLSL, CAUSTIC_GLSL } from './materials/glsl'
export { OceanMaterial } from './materials/OceanMaterial'
export type { OceanMaterialOptions } from './materials/OceanMaterial'

export { OceanSurface } from './surfaces/OceanSurface'
export type { OceanOptions } from './surfaces/OceanSurface'

export { SplashParticles } from './particles/SplashParticles'
export type { CylinderBounds, SpawnOptions, SplashParticleMode, SplashParticleOptions } from './particles/SplashParticles'

export { WaterStream } from './stream/WaterStream'
export type { WaterStreamOptions } from './stream/WaterStream'

export { BuoyancyBody } from './physics/buoyancy'
export type { BuoyancyOptions, FloatPoint } from './physics/buoyancy'

export { WETTING_PROFILES } from './wetness/profiles'
export type { WettingKey, WettingProfile } from './wetness/profiles'
export { WetTrail } from './wetness/WetTrail'
export type { TrailSpawnOptions, WetTrailOptions } from './wetness/WetTrail'
export { DropletSystem } from './wetness/DropletSystem'
export type { DropletSystemOptions } from './wetness/DropletSystem'
