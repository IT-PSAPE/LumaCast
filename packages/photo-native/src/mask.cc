#include "mask.h"

#include <array>

#include "stroke.h"

namespace flux {
namespace {

// Places are measured in "reach" units here: the longer edge of the photo is 1
// on both axes, so circles are circles and lengths compare directly.

// Output pixel -> place, as one projective matrix.
struct Placer {
  std::array<double, 9> m{};
  double ax = 1, ay = 1;  // reach units per image unit
  float pixel = 1;        // reach units per output pixel

  explicit Placer(const ViewMap& map) {
    const double longer = std::max(map.image.width, map.image.height);
    ax = map.image.width / longer;
    ay = map.image.height / longer;
    pixel = static_cast<float>(1 / std::max(1e-9, map.pixelsPerImageUnit));
    // Solve from the pictures of four far-apart pixels.
    const double w = map.outWidth, h = map.outHeight, x0 = -map.originX, y0 = -map.originY;
    double px[4], py[4];
    const double sx[4] = {x0, x0 + w, x0 + w, x0}, sy[4] = {y0, y0, y0 + h, y0 + h};
    for (int i = 0; i < 4; i++) {
      double ix, iy;
      map.toImage(sx[i], sy[i], ix, iy);
      px[i] = ix * ax;
      py[i] = iy * ay;
    }
    // Unit square to quadrilateral, then pixels to the unit square.
    const double dx1 = px[1] - px[2], dx2 = px[3] - px[2], dx3 = px[0] - px[1] + px[2] - px[3];
    const double dy1 = py[1] - py[2], dy2 = py[3] - py[2], dy3 = py[0] - py[1] + py[2] - py[3];
    const double det = dx1 * dy2 - dx2 * dy1;
    const double g = det != 0 ? (dx3 * dy2 - dx2 * dy3) / det : 0, k = det != 0 ? (dx1 * dy3 - dx3 * dy1) / det : 0;
    const double u[9] = {px[1] - px[0] + g * px[1], px[3] - px[0] + k * px[3], px[0],
                         py[1] - py[0] + g * py[1], py[3] - py[0] + k * py[3], py[0], g, k, 1};
    for (int r = 0; r < 3; r++) {
      m[r * 3] = u[r * 3] / w;
      m[r * 3 + 1] = u[r * 3 + 1] / h;
      m[r * 3 + 2] = u[r * 3 + 2] - u[r * 3] / w * x0 - u[r * 3 + 1] / h * y0;
    }
  }

  Vec at(double x, double y) const {
    const double d = 1 / (m[6] * x + m[7] * y + m[8]);
    return {static_cast<float>((m[0] * x + m[1] * y + m[2]) * d), static_cast<float>((m[3] * x + m[4] * y + m[5]) * d)};
  }
  // The middles of `n` pixels starting at (x, y).
  void run(int x, int y, int n, float* px, float* py) const {
    const double yy = y + 0.5;
    const double a = m[1] * yy + m[2], b = m[4] * yy + m[5], c = m[7] * yy + m[8];
    if (std::abs(m[6]) < 1e-12) {
      const double d = 1 / c;
      for (int i = 0; i < n; i++) {
        const double xx = x + i + 0.5;
        px[i] = static_cast<float>((m[0] * xx + a) * d);
        py[i] = static_cast<float>((m[3] * xx + b) * d);
      }
      return;
    }
    for (int i = 0; i < n; i++) {
      const double xx = x + i + 0.5, d = 1 / (m[6] * xx + c);
      px[i] = static_cast<float>((m[0] * xx + a) * d);
      py[i] = static_cast<float>((m[3] * xx + b) * d);
    }
  }
  Vec place(const Point& p) const { return {static_cast<float>(p.x * ax), static_cast<float>(p.y * ay)}; }
};

// Every shape writes its strength for one tile: n x rows pixels from (x0, y0).
constexpr int kTile = 32;
struct Tile {
  int x0 = 0, y0 = 0, w = 0, h = 0;
  Vec middle;
  float reach = 0;  // middle to the farthest corner
  float px[kTile * kTile], py[kTile * kTile];
};

struct LinearShape {
  Vec from, dir;
  float scale = 0;

