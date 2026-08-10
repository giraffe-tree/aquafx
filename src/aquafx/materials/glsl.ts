/**
 * 共享 GLSL 代码块。
 * 约定：SKY_GLSL 使用的 uniform（uZenithColor / uHorizonColor / uSunColor / uSunDir）
 * 在天空穹顶与水体材质中保持一致，保证"水面上看到的天空"和"头顶的天空"是同一片。
 */

/**
 * 值噪声 + fbm（4 倍频）+ 自然化扩展，用于细节涟漪、泡沫破碎、水柱流纹。
 * 扩展工具（均为加法，不影响既有 fbm/vnoise 行为）：
 * - fbmWarp：域扭曲 fbm，打破网格对齐感，纹理走向更自然；
 * - flowNoise：双层错相流动噪声，消单层滚动噪声的"整体平移/跳变"感；
 * - ridgedFbm / foamPattern：脊状亮网与泡沫斑驳基底，泡沫与焦散可复用。
 */
export const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = p * 2.03 + vec2(17.3, 9.1);
    amp *= 0.5;
  }
  return v;
}

// 域扭曲 fbm（Quilez 式 domain warping）：先用一层 fbm 扰动采样坐标再取 fbm，
// 打破值噪声的方形网格对齐感，纹理走向更像自然海面。warp 建议 0.5~1.5。
float fbmWarp(vec2 p, float warp) {
  vec2 q = vec2(fbm(p), fbm(p + vec2(5.2, 1.3)));
  return fbm(p + warp * q);
}

// 流动噪声（Valve flow map 时间重采样技巧，SIGGRAPH 2010）：
// 两层同频噪声沿 flowA/flowB 漂移并错开半个循环，用三角波权重交叉淡化——
// 每层噪声在自身相位回绕时不透明度恰为 0，既有"流动"又无缝循环，
// 消除单层滚动噪声的整体平移感与周期跳变。t 以"循环周期数"计（内部取 fract）。
float flowNoise(vec2 p, vec2 flowA, vec2 flowB, float t) {
  float f1 = fract(t);
  float f2 = fract(t + 0.5);
  float n1 = vnoise(p + flowA * f1);
  float n2 = vnoise(p + flowB * f2);
  float w = abs(2.0 * f1 - 1.0);
  return mix(n1, n2, w);
}

// 脊状 fbm：n → 1−|2n−1| 把噪声折叠成"山脊"亮网，
// 是泡沫斑驳与焦散亮纹共用的基底（搭配 pow 收紧即成网纹）。
float ridgedFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    float n = vnoise(p);
    v += amp * (1.0 - abs(2.0 * n - 1.0));
    p = p * 2.11 + vec2(11.5, 5.7);
    amp *= 0.5;
  }
  return v;
}

// 泡沫斑驳纹理：两个尺度的脊状 fbm 反向漂移相乘，返回 [0,1]，
// 配合波峰因子 / 雅可比折叠遮罩（见 Gerstner）生成物理可信的破碎泡沫。
float foamPattern(vec2 p, float t) {
  float a = ridgedFbm(p + vec2(t * 0.23, t * 0.11));
  float b = ridgedFbm(p * 1.9 + vec2(-t * 0.17, t * 0.13) + 4.7);
  return a * b;
}
`

/** 程序化天空：地平线→天顶渐变 + 太阳圆盘与光晕 */
export const SKY_GLSL = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunColor;
uniform vec3 uSunDir;

vec3 skyColor(vec3 dir) {
  vec3 nd = normalize(dir);
  float h = clamp(nd.y, 0.0, 1.0);
  // 指数 >1：靠近地平线的霾色亮带保持更宽，接近真实大气观感
  vec3 col = mix(uHorizonColor, uZenithColor, pow(h, 1.35));
  float s = max(dot(nd, uSunDir), 0.0);
  col += uSunColor * (pow(s, 900.0) * 2.6 + pow(s, 24.0) * 0.16);
  return col;
}
`

/**
 * 焦散近似：两张错频滚动的噪声相乘产生亮网。
 * 用法：caustic(worldPos.xz * scale, time) → 叠加到水底/水下物体颜色上。
 */
export const CAUSTIC_GLSL = /* glsl */ `
float caustic(vec2 p, float t) {
  float n1 = vnoise(p * 1.7 + vec2(t * 0.31, t * 0.17));
  float n2 = vnoise(p * 2.3 - vec2(t * 0.23, -t * 0.29));
  float c = n1 * n2;
  return pow(clamp(c * 2.6 - 0.25, 0.0, 1.0), 3.0);
}
`
