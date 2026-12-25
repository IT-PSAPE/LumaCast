#include "tone.h"

#include "color_space.h"
#include "guide.h"

namespace flux {
namespace {

double smooth(double from, double to, double x) {
  const double t = std::clamp((x - from) / (to - from), 0.0, 1.0);
  return t * t * (3 - 2 * t);
}

double startCurve(const StartLook& look, double x) {
  if (look.curve.empty()) return x;
  const double at = std::sqrt(std::clamp(x, 0.0, 1.0)) * static_cast<double>(look.curve.size() - 1);
  const std::size_t i = std::min(static_cast<std::size_t>(at), look.curve.size() - 2);
  return look.curve[i] + (look.curve[i + 1] - look.curve[i]) * (at - static_cast<double>(i));
}

}  // namespace

double whiteAfter(const LocalAdjust& a) {
  return std::max(1.0, std::exp2(a.exposure + std::max(0.0, a.highlights) / 100));
}

GainTable gainTable(const LocalAdjust& a, const StartLook& look) {
  GainTable table;
  if (a.exposure == 0 && a.highlights == 0 && a.shadows == 0) return table;
  table.v.resize(GainTable::kSteps + 2);
  const float white = static_cast<float>(whiteAfter(a));
  for (int i = 0; i <= GainTable::kSteps; i++) {
    const double stops = GainTable::kLow + (GainTable::kHigh - GainTable::kLow) * i / GainTable::kSteps;
    const double light = std::max(0.0, std::exp2(stops) - kLightFloor) * std::exp2(a.exposure);
    const double y = encodeGamma(startCurve(look, shoulder(static_cast<float>(light), white)));
    double add = a.exposure;
    if (a.highlights < 0) {
      // Strongest in the bright midtones, gentler on white itself so it stays
      // white; light beyond white (kept from a RAW file) is brought back into range.
      const double pull = smooth(0.40, 0.80, y) * (0.90 - 0.60 * smooth(0.80, 1.0, y)) + 0.7 * std::max(0.0, std::log2(std::max(1e-6, light)));
      add += a.highlights / 100 * pull;
    } else {
      add += a.highlights / 100 * smooth(0.40, 0.88, y);
    }
    const double reach = 1 - smooth(0.08, 0.60, y);
    add += a.shadows / 100 * (a.shadows > 0 ? 1.95 : 1.6) * reach * (0.55 + 0.45 * smooth(0.0, 0.1, y));
    table.v[i] = static_cast<float>(add);
  }
  table.v[GainTable::kSteps + 1] = table.v[GainTable::kSteps];
  return table;
}

bool shapesCurve(const LocalAdjust& a) { return a.contrast != 0 || a.whites != 0 || a.blacks != 0; }

double shapeDisplayed(double y, const LocalAdjust& a) {
  if (a.blacks != 0) {
    const double d = 1 - y;
    y += a.blacks / 100 * 0.13 * d * d * d * d;
  }
  if (a.whites != 0) y += a.whites / 100 * 0.18 * y * y * y;
  y = std::max(0.0, y);
  if (a.whites > 0 && y > 0.8) {  // the last step to white is rounded off, not cut
    const double top = 1 + a.whites / 100 * 0.09, t = (y - 0.8) / 0.2, m = (top - 0.8) / 0.2;
    y = 0.8 + 0.2 * t * (1 + t / (m * m)) / (1 + t);
  }
  y = std::min(1.0, y);
  if (a.contrast > 0) {
    constexpr double pivot = 0.46;
    const double power = std::exp2(a.contrast / 100 * 0.85);
    y = y < pivot ? pivot * std::pow(y / pivot, power) : 1 - (1 - pivot) * std::pow((1 - y) / (1 - pivot), power);
  } else if (a.contrast < 0) {
    y += a.contrast / 100 * 0.42 * (y - 0.46) * 4 * y * (1 - y);
  }
  return y;
}

// Fritsch-Carlson: smooth through the points without overshooting them.
std::vector<float> curveTable(const CurvePoints& p) {
  constexpr int size = 1024;
  const std::size_t n = p.size();
  std::vector<double> slope(n), step(n);
  for (std::size_t i = 0; i + 1 < n; i++) step[i] = (p[i + 1].second - p[i].second) / (p[i + 1].first - p[i].first);
  slope[0] = step[0];
  slope[n - 1] = step[n - 2];
  for (std::size_t i = 1; i + 1 < n; i++) {
    const double a = step[i - 1], b = step[i];
    const double left = p[i].first - p[i - 1].first, right = p[i + 1].first - p[i].first;
    slope[i] = a * b <= 0 ? 0 : 3 * (left + right) / ((2 * right + left) / a + (right + 2 * left) / b);
  }
  std::vector<float> table(size + 1);
  std::size_t k = 0;
  for (int i = 0; i <= size; i++) {
    const double x = static_cast<double>(i) / size;
    double y;
    if (x <= p[0].first) y = p[0].second;
    else if (x >= p[n - 1].first) y = p[n - 1].second;
    else {
      while (x > p[k + 1].first) k++;
      const double h = p[k + 1].first - p[k].first, t = (x - p[k].first) / h, t2 = t * t, t3 = t2 * t;
      y = (2 * t3 - 3 * t2 + 1) * p[k].second + (t3 - 2 * t2 + t) * h * slope[k] + (3 * t2 - 2 * t3) * p[k + 1].second + (t3 - t2) * h * slope[k + 1];
    }
    table[i] = static_cast<float>(std::clamp(y, 0.0, 1.0));
  }
  return table;
}

double readCurve(const std::vector<float>& table, double y) {
  const double at = std::clamp(y, 0.0, 1.0) * static_cast<double>(table.size() - 1);
  const std::size_t i = std::min(static_cast<std::size_t>(at), table.size() - 2);
  return table[i] + (table[i + 1] - table[i]) * (at - static_cast<double>(i));
}

}  // namespace flux
