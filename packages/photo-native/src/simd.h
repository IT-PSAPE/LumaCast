// Four floats at a time, for the few loops a compiler does not vectorise by
// itself. SSE2 and NEON are part of every machine the app runs on.
#pragma once
#include <cstdint>

#if defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#define FLUX_SSE 1
#elif defined(__ARM_NEON) || defined(_M_ARM64)
#include <arm_neon.h>
#define FLUX_NEON 1
#endif

namespace flux {

#if FLUX_SSE
struct F4 {
  __m128 v;
};
inline F4 set4(float x) { return {_mm_set1_ps(x)}; }
inline F4 load4(const float* p) { return {_mm_loadu_ps(p)}; }
inline void store4(float* p, F4 a) { _mm_storeu_ps(p, a.v); }
inline void store3(float* p, F4 a) {
  _mm_storel_pi(reinterpret_cast<__m64*>(p), a.v);
  _mm_store_ss(p + 2, _mm_movehl_ps(a.v, a.v));
}
inline F4 load4(const std::uint16_t* p) {
  return {_mm_cvtepi32_ps(_mm_unpacklo_epi16(_mm_loadl_epi64(reinterpret_cast<const __m128i*>(p)), _mm_setzero_si128()))};
}
inline F4 operator+(F4 a, F4 b) { return {_mm_add_ps(a.v, b.v)}; }
inline F4 operator-(F4 a, F4 b) { return {_mm_sub_ps(a.v, b.v)}; }
inline F4 operator*(F4 a, F4 b) { return {_mm_mul_ps(a.v, b.v)}; }
inline F4 max4(F4 a, F4 b) { return {_mm_max_ps(a.v, b.v)}; }
#elif FLUX_NEON
struct F4 {
  float32x4_t v;
};
inline F4 set4(float x) { return {vdupq_n_f32(x)}; }
inline F4 load4(const float* p) { return {vld1q_f32(p)}; }
inline void store4(float* p, F4 a) { vst1q_f32(p, a.v); }
inline void store3(float* p, F4 a) {
  vst1_f32(p, vget_low_f32(a.v));
  vst1q_lane_f32(p + 2, a.v, 2);
}
inline F4 load4(const std::uint16_t* p) { return {vcvtq_f32_u32(vmovl_u16(vld1_u16(p)))}; }
inline F4 operator+(F4 a, F4 b) { return {vaddq_f32(a.v, b.v)}; }
inline F4 operator-(F4 a, F4 b) { return {vsubq_f32(a.v, b.v)}; }
inline F4 operator*(F4 a, F4 b) { return {vmulq_f32(a.v, b.v)}; }
inline F4 max4(F4 a, F4 b) { return {vmaxq_f32(a.v, b.v)}; }
#else
struct F4 {
  float v[4];
};
inline F4 set4(float x) { return {{x, x, x, x}}; }
inline F4 load4(const float* p) { return {{p[0], p[1], p[2], p[3]}}; }
inline void store4(float* p, F4 a) { for (int i = 0; i < 4; i++) p[i] = a.v[i]; }
inline void store3(float* p, F4 a) { for (int i = 0; i < 3; i++) p[i] = a.v[i]; }
inline F4 load4(const std::uint16_t* p) { return {{float(p[0]), float(p[1]), float(p[2]), float(p[3])}}; }
inline F4 operator+(F4 a, F4 b) { for (int i = 0; i < 4; i++) a.v[i] += b.v[i]; return a; }
inline F4 operator-(F4 a, F4 b) { for (int i = 0; i < 4; i++) a.v[i] -= b.v[i]; return a; }
inline F4 operator*(F4 a, F4 b) { for (int i = 0; i < 4; i++) a.v[i] *= b.v[i]; return a; }
inline F4 max4(F4 a, F4 b) { for (int i = 0; i < 4; i++) a.v[i] = a.v[i] > b.v[i] ? a.v[i] : b.v[i]; return a; }
#endif

// Good to about 1e-4 and simple enough for compilers to vectorise.
inline float fastLog2(float x) {
  union {
    float f;
    std::int32_t i;
  } u = {x < 1e-30f ? 1e-30f : x};
  const float e = static_cast<float>((u.i >> 23) - 127);
  u.i = (u.i & 0x7fffff) | 0x3f800000;
  const float m = u.f - 1;
  return e + m * (1.4425449f + m * (-0.7181452f + m * (0.4575486f + m * (-0.2779042f + m * (0.1217970f - m * 0.0258411f)))));
}
inline float fastExp2(float x) {
  const float c = x < -60 ? -60 : x > 60 ? 60 : x;
  const std::int32_t whole = static_cast<std::int32_t>(c + 1024.0f) - 1024;
  const float f = c - static_cast<float>(whole);
  union {
    std::int32_t i;
    float f;
  } u = {(whole + 127) << 23};
  return u.f * (1 + f * (0.6931472f + f * (0.2402265f + f * (0.0555041f + f * (0.0096181f + f * 0.0013500f)))));
}
inline float fastCbrt(float x) {
  union {
    float f;
    std::int32_t i;
  } u = {x < 0 ? -x : x};
  u.i = static_cast<std::int32_t>(static_cast<float>(u.i) * (1.0f / 3.0f)) + 709921077;
  const float a = x < 0 ? -x : x;
  float y = u.f;
  y = y * (2.0f / 3.0f) + a / (3 * y * y + 1e-30f);
  y = y * (2.0f / 3.0f) + a / (3 * y * y + 1e-30f);
  return x < 0 ? -y : y;
}

}  // namespace flux
