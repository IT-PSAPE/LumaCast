#include "start_look.h"

#include <algorithm>
#include <cmath>
#include <vector>

#include "color.h"
#include "tone.h"

namespace flux {
namespace {

constexpr int kKnots = 25;
constexpr int kBins = 2048;
constexpr int kLong = 72, kShort = 48;  // cells of the grid the colours are compared on

// An ordinary camera curve over displayed values: darker blacks, a brighter
// middle, a long shoulder. `stops` is how much the camera underexposed for safety.
double usualCurve(double y, double stops) {
  double x = decodeGamma(y) * std::exp2(stops);
  x = x * (1 + x / std::exp2(2 * stops)) / (1 + x * 0.55) * 1.18;
  LocalAdjust contrast;
  contrast.contrast = 28;
  return shapeDisplayed(encodeGamma(std::min(1.0, x)), contrast);
}

std::vector<double> usualKnots(double stops) {
  std::vector<double> knots(kKnots);
  for (int i = 0; i < kKnots; i++) knots[i] = usualCurve(static_cast<double>(i) / (kKnots - 1), stops);
  return knots;
}

std::vector<float> tableOf(const std::vector<double>& knots) {
  CurvePoints points;
  for (int i = 0; i < kKnots; i++) points.push_back({static_cast<double>(i) / (kKnots - 1), knots[i]});
  return curveTable(points);
}

StartLook lookOf(const std::vector<double>& knots, const Mat3& matrix) {
  const auto table = tableOf(knots);
  StartLook look;
  look.matrix = matrix;
  look.curve.resize(2049);
  for (std::size_t i = 0; i < look.curve.size(); i++) {
    const double root = static_cast<double>(i) / static_cast<double>(look.curve.size() - 1);
    look.curve[i] = static_cast<float>(decodeGamma(readCurve(table, encodeGamma(root * root))));
  }
  return look;
}

// Solves a small system in place; the answer ends up in `b`.
void solve(std::vector<std::vector<double>>& a, std::vector<double>& b) {
  const std::size_t n = b.size();
  for (std::size_t i = 0; i < n; i++) {
    std::size_t p = i;
    for (std::size_t k = i + 1; k < n; k++)
      if (std::abs(a[k][i]) > std::abs(a[p][i])) p = k;
    std::swap(a[i], a[p]);
    std::swap(b[i], b[p]);
    for (std::size_t k = i + 1; k < n; k++) {
      const double f = a[k][i] / a[i][i];
      for (std::size_t c = i; c < n; c++) a[k][c] -= f * a[i][c];
      b[k] -= f * b[i];
    }
  }
  for (std::size_t i = n; i-- > 0;) {
    for (std::size_t c = i + 1; c < n; c++) b[i] -= a[i][c] * b[c];
    b[i] /= a[i][i];
  }
}

struct Sample {
  float v[3];
  int cell;
};
struct Cell {
  double v[3] = {0, 0, 0};
  double weight = 0;
};
using Bins = std::vector<double>;  // how much of a picture has each brightness

double middleOf(const Bins& bins) {
  double sum = 0;
  int i = 0;
  while (i < kBins - 1 && (sum += bins[i]) < 0.5) i++;
  return std::max(1e-3, decodeGamma(static_cast<double>(i) / (kBins - 1)));
}

// Every second pixel of every second row, of the shape both pictures share:
// cameras crop their JPEG a little differently.
template <typename At>
std::vector<Sample> samplesOf(int w, int h, double shape, At&& at) {
  const bool wide = static_cast<double>(w) / h > shape;
  const int width = wide ? static_cast<int>(h * shape) : w, height = wide ? h : static_cast<int>(w / shape);
  const int x0 = (w - width) / 2, y0 = (h - height) / 2;
  const int across = shape > 1 ? kLong : kShort, down = shape > 1 ? kShort : kLong;
  std::vector<Sample> out;
  out.reserve(static_cast<std::size_t>(width) * height / 4 + width + height);
  for (int y = 0; y < height; y += 2)
    for (int x = 0; x < width; x += 2) {
      Sample s;
      at(x0 + x, y0 + y, s.v);
      s.cell = y * down / height * across + x * across / width;
      out.push_back(s);
    }
  return out;
}

// The smooth rising curve that takes one spread of brightness to the other.
// Pairing by rank does not mind small shifts between the pictures.
std::vector<double> fitCurve(const Bins& from, const Bins& to, const std::vector<double>& prior) {
  std::vector<std::vector<double>> a(kKnots, std::vector<double>(kKnots, 0.0));
  std::vector<double> d(kKnots, 0.0);
  double before = 0, reached = to[0];
  for (int i = 0, other = 0; i < kBins; i++) {
    if (from[i] == 0) continue;
    const double rank = before + from[i] / 2, w = from[i];
    before += w;
    while (other < kBins - 1 && reached < rank) reached += to[++other];
    const double at = static_cast<double>(i) / (kBins - 1) * (kKnots - 1);
    const int k = std::min(kKnots - 2, static_cast<int>(at));
    const double f = at - k, want = static_cast<double>(other) / (kBins - 1) - (prior[k] + (prior[k + 1] - prior[k]) * f);
    a[k][k] += w * (1 - f) * (1 - f);
    a[k][k + 1] += w * f * (1 - f);
    a[k + 1][k] += w * f * (1 - f);
    a[k + 1][k + 1] += w * f * f;
    d[k] += w * (1 - f) * want;
    d[k + 1] += w * f * want;
  }
  for (int k = 1; k + 1 < kKnots; k++) {  // keep it smooth
    const double c[3] = {1, -2, 1};
    for (int p = 0; p < 3; p++)
      for (int q = 0; q < 3; q++) a[k - 1 + p][k - 1 + q] += 0.01 * c[p] * c[q];
  }
  for (int k = 0; k < kKnots; k++) a[k][k] += 1e-5;
  a[0][0] += 10;  // black stays black
  a[kKnots - 1][kKnots - 1] += 0.05;
  solve(a, d);
  std::vector<double> knots(kKnots);
  for (int k = 0; k < kKnots; k++) knots[k] = std::clamp(prior[k] + d[k], 0.0, 1.0);
  knots[kKnots - 1] = std::max(knots[kKnots - 1], 0.97);
  for (int k = 1; k < kKnots; k++) knots[k] = std::max(knots[k], knots[k - 1] + 0.002);
  for (int k = 0; k < kKnots; k++) knots[k] = std::min(knots[k], 1.0 - (kKnots - 1 - k) * 1e-4);
  return knots;
}

// The matrix that takes the scene's colours to the wanted ones and leaves grey
// alone. Stays near the measured colours unless the picture says otherwise.
Mat3 fitMatrix(const std::vector<Cell>& scene, const std::vector<Cell>& wanted) {
  Mat3 fitted;
  // A lens correction in the camera moves edges. Places that do not match at
  // all lose their say after the first pass.
  for (int pass = 0; pass < 4; pass++) {
    Mat3 next;
    for (int c = 0; c < 3; c++) {
      const int j = (c + 1) % 3, k = (c + 2) % 3;
      double m00 = 0, m01 = 0, m11 = 0, r0 = 0, r1 = 0, total = 0;
      for (std::size_t i = 0; i < scene.size(); i++) {
        const double* s = scene[i].v;
        const double light = luma(static_cast<float>(s[0]), static_cast<float>(s[1]), static_cast<float>(s[2]));
        if (wanted[i].weight <= 0 || light < 0.003) continue;
        const auto now = fitted * std::array<double, 3>{s[0], s[1], s[2]};
        double off = 0;
        for (int q = 0; q < 3; q++) off += std::abs(wanted[i].v[q] / wanted[i].weight - now[q]);
        const double w = 1 / (light + 0.02), trust = pass == 0 ? 1 : 1 / (1 + std::pow(off / (0.15 * light + 0.002), 2));
        const double p = (s[j] - s[c]) * w, q = (s[k] - s[c]) * w, want = (wanted[i].v[c] / wanted[i].weight - s[c]) * w;
        m00 += trust * p * p, m01 += trust * p * q, m11 += trust * q * q, r0 += trust * p * want, r1 += trust * q * want;
        total += trust;
      }
      const double ridge = 0.04 * total + 1e-9;
      m00 += ridge, m11 += ridge;
      const double det = m00 * m11 - m01 * m01;
      const double x = std::clamp((r0 * m11 - r1 * m01) / det, -0.45, 0.45), y = std::clamp((r1 * m00 - r0 * m01) / det, -0.45, 0.45);
      next(c, j) = x;
      next(c, k) = y;
      next(c, c) = 1 - x - y;
    }
    fitted = next;
  }
  return fitted;
}

// What the camera does to single hues beyond curve and matrix: its film look.
// `ours` and `theirs` are the same places as displayed light.
std::vector<StartLook::Hue> fitHues(const std::vector<Cell>& ours, const std::vector<Cell>& theirs) {
  constexpr int count = 24;
  constexpr double pi = 3.14159265358979;
  struct Sum {
    double weight = 0, turn = 0, fill = 0, light = 0;
  };
  std::vector<Sum> sums(count);
  for (std::size_t i = 0; i < ours.size(); i++) {
    if (theirs[i].weight <= 0) continue;
    float a[3], b[3], own[3], other[3];
    for (int c = 0; c < 3; c++) a[c] = static_cast<float>(ours[i].v[c]), b[c] = static_cast<float>(theirs[i].v[c] / theirs[i].weight);
    toOklab(a, own);
    toOklab(b, other);
    const double c0 = std::hypot(own[1], own[2]), c1 = std::hypot(other[1], other[2]);
    if (c0 < 0.02 || c1 < 0.01 || own[0] < 0.12 || own[0] > 0.96) continue;
    const double hue = std::atan2(own[2], own[1]);
    double turn = std::atan2(other[2], other[1]) - hue;
    turn -= 2 * pi * std::round(turn / (2 * pi));
    const double lighter = other[0] / own[0] - 1;
    if (std::abs(turn) > 0.7 || std::abs(lighter) > 0.25) continue;  // not the same thing
    const double w = std::min(1.0, c0 / 0.10) / (1 + std::pow(lighter / 0.08, 2));
    double at = hue / (2 * pi) * count;
    if (at < 0) at += count;
    const int k = static_cast<int>(at);
    const double f = at - k;
    for (const auto& [bin, share] : {std::pair<int, double>{k % count, 1 - f}, {(k + 1) % count, f}}) {
      Sum& s = sums[bin];
      s.weight += w * share;
      s.turn += w * share * turn;
      s.fill += w * share * std::clamp(c1 / c0 - 1, -0.7, 1.2);
      s.light += w * share * lighter / (0.42 - 0.22 * own[0]);
    }
  }
  // Hues the picture hardly has borrow from their neighbours and stay near none.
  std::vector<StartLook::Hue> hues(count);
  for (int k = 0; k < count; k++) {
    Sum s;
    for (int d = -2; d <= 2; d++) {
      const Sum& n = sums[(k + d + count) % count];
      const double share = d == 0 ? 1 : std::abs(d) == 1 ? 0.5 : 0.12;
      s.weight += share * n.weight, s.turn += share * n.turn, s.fill += share * n.fill, s.light += share * n.light;
    }
    const double total = s.weight + 6;
    hues[k] = {static_cast<float>(std::clamp(s.turn / total, -0.45, 0.45)), static_cast<float>(std::clamp(s.fill / total, -0.5, 0.8)), static_cast<float>(std::clamp(s.light / total, -0.5, 0.5))};
  }
  return hues;
}

}  // namespace

StartLook startLook(const Photo& photo, const std::uint8_t* rgb, int width, int height) {
  if (!rgb) return lookOf(usualKnots(0.6), Mat3());
  std::size_t pick = 0;
  while (pick + 1 < photo.levels.size() && std::max(photo.levels[pick + 1]->width, photo.levels[pick + 1]->height) >= std::max(width, height)) pick++;
  const Level& level = *photo.levels[pick];
  const double own = static_cast<double>(level.width) / level.height, other = static_cast<double>(width) / height;
  if ((own > 1) != (other > 1)) return lookOf(usualKnots(0.6), Mat3());
  const double shape = own > 1 ? std::min(own, other) : std::max(own, other);

  const auto scene = samplesOf(level.width, level.height, shape, [&](int x, int y, float* v) {
    const std::uint16_t* p = level.row(y) + static_cast<std::size_t>(x) * 3;
    for (int c = 0; c < 3; c++) v[c] = static_cast<float>(p[c]) * p[c] * kDecodeStored;
  });
  const Mat3 toWorking = inverse(rec2020ToXyz()) * srgbToXyz();
  double decode[256];
  for (int i = 0; i < 256; i++) decode[i] = decodeGamma(i / 255.0);
  const auto shown = samplesOf(width, height, shape, [&](int x, int y, float* v) {
    const std::uint8_t* p = rgb + (static_cast<std::size_t>(y) * width + x) * 3;
    const auto t = toWorking * std::array<double, 3>{decode[p[0]], decode[p[1]], decode[p[2]]};
    for (int c = 0; c < 3; c++) v[c] = static_cast<float>(std::clamp(t[c], 0.0, 1.0));
  });
  std::vector<Cell> sceneCells(static_cast<std::size_t>(kLong) * kShort);
  for (const Sample& s : scene) {
    Cell& cell = sceneCells[s.cell];
    for (int c = 0; c < 3; c++) cell.v[c] += s.v[c];
    cell.weight++;
  }
  for (Cell& c : sceneCells)
    for (double& v : c.v) v /= std::max(1.0, c.weight);

  static const Curve1D& encode = *new Curve1D(Curve1D::make([](double x) { return encodeGamma(x); }));
  const auto spread = [&](const std::vector<Sample>& samples, const Mat3& matrix) {
    float m[3];
    for (int c = 0; c < 3; c++) m[c] = static_cast<float>(0.2627 * matrix(0, c) + 0.6780 * matrix(1, c) + 0.0593 * matrix(2, c));
    Bins bins(kBins, 0.0);
    for (const Sample& s : samples) bins[static_cast<int>(encode(std::clamp(m[0] * s.v[0] + m[1] * s.v[1] + m[2] * s.v[2], 0.0f, 1.0f)) * (kBins - 1))] += 1.0 / static_cast<double>(samples.size());
    return bins;
  };

  // The curve first, then colours against that curve, then both once more.
  const Bins target = spread(shown, Mat3());
  const std::vector<double> prior = usualKnots(std::clamp(std::log2(middleOf(target) / middleOf(spread(scene, Mat3()))), 0.0, 2.5));
  Mat3 matrix;
  std::vector<double> knots = fitCurve(spread(scene, matrix), target, prior);
  for (int round = 0; round < 2; round++) {
    // What light would the camera's picture have had before this curve? The curve
    // moves the strongest and the weakest channel; undo exactly that.
    const auto table = tableOf(knots);
    const Curve1D undo = Curve1D::make([&](double light) {
      const auto k = std::lower_bound(table.begin(), table.end(), static_cast<float>(encodeGamma(light))) - table.begin();
      return decodeGamma(std::min(1.0, static_cast<double>(k) / static_cast<double>(table.size() - 1)));
    });
    std::vector<Cell> wanted(sceneCells.size());
    for (const Sample& s : shown) {
      Cell& cell = wanted[s.cell];
      const float hi = std::max({s.v[0], s.v[1], s.v[2]}), lo = std::min({s.v[0], s.v[1], s.v[2]});
      if (hi > 0.85f) cell.weight = -1e9;  // white says nothing about colour
      const float hi0 = undo(hi), lo0 = undo(lo), k = (hi0 - lo0) / (hi - lo + 1e-9f);
      for (int c = 0; c < 3; c++) cell.v[c] += lo0 + (s.v[c] - lo) * k;
      cell.weight++;
    }
    matrix = fitMatrix(sceneCells, wanted);
    knots = fitCurve(spread(scene, matrix), target, prior);
  }
  StartLook look = lookOf(knots, matrix);

  std::vector<Cell> ours(sceneCells.size()), theirs(sceneCells.size());
  const Curve1D curve = Curve1D::make([&](double x) {
    const double at = std::sqrt(x) * static_cast<double>(look.curve.size() - 1);
    return static_cast<double>(look.curve[static_cast<std::size_t>(at + 0.5)]);
  });
  for (const Sample& s : scene) {
    const auto v = matrix * std::array<double, 3>{s.v[0], s.v[1], s.v[2]};
    float p[3];
    for (int c = 0; c < 3; c++) p[c] = static_cast<float>(std::clamp(v[c], 0.0, 1.0));
    const float hi = std::max({p[0], p[1], p[2]}), lo = std::min({p[0], p[1], p[2]}), newHi = curve(hi), newLo = curve(lo), k = (newHi - newLo) / (hi - lo + 1e-9f);
    for (int c = 0; c < 3; c++) ours[s.cell].v[c] += (newLo + (p[c] - lo) * k) / std::max(1.0, sceneCells[s.cell].weight);
  }
  for (const Sample& s : shown) {
    for (int c = 0; c < 3; c++) theirs[s.cell].v[c] += s.v[c];
    theirs[s.cell].weight++;
  }
  look.hues = fitHues(ours, theirs);
  return look;
}

}  // namespace flux
