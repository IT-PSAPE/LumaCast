#include "color.h"

#include <algorithm>

#include "simd.h"

namespace flux {
namespace {

Mat3 xyzToLms() {
  Mat3 m;
  m.m = {0.8189330101, 0.3618667424, -0.1288597137, 0.0329845436, 0.9293118715, 0.0361456387, 0.0482003018, 0.2643662691, 0.6338517070};
  return m;
}
// Cube-rooted cone responses to lightness, green-red, blue-yellow, and back.
constexpr float kLab[9] = {0.2104542553f, 0.7936177850f, -0.0040720468f, 1.9779984951f, -2.4285922050f, 0.4505937099f, 0.0259040371f, 0.7827717662f, -0.8086757660f};
constexpr float kFromLab[6] = {0.3963377774f, 0.2158037573f, -0.1055613458f, -0.0638541728f, -0.0894841775f, -1.2914855480f};

inline float ramp(float from, float to, float x) {
  float t = (x - from) / (to - from);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

// Good to about 0.1 degree.
inline float fastAngle(float y, float x) {
  const float ax = std::fabs(x), ay = std::fabs(y);
  const float hi = ax > ay ? ax : ay, lo = ax > ay ? ay : ax;
  const float q = lo / (hi + 1e-20f), s = q * q;
  float a = ((-0.0464964749f * s + 0.15931422f) * s - 0.327622764f) * s * q + q;
  a = ay > ax ? 1.57079637f - a : a;
  a = x < 0 ? 3.14159274f - a : a;
  return y < 0 ? -a : a;
}

// A colour of the wheel in the panel (0 red, 120 green) as a direction in OKLab.
void wheelDirection(double hue, float& a, float& b) {
  const double h = std::fmod(hue, 360) / 60, x = 1 - std::abs(std::fmod(h, 2) - 1);
  const double table[6][3] = {{1, x, 0}, {x, 1, 0}, {0, 1, x}, {0, x, 1}, {x, 0, 1}, {1, 0, x}};
  const double* rgb = table[std::min(5, static_cast<int>(h))];
  const auto lms = xyzToLms() * srgbToXyz() * std::array<double, 3>{rgb[0], rgb[1], rgb[2]};
  const double l = std::cbrt(lms[0]), m = std::cbrt(lms[1]), s = std::cbrt(lms[2]);
  const double p = kLab[3] * l + kLab[4] * m + kLab[5] * s, q = kLab[6] * l + kLab[7] * m + kLab[8] * s, c = std::hypot(p, q);
  a = static_cast<float>(p / c);
  b = static_cast<float>(q / c);
}

}  // namespace

void toOklab(const float* rgb, float* lab) {
  static const Mat3 m = xyzToLms() * rec2020ToXyz();
  float v[3];
  for (int c = 0; c < 3; c++) v[c] = std::cbrt(static_cast<float>(std::max(0.0, m(c, 0) * rgb[0] + m(c, 1) * rgb[1] + m(c, 2) * rgb[2])));
  for (int c = 0; c < 3; c++) lab[c] = kLab[c * 3] * v[0] + kLab[c * 3 + 1] * v[1] + kLab[c * 3 + 2] * v[2];
}

ColorStage::ColorStage(const RecipeDef& r, const StartLook& look) {
  const Mat3 to = xyzToLms() * rec2020ToXyz(), from = inverse(to);
  for (int i = 0; i < 9; i++) toLms_[i] = static_cast<float>(to.m[i]), toRgb_[i] = static_cast<float>(from.m[i]);
  saturation_ = static_cast<float>(1 + r.adjust.saturation / 100);
  vibrance_ = static_cast<float>(r.vibrance / 100);
  color_ = static_cast<float>(1 - r.monochrome);
  const bool mixer = r.mixer && std::any_of(r.mixer->begin(), r.mixer->end(), [](const MixerBandDef& b) { return b.hue != 0 || b.saturation != 0 || b.luminance != 0; });
  mixes_ = mixer || !look.hues.empty();
  if (mixes_) turn_.assign(362, 0.0f), fill_.assign(362, 1.0f), light_.assign(362, 0.0f);
  if (mixer) {
    // Middle of each band on the OKLab hue circle, in degrees.
    constexpr double middle[8] = {27, 55, 103, 143, 196, 258, 302, 345};
    for (int i = 0; i < 362; i++) {
      double hue = 0, sat = 0, light = 0;
      for (int k = 0; k < 8; k++) {
        const double before = middle[(k + 7) % 8] - (k == 0 ? 360 : 0), after = middle[(k + 1) % 8] + (k == 7 ? 360 : 0);
        for (const double at : {i - 360.0, static_cast<double>(i), i + 360.0}) {
          if (at <= before || at >= after) continue;
          const double t = at < middle[k] ? (middle[k] - at) / (middle[k] - before) : (at - middle[k]) / (after - middle[k]);
          const double w = 0.5 + 0.5 * std::cos(t * 3.14159265358979);
          hue += w * (*r.mixer)[k].hue;
          sat += w * (*r.mixer)[k].saturation;
          light += w * (*r.mixer)[k].luminance;
        }
      }
      turn_[i] = static_cast<float>(hue / 100 * 32 * 3.14159265358979 / 180);
      fill_[i] = static_cast<float>(1 + sat / 100);
      light_[i] = static_cast<float>(light / 100);
    }
  }
  if (!look.hues.empty()) {
    const int count = static_cast<int>(look.hues.size());
    for (int i = 0; i < 362; i++) {
      const float at = static_cast<float>(i % 360) / 360 * static_cast<float>(count);
      const auto &a = look.hues[static_cast<int>(at) % count], &b = look.hues[(static_cast<int>(at) + 1) % count];
      const float f = at - std::floor(at);
      turn_[i] += a.turn + (b.turn - a.turn) * f;
      fill_[i] *= 1 + a.fill + (b.fill - a.fill) * f;
      light_[i] += a.light + (b.light - a.light) * f;
    }
  }
  if (r.grading) {
    const GradeWheelDef* wheels[3] = {&r.grading->shadows, &r.grading->midtones, &r.grading->highlights};
    for (int i = 0; i < 3; i++) {
      float a, b;
      wheelDirection(wheels[i]->hue, a, b);
      const float amount = static_cast<float>(wheels[i]->saturation / 100 * 0.12);
      push_[i][0] = a * amount;
      push_[i][1] = b * amount;
      push_[i][2] = static_cast<float>(wheels[i]->luminance / 100 * 0.16);
      grades_ = grades_ || wheels[i]->saturation != 0 || wheels[i]->luminance != 0;
    }
    split_ = static_cast<float>(r.grading->balance / 100 * 0.25);
  }
  active_ = saturation_ != 1 || vibrance_ != 0 || color_ != 1 || mixes_ || grades_;
}

void ColorStage::apply(float* r, float* g, float* b, int n, const float* extra) const {
  constexpr int kBlock = 256;
  float L[kBlock], A[kBlock], B[kBlock];
  for (int start = 0; start < n; start += kBlock) {
    const int count = std::min(kBlock, n - start);
    float *pr = r + start, *pg = g + start, *pb = b + start;
    for (int i = 0; i < count; i++) {
      const float l = fastCbrt(toLms_[0] * pr[i] + toLms_[1] * pg[i] + toLms_[2] * pb[i]);
      const float m = fastCbrt(toLms_[3] * pr[i] + toLms_[4] * pg[i] + toLms_[5] * pb[i]);
      const float s = fastCbrt(toLms_[6] * pr[i] + toLms_[7] * pg[i] + toLms_[8] * pb[i]);
      L[i] = kLab[0] * l + kLab[1] * m + kLab[2] * s;
      A[i] = kLab[3] * l + kLab[4] * m + kLab[5] * s;
      B[i] = kLab[6] * l + kLab[7] * m + kLab[8] * s;
    }
    if (mixes_)
      for (int i = 0; i < count; i++) {
        const float chroma = std::sqrt(A[i] * A[i] + B[i] * B[i]);
        float at = fastAngle(B[i], A[i]) * 57.2957795f;
        if (at < 0) at += 360;
        const int k = std::min(360, static_cast<int>(at));
        const float f = at - static_cast<float>(k);
        // Greys belong to no band.
        const float w = ramp(0.004f, 0.05f, chroma);
        const float turn = (turn_[k] + (turn_[k + 1] - turn_[k]) * f) * w;
        const float fill = 1 + (fill_[k] + (fill_[k + 1] - fill_[k]) * f - 1) * w;
        const float light = (light_[k] + (light_[k + 1] - light_[k]) * f) * w;
        const float c = std::cos(turn) * fill, s = std::sin(turn) * fill;
        const float a = A[i] * c - B[i] * s, q = A[i] * s + B[i] * c;
        A[i] = a;
        B[i] = q;
        L[i] = L[i] * (1 + light * (0.42f - 0.22f * L[i]));
      }
    if (vibrance_ != 0 || saturation_ != 1 || color_ != 1 || extra)
      for (int i = 0; i < count; i++) {
        const float chroma = std::sqrt(A[i] * A[i] + B[i] * B[i]) + 1e-9f;
        // Vibrance helps dull colours most and skin least.
        const float skin = (A[i] * 0.588f + B[i] * 0.809f) / chroma;  // 1 at 54 degrees
        const float isSkin = ramp(0.90f, 0.99f, skin);
        const float dull = 1 - ramp(0.02f, 0.26f, chroma);
        const float vivid = vibrance_ > 0 ? 1 + vibrance_ * (0.15f + 0.75f * dull) * (1 - 0.65f * isSkin) : 1 + vibrance_ * (0.45f + 0.4f * dull) * (1 - 0.25f * isSkin);
        const float k = vivid * saturation_ * color_ * (extra ? extra[start + i] : 1.0f);
        A[i] *= k;
        B[i] *= k;
      }
    if (grades_)
      for (int i = 0; i < count; i++) {
        const float shadows = 1 - ramp(0.10f, 0.62f, L[i] + split_), highlights = ramp(0.45f, 0.95f, L[i] + split_);
        const float middle = 1 - shadows - highlights > 0 ? 1 - shadows - highlights : 0;
        const float room = ramp(0.0f, 0.25f, L[i]) * (1 - 0.45f * ramp(0.85f, 1.0f, L[i]));  // black and white take less colour
        A[i] += (shadows * push_[0][0] + middle * push_[1][0] + highlights * push_[2][0]) * room;
        B[i] += (shadows * push_[0][1] + middle * push_[1][1] + highlights * push_[2][1]) * room;
        L[i] += (shadows * push_[0][2] + middle * push_[1][2] + highlights * push_[2][2]) * ramp(0.0f, 0.2f, L[i]);
      }
    for (int i = 0; i < count; i++) {
      float l = L[i] + kFromLab[0] * A[i] + kFromLab[1] * B[i];
      float m = L[i] + kFromLab[2] * A[i] + kFromLab[3] * B[i];
      float s = L[i] + kFromLab[4] * A[i] + kFromLab[5] * B[i];
      l = l * l * l;
      m = m * m * m;
      s = s * s * s;
      pr[i] = toRgb_[0] * l + toRgb_[1] * m + toRgb_[2] * s;
      pg[i] = toRgb_[3] * l + toRgb_[4] * m + toRgb_[5] * s;
      pb[i] = toRgb_[6] * l + toRgb_[7] * m + toRgb_[8] * s;
    }
  }
}

Gamut::Gamut(bool p3) {
  const Mat3 own = p3 ? p3ToXyz() : srgbToXyz(), out = inverse(own) * rec2020ToXyz(), lms = xyzToLms() * own, back = inverse(lms);
  for (int i = 0; i < 9; i++) toOutput_[i] = static_cast<float>(out.m[i]), toLms_[i] = static_cast<float>(lms.m[i]), fromLms_[i] = static_cast<float>(back.m[i]);
}

void Gamut::convert(float* r, float* g, float* b, int n) const {
  const float* m = toOutput_;
  for (int i = 0; i < n; i++) {
    const float x = r[i], y = g[i], z = b[i];
    r[i] = m[0] * x + m[1] * y + m[2] * z;
    g[i] = m[3] * x + m[4] * y + m[5] * z;
    b[i] = m[6] * x + m[7] * y + m[8] * z;
  }
  for (int i = 0; i < n; i++) {
    const float hi = std::max(r[i], std::max(g[i], b[i])), lo = std::min(r[i], std::min(g[i], b[i]));
    if (hi <= 1.0005f && lo >= -0.0005f) continue;
    float v[3] = {r[i], g[i], b[i]};
    fit(v);
    r[i] = v[0], g[i] = v[1], b[i] = v[2];
  }
}

void Gamut::fit(float* v) const {
  float lms[3];
  for (int c = 0; c < 3; c++) lms[c] = fastCbrt(std::max(0.0f, toLms_[c * 3] * v[0] + toLms_[c * 3 + 1] * v[1] + toLms_[c * 3 + 2] * v[2]));
  const float L = std::min(1.0f, kLab[0] * lms[0] + kLab[1] * lms[1] + kLab[2] * lms[2]);
  const float a = kLab[3] * lms[0] + kLab[4] * lms[1] + kLab[5] * lms[2], b = kLab[6] * lms[0] + kLab[7] * lms[1] + kLab[8] * lms[2];
  // What each cone response gains with colour; the rest is a search for how much fits.
  const float gain[3] = {kFromLab[0] * a + kFromLab[1] * b, kFromLab[2] * a + kFromLab[3] * b, kFromLab[4] * a + kFromLab[5] * b};
  float low = 0, high = 1;
  for (int step = 0; step < 7; step++) {
    const float t = step == 6 ? low : (low + high) / 2;
    float cubed[3];
    for (int c = 0; c < 3; c++) {
      const float x = L + gain[c] * t;
      cubed[c] = x * x * x;
    }
    bool fits = true;
    for (int c = 0; c < 3; c++) {
      const float x = fromLms_[c * 3] * cubed[0] + fromLms_[c * 3 + 1] * cubed[1] + fromLms_[c * 3 + 2] * cubed[2];
      fits = fits && x >= -0.0005f && x <= 1.0005f;
      if (step == 6) v[c] = x;
    }
    (fits ? low : high) = t;
  }
}

}  // namespace flux
