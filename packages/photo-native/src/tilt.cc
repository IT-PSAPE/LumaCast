#include "tilt.h"

#include <numeric>

namespace flux {
namespace {

constexpr float kPi = 3.14159265f;

struct Line {
  float x, y;      // middle, from the centre of the picture, longer edge = 1
  float lean;      // degrees clockwise from upright, or from level
  float length;    // longer edge = 1
};

// Groups neighbouring pixels whose edges point the same way and keeps the
// groups that are long and thin.
void findLines(const Plane& p, std::vector<Line>& uprights, std::vector<Line>& levels) {
  const int w = p.width, h = p.height, longer = std::max(w, h);
  std::vector<float> strength(static_cast<std::size_t>(w) * h, 0), across(strength.size()), down(strength.size());  // where the edge of a pixel points
  constexpr float kWeak = 0.09f;  // about 3 levels of 255 from pixel to pixel
  parallelRows(h - 2, [&](int first, int last) {
    for (int y = first + 1; y < last + 1; y++) {
      const float *a = p.row(y - 1), *b = p.row(y), *c = p.row(y + 1);
      for (int x = 1; x < w - 1; x++) {
        const float gx = a[x + 1] - a[x - 1] + 2 * (b[x + 1] - b[x - 1]) + c[x + 1] - c[x - 1];
        const float gy = c[x - 1] - a[x - 1] + 2 * (c[x] - a[x]) + c[x + 1] - a[x + 1];
        const std::size_t i = static_cast<std::size_t>(y) * w + x;
        strength[i] = std::sqrt(gx * gx + gy * gy);
        if (strength[i] <= kWeak) continue;
        const float angle = std::atan2(gy, gx);
        across[i] = std::cos(angle);
        down[i] = std::sin(angle);
      }
    }
  });
  // Strongest first, in coarse steps.
  std::vector<std::vector<int>> order(64);
  for (std::size_t i = 0; i < strength.size(); i++)
    if (strength[i] > kWeak) order[63 - std::min(63, static_cast<int>(strength[i] * 24))].push_back(static_cast<int>(i));
  std::vector<char> used(strength.size(), 0);
  std::vector<int> group;
  const float slack = std::cos(20 * kPi / 180);
  for (const auto& bucket : order)
    for (const int seed : bucket) {
      if (used[seed]) continue;
      // Only near-upright and near-level edges matter.
      const float s = std::abs(down[seed]), c = std::abs(across[seed]);
      if (std::min(s, c) > 0.42f) continue;
      group.assign(1, seed);
      used[seed] = 1;
      float dx = across[seed], dy = down[seed];
      for (std::size_t k = 0; k < group.size() && group.size() < 20000; k++) {
        const int gx = group[k] % w, gy = group[k] / w;
        const float len = std::sqrt(dx * dx + dy * dy);
        for (int v = -1; v <= 1; v++)
          for (int u = -1; u <= 1; u++) {
            const int x = gx + u, y = gy + v;
            if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
            const int i = y * w + x;
            if (used[i] || strength[i] <= kWeak) continue;
            const float ax = across[i], ay = down[i];
            if ((ax * dx + ay * dy) / len < slack) continue;
            used[i] = 1;
            dx += ax;
            dy += ay;
            group.push_back(i);
          }
      }
      if (group.size() < static_cast<std::size_t>(longer) / 25) continue;
      double sum = 0, mx = 0, my = 0;
      for (const int i : group) {
        const double k = strength[i];
        sum += k;
        mx += k * (i % w);
        my += k * (i / w);
      }
      mx /= sum;
      my /= sum;
      double xx = 0, xy = 0, yy = 0;
      for (const int i : group) {
        const double k = strength[i], ex = i % w - mx, ey = i / w - my;
        xx += k * ex * ex;
        xy += k * ex * ey;
        yy += k * ey * ey;
      }
      xx /= sum;
      xy /= sum;
      yy /= sum;
      const double root = std::sqrt((xx - yy) * (xx - yy) / 4 + xy * xy), big = (xx + yy) / 2 + root, small = std::max(0.0, (xx + yy) / 2 - root);
      const double length = std::sqrt(12 * big), width = std::sqrt(12 * small);
      if (length < longer * 0.045 || width > 5 || length < 7 * width) continue;
      double along = 0.5 * std::atan2(2 * xy, xx - yy) * 180 / kPi;  // -90..90, 0 is level, positive falls to the right
      Line line{static_cast<float>((mx - w / 2.0) / longer), static_cast<float>((my - h / 2.0) / longer), 0, static_cast<float>(length / longer)};
      if (std::abs(along) < 22) {
        line.lean = static_cast<float>(along);
        levels.push_back(line);
      } else if (std::abs(along) > 68) {
        line.lean = static_cast<float>(along > 0 ? along - 90 : along + 90);
        uprights.push_back(line);
      }
    }
}

struct Agreement {
  double lean = 0;     // at the middle of the picture
  double spread = 0;   // change of the lean across the picture, from perspective
  double share = 0;    // of all candidate lines, by length
  double length = 0;   // of the agreeing lines together
  double extent = 0;   // how far apart they lie
  int count = 0;
};

// The lean most lines share, allowing it to change evenly across the picture:
// uprights seen from below lean towards each other.
Agreement agree(const std::vector<Line>& lines, bool upright, double maxSpread) {
  Agreement best;
  double total = 0;
  for (const Line& l : lines) total += l.length;
  if (total <= 0) return best;
  const auto at = [&](const Line& l) { return upright ? l.x : l.y; };
  constexpr double width = 0.7;
  double top = 0;
  for (double spread = -maxSpread; spread <= maxSpread + 1e-9; spread += 2)
    for (double lean = -14; lean <= 14; lean += 0.25) {
      double score = 0;
      for (const Line& l : lines) {
        const double off = (l.lean - lean - spread * at(l)) / width;
        if (std::abs(off) < 2) score += l.length * (1 - off * off / 4);
      }
      score *= 1 - 0.006 * std::abs(spread) - 0.004 * std::abs(lean);
      if (score > top) top = score, best.lean = lean, best.spread = spread;
    }
  // Settle on the lines that agree.
  for (int pass = 0; pass < 4; pass++) {
    double s = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    double low = 1, high = -1;
    best.length = 0;
    best.count = 0;
    for (const Line& l : lines) {
      const double x = at(l);
      if (std::abs(l.lean - best.lean - best.spread * x) > 1.1) continue;
      const double k = l.length * l.length;
      s += k;
      sx += k * x;
      sy += k * l.lean;
      sxx += k * x * x;
      sxy += k * x * l.lean;
      low = std::min(low, x);
      high = std::max(high, x);
      best.length += l.length;
      best.count++;
    }
    if (s <= 0) break;
    best.extent = high - low;
    if (maxSpread > 0 && best.extent > 0.25) {
      const double det = s * (sxx + 0.002 * s) - sx * sx;
      best.spread = std::clamp((s * sxy - sx * sy) / det, -maxSpread, maxSpread);
    }
    best.lean = (sy - best.spread * sx) / s;
  }
  best.share = best.length / total;
  return best;
}

}  // namespace

std::optional<double> measureTilt(const Plane& luma) {
  if (luma.width < 64 || luma.height < 64) return std::nullopt;
  std::vector<Line> uprights, levels;
  findLines(luma, uprights, levels);
  const Agreement v = agree(uprights, true, 30), h = agree(levels, false, 0);
  const double tall = static_cast<double>(luma.height) / std::max(luma.width, luma.height);
  // Uprights are the better witness: level lines slope whenever a wall is seen
  // at an angle.
  const bool trustV = v.count >= 4 && v.length > 0.7 * tall && v.share > 0.5 && v.extent > 0.2;
  const bool trustH = h.count >= 5 && h.length > 1.0 && h.share > 0.6 && h.extent > 0.15 * tall;
  double lean = 0;
  if (trustV && trustH && std::abs(v.lean - h.lean) < 1.2) lean = (v.lean * v.length + h.lean * h.length) / (v.length + h.length);
  else if ((trustV && v.share > 0.6) || (v.count >= 12 && v.share > 0.42 && v.length > 0.9 * tall && v.extent > 0.4)) lean = v.lean;
  else if (trustH && h.share > 0.75 && (v.count < 4 || v.share < 0.4)) lean = h.lean;
  else return std::nullopt;
  if (std::abs(lean) > 10) return std::nullopt;
  return std::abs(lean) < 0.25 ? 0.0 : -lean;
}

}  // namespace flux
