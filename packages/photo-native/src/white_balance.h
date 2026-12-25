// The temperature and tint sliders as a chromatic adaptation: the picture is
// balanced from one light to another in a cone-like space, so greys move along
// the daylight line (or across it) and other colours follow naturally.
#pragma once
#include <algorithm>
#include <cmath>

#include "color_space.h"

namespace flux {

struct BalanceSpace {
  Mat3 toLms, fromLms;  // Rec.2020 <-> Bradford responses, white at 1,1,1
};
inline const BalanceSpace& balanceSpace() {
  static const BalanceSpace space = [] {
    Mat3 bradford;
    bradford.m = {0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296};
    const auto white = bradford * kD65;
    Mat3 scale;
    for (int i = 0; i < 3; i++) scale(i, i) = 1 / white[i];
    BalanceSpace s;
    s.toLms = scale * bradford * rec2020ToXyz();
    s.fromLms = inverse(s.toLms);
    return s;
  }();
  return space;
}

// Log gains of the long and short responses against the middle one at the
// slider's end. 100 is about 130 mired along the daylight line, and 0.03 Duv across it.
constexpr double kWarmLong = 0.205, kWarmShort = -0.70;
constexpr double kMagentaLong = 0.22, kMagentaShort = 0.405;

// Linear Rec.2020 to linear Rec.2020. White keeps its brightness.
inline Mat3 whiteBalanceMatrix(double temperature, double tint) {
  const double t = temperature / 100, n = tint / 100;
  Mat3 gains;
  gains(0, 0) = std::exp(t * kWarmLong + n * kMagentaLong);
  gains(2, 2) = std::exp(t * kWarmShort + n * kMagentaShort);
  const BalanceSpace& s = balanceSpace();
  Mat3 m = s.fromLms * gains * s.toLms;
  const auto white = m * std::array<double, 3>{1, 1, 1};
  const double y = 0.2627 * white[0] + 0.6780 * white[1] + 0.0593 * white[2];
  for (double& v : m.m) v /= y;
  return m;
}

// The slider values that turn this colour grey.
inline void balanceFor(double r, double g, double b, double& temperature, double& tint) {
  const auto lms = balanceSpace().toLms * std::array<double, 3>{r, g, b};
  const double m = std::max(1e-6, lms[1]);
  const double l = std::log(std::max(1e-6, lms[0]) / m), s = std::log(std::max(1e-6, lms[2]) / m);
  const double det = kWarmLong * kMagentaShort - kMagentaLong * kWarmShort;
  temperature = std::clamp((-l * kMagentaShort + s * kMagentaLong) / det * 100, -100.0, 100.0);
  tint = std::clamp((-s * kWarmLong + l * kWarmShort) / det * 100, -100.0, 100.0);
}

}  // namespace flux
