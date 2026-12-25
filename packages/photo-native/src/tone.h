// The light sliders as tables. Brightness decisions are made on the smooth
// light of the scene (guide.h), so shadows open and highlights come back
// without flattening the detail inside them; the final curve then shapes the
// result for the display.
#pragma once
#include <vector>

#include "photo.h"
#include "recipe_defs.h"

namespace flux {

// A curve over 0..1, read at the square root of the light so that shadows get their share of entries.
struct Curve1D {
  static constexpr int kSize = 4096;
  std::vector<float> v;  // kSize + 2 entries
  template <typename F>
  static Curve1D make(F&& f) {
    Curve1D c;
    c.v.resize(kSize + 2);
    for (int i = 0; i <= kSize; i++) {
      const double root = static_cast<double>(i) / kSize;
      c.v[i] = static_cast<float>(f(root * root));
    }
    c.v[kSize + 1] = c.v[kSize];
    return c;
  }
  bool empty() const { return v.empty(); }
  float operator()(float light) const {
    const float at = std::sqrt(light < 0 ? 0 : light > 1 ? 1 : light) * kSize;
    const int i = static_cast<int>(at);
    const float f = at - static_cast<float>(i);
    return v[i] + (v[i + 1] - v[i]) * f;
  }
};

// Stops to add for the scene's light at a place, over its brightness in stops.
struct GainTable {
  static constexpr float kLow = -9.5f, kHigh = 3.5f;
  static constexpr int kSteps = 512;
  std::vector<float> v;  // kSteps + 2
  bool empty() const { return v.empty(); }
  float operator()(float stops) const {
    const float at = (std::min(std::max(stops, kLow), kHigh) - kLow) * (kSteps / (kHigh - kLow));
    const int i = static_cast<int>(at);
    const float f = at - static_cast<float>(i);
    return v[i] + (v[i + 1] - v[i]) * f;
  }
};

// Pressed together above the knee so that `white` lands on 1. Nothing changes while white is 1.
constexpr float kKnee = 0.22f;
inline float shoulder(float x, float white) {
  const float t = (x - kKnee) * (1 / (1 - kKnee)), m = (white - kKnee) * (1 / (1 - kKnee));
  const float pressed = kKnee + (1 - kKnee) * t * (1 + t / (m * m)) / (1 + t);
  return x > kKnee ? pressed : x;
}

// The camera's own curve, light to light.
double startCurve(const StartLook& look, double x);

// The brightest an ordinary white gets with these settings.
double whiteAfter(const LocalAdjust& a);

// Exposure, highlights and shadows. Empty when none is set.
GainTable gainTable(const LocalAdjust& a, const StartLook& look);

bool shapesCurve(const LocalAdjust& a);
// Whites, blacks and contrast on a displayed value 0..1.
double shapeDisplayed(double y, const LocalAdjust& a);

// The curve panel. Points in displayed values, smooth between them, never folding back.
std::vector<float> curveTable(const CurvePoints& points);  // 1024 + 1 entries over 0..1
double readCurve(const std::vector<float>& table, double y);

}  // namespace flux
