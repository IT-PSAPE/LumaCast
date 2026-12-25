// Colour spaces and the small matrices between them. Everything is relative to D65.
#pragma once
#include <array>
#include <cmath>

namespace flux {

struct Mat3 {
  std::array<double, 9> m{1, 0, 0, 0, 1, 0, 0, 0, 1};
  double operator()(int r, int c) const { return m[r * 3 + c]; }
  double& operator()(int r, int c) { return m[r * 3 + c]; }
};

inline Mat3 operator*(const Mat3& a, const Mat3& b) {
  Mat3 out;
  for (int r = 0; r < 3; r++)
    for (int c = 0; c < 3; c++) out(r, c) = a(r, 0) * b(0, c) + a(r, 1) * b(1, c) + a(r, 2) * b(2, c);
  return out;
}
inline std::array<double, 3> operator*(const Mat3& a, const std::array<double, 3>& v) {
  return {a(0, 0) * v[0] + a(0, 1) * v[1] + a(0, 2) * v[2], a(1, 0) * v[0] + a(1, 1) * v[1] + a(1, 2) * v[2],
          a(2, 0) * v[0] + a(2, 1) * v[1] + a(2, 2) * v[2]};
}
inline Mat3 inverse(const Mat3& a) {
  Mat3 out;
  for (int r = 0; r < 3; r++)
    for (int c = 0; c < 3; c++) {
      const int r1 = (c + 1) % 3, r2 = (c + 2) % 3, c1 = (r + 1) % 3, c2 = (r + 2) % 3;
      out(r, c) = a(r1, c1) * a(r2, c2) - a(r1, c2) * a(r2, c1);
    }
  const double det = a(0, 0) * out(0, 0) + a(0, 1) * out(1, 0) + a(0, 2) * out(2, 0);
  for (double& v : out.m) v /= det;
  return out;
}

constexpr std::array<double, 3> kD65{0.950456, 1.0, 1.089058};

inline Mat3 rgbToXyz(double xr, double yr, double xg, double yg, double xb, double yb) {
  Mat3 p;
  const double xs[3] = {xr, xg, xb}, ys[3] = {yr, yg, yb};
  for (int c = 0; c < 3; c++) {
    p(0, c) = xs[c] / ys[c];
    p(1, c) = 1;
    p(2, c) = (1 - xs[c] - ys[c]) / ys[c];
  }
  const auto s = inverse(p) * kD65;
  for (int r = 0; r < 3; r++)
    for (int c = 0; c < 3; c++) p(r, c) *= s[c];
  return p;
}
inline Mat3 rec2020ToXyz() { return rgbToXyz(0.708, 0.292, 0.170, 0.797, 0.131, 0.046); }
inline Mat3 srgbToXyz() { return rgbToXyz(0.640, 0.330, 0.300, 0.600, 0.150, 0.060); }
inline Mat3 p3ToXyz() { return rgbToXyz(0.680, 0.320, 0.265, 0.690, 0.150, 0.060); }

// The sRGB curve, which Display P3 shares.
inline double encodeGamma(double v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * std::pow(v, 1 / 2.4) - 0.055; }
inline double decodeGamma(double v) { return v <= 0.04045 ? v / 12.92 : std::pow((v + 0.055) / 1.055, 2.4); }

}  // namespace flux
