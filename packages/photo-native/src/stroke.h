// Distance to a painted line, shared by brushes and repairs.
#pragma once
#include <algorithm>
#include <cmath>
#include <utility>
#include <vector>

namespace flux {

struct Vec {
  float x = 0, y = 0;
};

inline float smooth(float t) {
  t = std::clamp(t, 0.f, 1.f);
  return t * t * (3 - 2 * t);
}

struct Segment {
  Vec a, d;
  float inv = 0;  // 1 / length^2, or 0 for a dot

  float distance2(float x, float y) const {
    const float px = x - a.x, py = y - a.y;
    const float t = std::clamp((px * d.x + py * d.y) * inv, 0.f, 1.f);
    const float ex = px - t * d.x, ey = py - t * d.y;
    return ex * ex + ey * ey;
  }
};

// Leaves out points that a straight line passes within `slack` of.
inline void simplify(const std::vector<Vec>& p, std::size_t first, std::size_t last, float slack, std::vector<char>& keep) {
  std::vector<std::pair<std::size_t, std::size_t>> open{{first, last}};
  while (!open.empty()) {
    const auto [i, j] = open.back();
    open.pop_back();
    if (j <= i + 1) continue;
    const Vec d{p[j].x - p[i].x, p[j].y - p[i].y};
    const float len2 = d.x * d.x + d.y * d.y;
    const Segment s{p[i], d, len2 > 0 ? 1 / len2 : 0};
    float worst = 0;
    std::size_t at = i;
    for (std::size_t k = i + 1; k < j; k++) {
      const float e = s.distance2(p[k].x, p[k].y);
      if (e > worst) worst = e, at = k;
    }
    if (worst <= slack * slack) continue;
    keep[at] = 1;
    open.push_back({i, at});
    open.push_back({at, j});
  }
}

// A line through `points` that strays at most `slack` from them. One point is a dot.
inline std::vector<Segment> strokeSegments(const std::vector<Vec>& points, float slack) {
  std::vector<Segment> out;
  if (points.empty()) return out;
  std::vector<char> keep(points.size(), 0);
  keep.front() = keep.back() = 1;
  simplify(points, 0, points.size() - 1, slack, keep);
  Vec last = points.front();
  for (std::size_t i = 1; i < points.size(); i++) {
    if (!keep[i]) continue;
    const Vec d{points[i].x - last.x, points[i].y - last.y};
    const float len2 = d.x * d.x + d.y * d.y;
    if (len2 > 0) out.push_back({last, d, 1 / len2});
    last = points[i];
  }
  if (out.empty()) out.push_back({points.front(), {}, 0});
  return out;
}

}  // namespace flux