  LinearShape(const MaskShapeDef& s, const Placer& p) : from(p.place(s.from)) {
    const Vec to = p.place(s.to);
    dir = {to.x - from.x, to.y - from.y};
    const float len2 = dir.x * dir.x + dir.y * dir.y;
    // Shorter than a pixel: a hard edge.
    const float least = p.pixel * p.pixel;
    if (len2 < 1e-14f) dir = {0, 1};
    scale = len2 < 1e-14f ? 1 / p.pixel : 1 / std::max(len2, least);
  }
  void fill(const Tile& t, float* out) const {
    for (int i = 0; i < t.w * t.h; i++) out[i] = 1 - smooth(((t.px[i] - from.x) * dir.x + (t.py[i] - from.y) * dir.y) * scale);
  }
};

struct RadialShape {
  Vec center;
  float cx, sx, cy, sy;  // the turned axes over their radii
  float inner, soft;

  RadialShape(const MaskShapeDef& s, const Placer& p) : center(p.place(s.center)) {
    const double a = s.angle * kPi / 180;
    const double rx = std::max(s.radiusX, 1e-6), ry = std::max(s.radiusY, 1e-6);
    cx = static_cast<float>(std::cos(a) / rx);
    sx = static_cast<float>(std::sin(a) / rx);
    cy = static_cast<float>(std::cos(a) / ry);
    sy = static_cast<float>(std::sin(a) / ry);
    // At least a pixel of softness, centred on the edge.
    const float edge = p.pixel / static_cast<float>(std::min(rx, ry));
    const float feather = static_cast<float>(std::clamp(s.feather / 100, 0.0, 1.0));
    soft = std::max(feather, edge);
    inner = feather > edge ? 1 - feather : 1 - edge / 2;
  }
  void fill(const Tile& t, float* out) const {
    for (int i = 0; i < t.w * t.h; i++) {
      const float x = t.px[i] - center.x, y = t.py[i] - center.y;
      const float u = x * cx + y * sx, v = y * cy - x * sy;
      out[i] = 1 - smooth((std::sqrt(u * u + v * v) - inner) / soft);
    }
  }
};

struct Stroke {
  std::vector<Segment> segments;
  float left, top, right, bottom;
  float radius, inner, soft, flow;
  bool erase;

  Stroke(const BrushStrokeDef& s, const Placer& p) {
    radius = static_cast<float>(s.radius);
    const float feather = static_cast<float>(std::clamp(s.feather / 100, 0.0, 1.0)) * radius;
    soft = std::max(feather, p.pixel);
    inner = feather > p.pixel ? radius - feather : radius - p.pixel / 2;
    radius = inner + soft;
    flow = static_cast<float>(std::clamp(s.flow / 100, 0.0, 1.0));
    erase = s.erase;
    std::vector<Vec> points;
    for (const Point& q : s.points) points.push_back(p.place(q));
    left = top = 1e9f;
    right = bottom = -1e9f;
    for (const Vec& q : points) {
      left = std::min(left, q.x - radius);
      right = std::max(right, q.x + radius);
      top = std::min(top, q.y - radius);
      bottom = std::max(bottom, q.y + radius);
    }
    if (points.empty()) return;
    // Judged against the brush, not the pixels, so every size gets one shape.
    segments = strokeSegments(points, static_cast<float>(s.radius) * 0.02f);
  }
  float strength(float distance) const { return flow * (1 - smooth((distance - inner) / soft)); }
};

struct BrushShape {
  std::vector<Stroke> strokes;

  BrushShape(const MaskShapeDef& s, const Placer& p) {
    for (const BrushStrokeDef& stroke : s.strokes)
      if (!stroke.points.empty()) strokes.emplace_back(stroke, p);
  }
  static void blend(float& v, float s, bool erase) { v = erase ? v * (1 - s) : v + (1 - v) * s; }

  void fill(const Tile& t, float* out) const {
    const int n = t.w * t.h;
    std::fill(out, out + n, 0.f);
    float d2[kTile * kTile];
    std::vector<const Segment*> near;
    std::vector<float> reach;
    for (const Stroke& s : strokes) {
      const Vec c = t.middle;
      if (c.x + t.reach < s.left || c.x - t.reach > s.right || c.y + t.reach < s.top || c.y - t.reach > s.bottom) continue;
      float closest = 1e9f;
      reach.clear();
      for (const Segment& g : s.segments) {
        reach.push_back(std::sqrt(g.distance2(c.x, c.y)));
        closest = std::min(closest, reach.back());
      }
      if (closest - t.reach >= s.radius) continue;
      if (closest + t.reach <= s.inner) {
        for (int i = 0; i < n; i++) blend(out[i], s.flow, s.erase);
        continue;
      }
      near.clear();
      const float limit = std::min(closest + 2 * t.reach, s.radius + t.reach);
      for (std::size_t i = 0; i < reach.size(); i++)
        if (reach[i] <= limit) near.push_back(&s.segments[i]);
      std::fill(d2, d2 + n, 1e9f);
      for (const Segment* seg : near) {
        const Segment g = *seg;
        for (int i = 0; i < n; i++) d2[i] = std::min(d2[i], g.distance2(t.px[i], t.py[i]));
      }
      for (int i = 0; i < n; i++) blend(out[i], s.strength(std::sqrt(d2[i])), s.erase);
    }
  }
};

struct LuminanceShape {
  const Plane& luma;
  float min, max, fade;

  LuminanceShape(const MaskShapeDef& s, const Plane& l) : luma(l) {
    min = static_cast<float>(std::min(s.min, s.max));
    max = static_cast<float>(std::max(s.min, s.max));
    // 100 fades over half the range. A hard cut would show single grains.
    fade = static_cast<float>(0.01 + std::clamp(s.feather / 100, 0.0, 1.0) * 0.49);
  }
  void fill(const Tile& t, float* out) const {
    for (int y = 0; y < t.h; y++) {
      const float* row = luma.width >= t.x0 + t.w && luma.height > t.y0 + y ? luma.row(t.y0 + y) + t.x0 : nullptr;
      for (int x = 0; x < t.w; x++) {
        const float v = row ? row[x] : 0;
        const float off = std::max(min - v, v - max);
        out[y * t.w + x] = 1 - smooth(off / fade);
      }
    }
  }
};

}  // namespace

bool maskReadsLuma(const MaskDef& mask) {
  return std::any_of(mask.parts.begin(), mask.parts.end(), [](const MaskPartDef& p) { return p.shape.type == MaskShapeType::Luminance; });
}

Plane rasterizeMask(const MaskDef& mask, const ViewMap& map, int outW, int outH, const Plane& displayedLuma) {
  Plane out(outW, outH);
  const Placer placer(map);
  using Fill = std::function<void(const Tile&, float*)>;
  std::vector<std::pair<bool, Fill>> parts;
  for (const MaskPartDef& p : mask.parts) {
    Fill fill;
    switch (p.shape.type) {
      case MaskShapeType::Linear:
        fill = [s = LinearShape(p.shape, placer)](const Tile& t, float* o) { s.fill(t, o); };
        break;
      case MaskShapeType::Radial:
        fill = [s = RadialShape(p.shape, placer)](const Tile& t, float* o) { s.fill(t, o); };
        break;
      case MaskShapeType::Brush:
        fill = [s = BrushShape(p.shape, placer)](const Tile& t, float* o) { s.fill(t, o); };
        break;
      case MaskShapeType::Luminance:
        fill = [s = LuminanceShape(p.shape, displayedLuma)](const Tile& t, float* o) { s.fill(t, o); };
        break;
    }
    parts.emplace_back(p.subtract, std::move(fill));
  }

  parallelRows((outH + kTile - 1) / kTile, [&](int first, int last) {
    auto tile = std::make_unique<Tile>();
    Tile& t = *tile;
    float total[kTile * kTile], part[kTile * kTile];
    for (int ty = first; ty < last; ty++) {
      t.y0 = ty * kTile;
      t.h = std::min(kTile, outH - t.y0);
      for (t.x0 = 0; t.x0 < outW; t.x0 += kTile) {
        t.w = std::min(kTile, outW - t.x0);
        for (int y = 0; y < t.h; y++) placer.run(t.x0, t.y0 + y, t.w, t.px + y * t.w, t.py + y * t.w);
        t.middle = placer.at(t.x0 + t.w / 2.0, t.y0 + t.h / 2.0);
        t.reach = 0;
        for (int i = 0; i < 4; i++) {
          const Vec c = placer.at(t.x0 + (i & 1 ? t.w : 0), t.y0 + (i & 2 ? t.h : 0));
          t.reach = std::max(t.reach, std::hypot(c.x - t.middle.x, c.y - t.middle.y));
        }
        const int n = t.w * t.h;
        std::fill(total, total + n, 0.f);
        for (const auto& [subtract, fill] : parts) {
          fill(t, part);
          if (subtract)
            for (int i = 0; i < n; i++) total[i] *= 1 - part[i];
          else
            for (int i = 0; i < n; i++) total[i] += (1 - total[i]) * part[i];
        }
        if (mask.invert)
          for (int i = 0; i < n; i++) total[i] = 1 - total[i];
        for (int y = 0; y < t.h; y++) std::copy(total + y * t.w, total + (y + 1) * t.w, out.row(t.y0 + y) + t.x0);
      }
    }
  });
  return out;
}

}  // namespace flux
