#include "heal.h"

#include <array>
#include <limits>

#include "stroke.h"

namespace flux {
namespace {

// Tone is matched on square roots: close to how it is seen, and a shadow
// falling across the picture scales the borrowed texture along with it.
inline float seen(float v) { return v > 0 ? std::sqrt(v) : 0.f; }
inline float unseen(float v) { return v > 0 ? v * v : 0.f; }
inline int reflect(int v, int n) {
  if (v < 0) v = -v - 1;
  if (v >= n) v = 2 * n - 1 - v;
  return std::clamp(v, 0, n - 1);
}

// A spot in the pixels of one level.
struct Region {
  std::vector<Segment> segments;
  float radius = 0;
  float left = 1e9f, top = 1e9f, right = -1e9f, bottom = -1e9f;  // of the points

  Region(const SpotDef& s, int w, int h) {
    radius = static_cast<float>(s.radius * std::max(w, h));
    std::vector<Vec> points;
    for (const Point& p : s.points) {
      const Vec v{static_cast<float>(p.x * w), static_cast<float>(p.y * h)};
      points.push_back(v);
      left = std::min(left, v.x);
      right = std::max(right, v.x);
      top = std::min(top, v.y);
      bottom = std::max(bottom, v.y);
    }
    segments = strokeSegments(points, radius * 0.02f);
  }
  float distance(float x, float y) const {
    float d = 1e18f;
    for (const Segment& s : segments) d = std::min(d, s.distance2(x, y));
    return std::sqrt(d);
  }
  float extent() const { return std::max(right - left, bottom - top) + 2 * radius; }
};

constexpr int kTile = 32;
struct Tile {
  int x0, y0, w, h;
  float distance[kTile * kTile];
  float result[kTile * kTile * 3];
};

// The tiles within `reach` of the line, with each pixel's distance to it.
std::vector<std::unique_ptr<Tile>> tilesAround(const Region& r, float reach, int w, int h) {
  std::vector<std::unique_ptr<Tile>> tiles;
  const int x0 = std::max(0, static_cast<int>(std::floor(r.left - reach))), x1 = std::min(w, static_cast<int>(std::ceil(r.right + reach)));
  const int y0 = std::max(0, static_cast<int>(std::floor(r.top - reach))), y1 = std::min(h, static_cast<int>(std::ceil(r.bottom + reach)));
  std::vector<float> away(r.segments.size());
  std::vector<Segment> near;
  for (int y = y0; y < y1; y += kTile)
    for (int x = x0; x < x1; x += kTile) {
      const int tw = std::min(kTile, x1 - x), th = std::min(kTile, y1 - y);
      const float cx = x + tw / 2.f, cy = y + th / 2.f, corner = std::hypot(tw / 2.f, th / 2.f);
      float closest = 1e9f;
      for (std::size_t i = 0; i < away.size(); i++) {
        away[i] = std::sqrt(r.segments[i].distance2(cx, cy));
        closest = std::min(closest, away[i]);
      }
      if (closest - corner > reach) continue;
      near.clear();
      for (std::size_t i = 0; i < away.size(); i++)
        if (away[i] <= closest + 2 * corner) near.push_back(r.segments[i]);
      auto t = std::make_unique<Tile>();
      t->x0 = x;
      t->y0 = y;
      t->w = tw;
      t->h = th;
      float* d = t->distance;
      std::fill(d, d + tw * th, 1e18f);
      for (const Segment& s : near)
        for (int v = 0; v < th; v++)
          for (int u = 0; u < tw; u++) d[v * tw + u] = std::min(d[v * tw + u], s.distance2(x + u + 0.5f, y + v + 0.5f));
      for (int i = 0; i < tw * th; i++) d[i] = std::sqrt(d[i]);
      tiles.push_back(std::move(t));
    }
  return tiles;
}

// The tone difference between a place and its source, known around the repair
// and spread smoothly across it (a membrane pinned at the rim). Solved on
// cells a fraction of the brush wide, so it costs the same at every size and
// averages the grain away.
class Membrane {
 public:
  Membrane(const Region& r, int w, int h) : region_(r) {
    cell_ = std::max({1.f, r.radius / 6, r.extent() / 512});
    x0_ = r.left - r.radius - 3 * cell_;
    y0_ = r.top - r.radius - 3 * cell_;
    cols_ = static_cast<int>((r.right - r.left + 2 * r.radius) / cell_) + 8;
    rows_ = static_cast<int>((r.bottom - r.top + 2 * r.radius) / cell_) + 8;
    cells_.resize(static_cast<std::size_t>(cols_) * rows_);
    width_ = w;
    height_ = h;
  }
  float reach() const { return region_.radius + 2.5f * cell_; }

  void collect(const Image& img, const std::vector<std::unique_ptr<Tile>>& tiles, int dx, int dy) {
    for (const auto& t : tiles)
      for (int v = 0; v < t->h; v++) {
        const float* here = img.row(t->y0 + v);
        const float* there = img.row(reflect(t->y0 + v + dy, height_));
        for (int u = 0; u < t->w; u++) {
          const float d = t->distance[v * t->w + u];
          Cell& c = at(t->x0 + u, t->y0 + v);
          if (d < region_.radius) {
            c.inside = true;
            continue;
          }
          if (d > reach()) continue;
          const float* a = here + (t->x0 + u) * 3;
          const float* b = there + reflect(t->x0 + u + dx, width_) * 3;
          for (int i = 0; i < 3; i++) c.sum[i] += seen(a[i]) - seen(b[i]);
          c.count += 1;
        }
      }
    solve();
  }

  void sample(float x, float y, float out[3]) const {
    const float gx = (x - x0_) / cell_ - 0.5f, gy = (y - y0_) / cell_ - 0.5f;
    const int ix = static_cast<int>(gx), iy = static_cast<int>(gy);
    const float fx = gx - ix, fy = gy - iy;
    float total = 0;
    out[0] = out[1] = out[2] = 0;
    for (int k = 0; k < 4; k++) {
      const Cell& c = cells_[static_cast<std::size_t>(std::min(iy + (k >> 1), rows_ - 1)) * cols_ + std::min(ix + (k & 1), cols_ - 1)];
      if (!c.inside && c.count <= 0) continue;
      const float weight = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy) + 1e-6f;
      for (int i = 0; i < 3; i++) out[i] += weight * c.value[i];
      total += weight;
    }
    if (total > 0)
      for (int i = 0; i < 3; i++) out[i] /= total;
  }

 private:
  struct Cell {
    float sum[3] = {0, 0, 0};
    float count = 0;
    float value[3] = {0, 0, 0};
    bool inside = false;
  };
  Cell& at(int x, int y) {
    const int cx = std::clamp(static_cast<int>((x + 0.5f - x0_) / cell_), 0, cols_ - 1);
    const int cy = std::clamp(static_cast<int>((y + 0.5f - y0_) / cell_), 0, rows_ - 1);
    return cells_[static_cast<std::size_t>(cy) * cols_ + cx];
  }

  // Forgets the few rim cells that differ quite unlike the rest: there an
  // object beside the spot would bleed its colour into the repair.
  void leaveOutNeighbour() {
    std::vector<int> known;
    for (std::size_t i = 0; i < cells_.size(); i++)
      if (!cells_[i].inside && cells_[i].count > 0) known.push_back(static_cast<int>(i));
    if (known.size() < 12) return;
    const auto median = [](std::vector<float> v) {
      std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
      return v[v.size() / 2];
    };
    std::vector<float> off(known.size(), 0.f), v(known.size());
    for (int i = 0; i < 3; i++) {
      for (std::size_t k = 0; k < known.size(); k++) v[k] = cells_[known[k]].sum[i] / cells_[known[k]].count;
      const float middle = median(v);
      for (std::size_t k = 0; k < known.size(); k++) off[k] = std::max(off[k], std::abs(v[k] - middle));
    }
    const float limit = std::max(0.05f, 5 * median(off));
    const auto odd = std::count_if(off.begin(), off.end(), [&](float o) { return o > limit; });
    if (odd * 4 > static_cast<std::ptrdiff_t>(known.size())) return;
    for (std::size_t k = 0; k < known.size(); k++)
      if (off[k] > limit) cells_[known[k]] = Cell{};
  }

  void solve() {
    double mean[3] = {0, 0, 0}, count = 0;
    const float full = std::max(1.f, cell_ * cell_ * 0.25f);
    std::vector<int> open;
    for (int y = 0; y < rows_; y++)
      for (int x = 0; x < cols_; x++) {
        const int n = y * cols_ + x;
        Cell& c = cells_[n];
        // A cell on the rim counts as known when enough of it lies outside.
        if (c.inside && c.count < full) c.count = 0, c.sum[0] = c.sum[1] = c.sum[2] = 0;
        if (c.count > 0) c.inside = false;
        if (c.inside) open.push_back(n);
      }
    leaveOutNeighbour();
    for (const Cell& c : cells_) {
      for (int i = 0; i < 3; i++) mean[i] += c.sum[i];
      count += c.count;
    }
    for (int i = 0; i < 3; i++) mean[i] = count > 0 ? mean[i] / count : 0;
    // Known cells take a little from their known neighbours: less grain.
    for (int y = 0; y < rows_; y++)
      for (int x = 0; x < cols_; x++) {
        Cell& c = cells_[y * cols_ + x];
        if (c.count <= 0) {
          for (int i = 0; i < 3; i++) c.value[i] = static_cast<float>(mean[i]);
          continue;
        }
        float sum[3] = {0, 0, 0}, total = 0;
        for (int v = std::max(0, y - 1); v <= std::min(rows_ - 1, y + 1); v++)
          for (int u = std::max(0, x - 1); u <= std::min(cols_ - 1, x + 1); u++) {
            const Cell& o = cells_[v * cols_ + u];
            for (int i = 0; i < 3; i++) sum[i] += o.sum[i];
            total += o.count;
          }
        for (int i = 0; i < 3; i++) c.value[i] = sum[i] / total;
      }
    for (int pass = 0; pass < 60; pass++)
      for (const int n : open) {
        const int x = n % cols_, y = n / cols_;
        float sum[3] = {0, 0, 0};
        int around = 0;
        const auto add = [&](int m) {
          const Cell& o = cells_[m];
          if (!o.inside && o.count <= 0) return;
          for (int i = 0; i < 3; i++) sum[i] += o.value[i];
          around++;
        };
        if (x > 0) add(n - 1);
        if (x < cols_ - 1) add(n + 1);
        if (y > 0) add(n - cols_);
        if (y < rows_ - 1) add(n + cols_);
        if (around)
          for (int i = 0; i < 3; i++) cells_[n].value[i] += 1.6f * (sum[i] / around - cells_[n].value[i]);
      }
  }

  const Region& region_;
  float cell_, x0_, y0_;
  int cols_, rows_, width_, height_;
  std::vector<Cell> cells_;
};

void applySpot(Image& img, const SpotDef& spot, const Point& source) {
  const Region region(spot, img.width, img.height);
  const int dx = static_cast<int>(std::lround(source.x * img.width)), dy = static_cast<int>(std::lround(source.y * img.height));
  const float feather = static_cast<float>(std::clamp(spot.feather / 100, 0.0, 1.0)) * region.radius;
  const float soft = std::max(1.f, feather), inner = feather > 1 ? region.radius - feather : region.radius - 0.5f;
  const float opacity = static_cast<float>(std::clamp(spot.opacity / 100, 0.0, 1.0));
  if (opacity <= 0 || inner + soft <= 0) return;

  Membrane membrane(region, img.width, img.height);
  auto tiles = tilesAround(region, spot.clone ? inner + soft : std::max(membrane.reach(), inner + soft), img.width, img.height);
  if (!spot.clone) membrane.collect(img, tiles, dx, dy);

  const auto repair = [&](Tile& t) {
    for (int v = 0; v < t.h; v++) {
      const float* here = img.row(t.y0 + v) + t.x0 * 3;
      const float* there = img.row(reflect(t.y0 + v + dy, img.height));
      for (int u = 0; u < t.w; u++) {
        const float alpha = opacity * (1 - smooth((t.distance[v * t.w + u] - inner) / soft));
        const float* a = here + u * 3;
        float* out = t.result + (v * t.w + u) * 3;
        if (alpha <= 0) {
          std::copy(a, a + 3, out);
          continue;
        }
        const float* b = there + reflect(t.x0 + u + dx, img.width) * 3;
        float lift[3] = {0, 0, 0};
        if (!spot.clone) membrane.sample(t.x0 + u + 0.5f, t.y0 + v + 0.5f, lift);
        for (int i = 0; i < 3; i++) {
          const float from = seen(a[i]);
          out[i] = unseen(from + alpha * (seen(b[i]) + lift[i] - from));
        }
      }
    }
  };
  // Results go in afterwards: the source may lie inside the repair.
  const auto store = [&](const Tile& t) {
    for (int v = 0; v < t.h; v++) std::copy(t.result + v * t.w * 3, t.result + (v + 1) * t.w * 3, img.row(t.y0 + v) + t.x0 * 3);
  };
  const int count = static_cast<int>(tiles.size());
  if (count < 16) {
    for (auto& t : tiles) repair(*t);
    for (auto& t : tiles) store(*t);
  } else {
    parallelRows(count, [&](int a, int b) {
      for (int i = a; i < b; i++) repair(*tiles[i]);
    });
    parallelRows(count, [&](int a, int b) {
      for (int i = a; i < b; i++) store(*tiles[i]);
    });
  }
}

// ---- Choosing a source ----------------------------------------------------

// The neighbourhood of a spot, reduced so the brush is about 8 cells wide.
struct Neighbourhood {
  int x0 = 0, y0 = 0, w = 0, h = 0;
  float cell = 1;
  struct Cell {
    float color[3];
    float detail;  // how busy it is, as seen
  };
  std::vector<Cell> cells;
  std::vector<char> taken;  // blemishes, this one included

  const Cell& at(int x, int y) const { return cells[static_cast<std::size_t>(y) * w + x]; }
};

Neighbourhood lookAround(const Image& img, const Region& r, float reach) {
  Neighbourhood n;
  const float left = std::max(0.f, r.left - r.radius - reach), top = std::max(0.f, r.top - r.radius - reach);
  const float right = std::min<float>(static_cast<float>(img.width), r.right + r.radius + reach);
  const float bottom = std::min<float>(static_cast<float>(img.height), r.bottom + r.radius + reach);
  const int step = std::max(1, static_cast<int>(std::lround(std::max(r.radius / 8, std::max(right - left, bottom - top) / 400))));
  n.cell = static_cast<float>(step);
  n.x0 = static_cast<int>(left);
  n.y0 = static_cast<int>(top);
  n.w = std::max(0, static_cast<int>(right) - n.x0) / step;
  n.h = std::max(0, static_cast<int>(bottom) - n.y0) / step;
  n.cells.resize(static_cast<std::size_t>(n.w) * n.h);
  n.taken.assign(n.cells.size(), 0);
  std::vector<float> spread(n.cells.size());
  parallelRows(n.h, [&](int first, int last) {
    for (int y = first; y < last; y++)
      for (int x = 0; x < n.w; x++) {
        double sum[3] = {0, 0, 0}, l1 = 0, l2 = 0;
        for (int v = 0; v < step; v++) {
          const float* p = img.row(n.y0 + y * step + v) + (n.x0 + x * step) * 3;
          for (int u = 0; u < step; u++, p += 3) {
            const float s[3] = {seen(p[0]), seen(p[1]), seen(p[2])};
            for (int i = 0; i < 3; i++) sum[i] += s[i];
            const float l = (s[0] + 2 * s[1] + s[2]) / 4;
            l1 += l;
            l2 += l * l;
          }
        }
        const double k = 1.0 / (step * step);
        auto& c = n.cells[static_cast<std::size_t>(y) * n.w + x];
        for (int i = 0; i < 3; i++) c.color[i] = static_cast<float>(sum[i] * k);
        spread[static_cast<std::size_t>(y) * n.w + x] = static_cast<float>(std::max(0.0, l2 * k - l1 * k * l1 * k));
      }
  });
  for (int y = 0; y < n.h; y++)
    for (int x = 0; x < n.w; x++) {
      const auto& a = n.at(std::max(0, x - 1), y);
      const auto& b = n.at(std::min(n.w - 1, x + 1), y);
      const auto& c = n.at(x, std::max(0, y - 1));
      const auto& d = n.at(x, std::min(n.h - 1, y + 1));
      float e = spread[static_cast<std::size_t>(y) * n.w + x];
      for (int i = 0; i < 3; i++) e += ((a.color[i] - b.color[i]) * (a.color[i] - b.color[i]) + (c.color[i] - d.color[i]) * (c.color[i] - d.color[i])) / 12;
      n.cells[static_cast<std::size_t>(y) * n.w + x].detail = e;
    }
  return n;
}

struct Sample {
  int x, y;
  float u, v;  // centred and scaled, for fitting a slope
};

// At most `limit` of them, evenly picked.
void thin(std::vector<Sample>& s, std::size_t limit) {
  if (s.size() <= limit) return;
  std::vector<Sample> out;
  for (std::size_t i = 0; i < limit; i++) out.push_back(s[i * s.size() / limit]);
  s = std::move(out);
}

class SourceSearch {
 public:
  SourceSearch(const Neighbourhood& n, const Region& r) : n_(n) {
    const float cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, scale = r.extent() / 2;
    const float rim = std::max(r.radius * 1.6f, r.radius + 1.5f * n.cell);
    std::vector<float> gap;  // from the spot's edge, for each rim cell
    for (int y = 0; y < n.h; y++)
      for (int x = 0; x < n.w; x++) {
        const float px = n.x0 + (x + 0.5f) * n.cell, py = n.y0 + (y + 0.5f) * n.cell;
        if (px < r.left - rim || px > r.right + rim || py < r.top - rim || py > r.bottom + rim) continue;
        const float d = r.distance(px, py);
        if (d > rim) continue;
        const Sample s{x, y, (px - cx) / scale, (py - cy) / scale};
        if (d < r.radius) inside_.push_back(s);
        else if (!n.taken[static_cast<std::size_t>(y) * n.w + x]) {
          rim_.push_back(s);
          gap.push_back(d - r.radius);
        }
      }
    leaveOutNeighbour(gap);
    if (inside_.empty()) {
      const int x = std::clamp(static_cast<int>((cx - n.x0) / n.cell), 0, std::max(0, n.w - 1));
      const int y = std::clamp(static_cast<int>((cy - n.y0) / n.cell), 0, std::max(0, n.h - 1));
      inside_.push_back({x, y, 0, 0});
    }
    thin(inside_, 160);
    thin(rim_, 320);
    for (const Sample& s : rim_) {
      const double b[3] = {1, s.u, s.v};
      for (int i = 0; i < 3; i++)
        for (int j = 0; j < 3; j++) fit_[i][j] += b[i] * b[j];
    }
    if (!rim_.empty()) {
      // `most_` leaves out the busiest tenth: an object that only touches the rim.
      std::vector<float> detail;
      for (const Sample& s : rim_) detail.push_back(n.at(s.x, s.y).detail);
      std::sort(detail.begin(), detail.end());
      const std::size_t most = detail.size() * 9 / 10;
      double sum = 0;
      for (std::size_t i = 0; i < most; i++) sum += detail[i];
      most_ = static_cast<float>(std::sqrt(sum / std::max<std::size_t>(1, most)));
      for (std::size_t i = most; i < detail.size(); i++) sum += detail[i];
      all_ = static_cast<float>(std::sqrt(sum / detail.size()));
      peak_ = std::sqrt(detail[std::min(most, detail.size() - 1)]);
      // Sky, a wall, a curtain: the same everywhere around the spot.
      plain_ = peak_ < 2.2f * std::sqrt(detail[detail.size() / 2]) + 0.002f;
    }
    invert();
    palette_ = rim_;
    thin(palette_, 48);
    probe_ = inside_;
    thin(probe_, 64);
  }

  // How far the source's colours are from any colour around the spot. Slower
  // than `cost`, so only the better candidates are asked.
  float strangeness(int dx, int dy) const {
    double total = 0;
    for (const Sample& s : probe_) {
      const int x = s.x + dx, y = s.y + dy;
      if (x < 0 || y < 0 || x >= n_.w || y >= n_.h) continue;
      const float* c = n_.at(x, y).color;
      float nearest = 1e9f;
      for (const Sample& p : palette_) {
        const float* o = n_.at(p.x, p.y).color;
        nearest = std::min(nearest, (c[0] - o[0]) * (c[0] - o[0]) + (c[1] - o[1]) * (c[1] - o[1]) + (c[2] - o[2]) * (c[2] - o[2]));
      }
      total += nearest;
    }
    return static_cast<float>(total / probe_.size());
  }

  bool usable() const { return rim_.size() >= 6; }

  // Lower is better. `overlap` is the share of the source that is spoilt.
  float cost(int dx, int dy, float& overlap) const {
    int bad = 0;
    double detail = 0;
    std::array<float, 8> top{};  // the busiest cells, to notice something small
    for (const Sample& s : inside_) {
      const int x = s.x + dx, y = s.y + dy;
      if (x < 0 || y < 0 || x >= n_.w || y >= n_.h || n_.taken[static_cast<std::size_t>(y) * n_.w + x]) {
        bad++;
        continue;
      }
      const float e = n_.at(x, y).detail;
      detail += e;
      if (e > top[0]) {
        top[0] = e;
        for (std::size_t i = 1; i < top.size() && top[i] < top[i - 1]; i++) std::swap(top[i], top[i - 1]);
      }
    }
    overlap = static_cast<float>(bad) / inside_.size();
    if (overlap > 0.5f) return std::numeric_limits<float>::max();
    double sum[3][3] = {}, squares = 0;
    std::size_t used = 0;
    for (const Sample& s : rim_) {
      const int x = s.x + dx, y = s.y + dy;
      if (x < 0 || y < 0 || x >= n_.w || y >= n_.h) continue;
      const float* a = n_.at(s.x, s.y).color;
      const float* b = n_.at(x, y).color;
      for (int i = 0; i < 3; i++) {
        const float d = a[i] - b[i];
        squares += d * d;
        sum[i][0] += d;
        sum[i][1] += d * s.u;
        sum[i][2] += d * s.v;
      }
      used++;
    }
    if (used < rim_.size() * 3 / 4) return std::numeric_limits<float>::max();
    // The membrane takes care of an even difference and of a slope. What is
    // left shows as broken edges.
    double explained = 0, offset = 0, slope = 0;
    for (int i = 0; i < 3; i++) {
      double k[3] = {0, 0, 0};
      for (int j = 0; j < 3; j++)
        for (int l = 0; l < 3; l++) k[j] += inverse_[j][l] * sum[i][l];
      for (int j = 0; j < 3; j++) explained += k[j] * sum[i][j];
      offset += k[0] * k[0];
      slope += k[1] * k[1] + k[2] * k[2];
    }
    const double left = std::max(0.0, squares - explained) / used;
    const double busy = std::sqrt(detail / std::max<std::size_t>(1, inside_.size() - bad));
    const double over = std::max(0.0, busy - all_), under = std::max(0.0, most_ - busy);
    const double texture = 3 * over * over + 1.5 * under * under;
    // On plain ground the source must be as plain: any mark in it would show.
    const std::size_t rank = plain_ ? 2 : std::min(top.size(), 1 + inside_.size() / 20);
    const double peak = std::max(0.0, std::sqrt(top[top.size() - rank]) - (plain_ ? 1.2 : 1.5) * std::max(peak_, all_));
    const double away = std::hypot(dx, dy) / std::max(n_.w, n_.h);
    return static_cast<float>(left + 0.2 * offset + 0.2 * slope + texture + (plain_ ? 6 : 0.5) * peak * peak + 6e-4 * away + 0.02 * overlap);
  }

 private:
  // A thing standing beside a spot on plain ground says nothing about what
  // lies under the spot. A line or an edge that runs through does: it meets
  // the rim in two places, or takes up much of it.
  void leaveOutNeighbour(const std::vector<float>& gap) {
    if (rim_.size() < 24) return;
    std::vector<float> detail;
    for (const Sample& s : rim_) detail.push_back(n_.at(s.x, s.y).detail);
    std::vector<float> sorted = detail;
    std::nth_element(sorted.begin(), sorted.begin() + sorted.size() / 2, sorted.end());
    const float busy = std::max(sorted[sorted.size() / 2] * 6, 1e-3f);
    std::vector<int> group(rim_.size(), -1), open;
    std::vector<std::size_t> size;
    std::vector<char> touches;
    for (std::size_t i = 0; i < rim_.size(); i++) {
      if (group[i] >= 0 || detail[i] <= busy) continue;
      const int g = static_cast<int>(size.size());
      size.push_back(0);
      touches.push_back(0);
      group[i] = g;
      open.assign(1, static_cast<int>(i));
      while (!open.empty()) {
        const int k = open.back();
        open.pop_back();
        size[g]++;
        if (gap[k] < 1.2f * n_.cell) touches[g] = 1;
        for (std::size_t j = 0; j < rim_.size(); j++)
          if (group[j] < 0 && detail[j] > busy && std::abs(rim_[j].x - rim_[k].x) <= 1 && std::abs(rim_[j].y - rim_[k].y) <= 1) {
            group[j] = g;
            open.push_back(static_cast<int>(j));
          }
      }
    }
    std::size_t meeting = 0, out = 0;
    for (std::size_t g = 0; g < size.size(); g++) meeting += touches[g] && size[g] > 2;
    const auto drop = [&](std::size_t i) {
      const int g = group[i];
      return g >= 0 && (!touches[g] || (meeting == 1 && size[g] < rim_.size() / 4));
    };
    for (std::size_t i = 0; i < rim_.size(); i++) out += drop(i);
    if (out == 0 || out > rim_.size() * 2 / 5) return;
    std::vector<Sample> kept;
    for (std::size_t i = 0; i < rim_.size(); i++)
      if (!drop(i)) kept.push_back(rim_[i]);
    rim_ = std::move(kept);
  }

  void invert() {
    double a[3][6] = {};
    for (int i = 0; i < 3; i++) {
      for (int j = 0; j < 3; j++) a[i][j] = fit_[i][j];
      a[i][i] += 1e-6;
      a[i][3 + i] = 1;
    }
    for (int i = 0; i < 3; i++) {
      const double p = a[i][i];
      for (double& v : a[i]) v /= p;
      for (int k = 0; k < 3; k++) {
        if (k == i) continue;
        const double f = a[k][i];
        for (int j = 0; j < 6; j++) a[k][j] -= f * a[i][j];
      }
    }
    for (int i = 0; i < 3; i++)
      for (int j = 0; j < 3; j++) inverse_[i][j] = a[i][3 + j];
  }

  const Neighbourhood& n_;
  std::vector<Sample> inside_, rim_, palette_, probe_;
  double fit_[3][3] = {}, inverse_[3][3] = {};
  float most_ = 0, all_ = 0, peak_ = 0;
  bool plain_ = false;
};

// Lines the source up to the pixel, by the rim alone.
void align(const Image& img, const Region& r, double& ox, double& oy, float start) {
  std::vector<Vec> rim;
  const float reach = std::max(r.radius * 1.35f, r.radius + 2);
  const int step = std::max(1, static_cast<int>(r.extent() / 40));
  for (int y = static_cast<int>(r.top - reach); y < r.bottom + reach; y += step)
    for (int x = static_cast<int>(r.left - reach); x < r.right + reach; x += step) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const float d = r.distance(x + 0.5f, y + 0.5f);
      if (d >= r.radius && d <= reach) rim.push_back({static_cast<float>(x), static_cast<float>(y)});
    }
  if (rim.size() < 8) return;
  const auto cost = [&](int dx, int dy) {
    double sum[3] = {0, 0, 0}, squares = 0;
    for (const Vec& p : rim) {
      const float* a = img.row(static_cast<int>(p.y)) + static_cast<int>(p.x) * 3;
      const float* b = img.row(reflect(static_cast<int>(p.y) + dy, img.height)) + reflect(static_cast<int>(p.x) + dx, img.width) * 3;
      for (int i = 0; i < 3; i++) {
        const double d = seen(a[i]) - seen(b[i]);
        sum[i] += d;
        squares += d * d;
      }
    }
    return squares - (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]) / rim.size();
  };
  int x = static_cast<int>(std::lround(ox)), y = static_cast<int>(std::lround(oy));
  double best = cost(x, y);
  for (int s = std::max(1, static_cast<int>(start / 2)); s >= 1; s /= 2)
    for (int turn = 0; turn < 3; turn++) {
      int bx = x, by = y;
      for (int v = -1; v <= 1; v++)
        for (int u = -1; u <= 1; u++) {
          const double c = u || v ? cost(x + u * s, y + v * s) : best;
          if (c < best * 0.999) best = c, bx = x + u * s, by = y + v * s;
        }
      if (bx == x && by == y) break;
      x = bx;
      y = by;
    }
  ox = x;
  oy = y;
}

}  // namespace

bool findHealSource(const Image& img, const SpotDef& spot, double& dx, double& dy, const std::vector<SpotDef>* others) {
  dx = dy = 0;
  if (spot.points.empty() || img.width < 2 || img.height < 2) return false;
  Region region(spot, img.width, img.height);
  region.radius = std::max(region.radius, 1.5f);  // a speck still needs a rim to compare
  const float reach = region.extent() + 8 * region.radius;
  Neighbourhood n = lookAround(img, region, reach);
  if (n.w < 3 || n.h < 3) return false;

  const auto mark = [&](const Region& r, float grow) {
    const float d = r.radius + grow;
    const int x0 = std::max(0, static_cast<int>((r.left - d - n.x0) / n.cell)), x1 = std::min(n.w - 1, static_cast<int>((r.right + d - n.x0) / n.cell));
    const int y0 = std::max(0, static_cast<int>((r.top - d - n.y0) / n.cell)), y1 = std::min(n.h - 1, static_cast<int>((r.bottom + d - n.y0) / n.cell));
    for (int y = y0; y <= y1; y++)
      for (int x = x0; x <= x1; x++)
        if (r.distance(n.x0 + (x + 0.5f) * n.cell, n.y0 + (y + 0.5f) * n.cell) < d) n.taken[static_cast<std::size_t>(y) * n.w + x] = 1;
  };
  if (others)
    for (const SpotDef& o : *others)
      if (&o != &spot && !o.points.empty()) mark(Region(o, img.width, img.height), 0);
  mark(region, 0);

  const SourceSearch search(n, region);
  if (!search.usable()) return false;
  struct Found {
    float cost, overlap;
    int x, y;
  };
  std::vector<Found> found;
  const int far = static_cast<int>(reach / n.cell), step = std::max({1, static_cast<int>(region.radius / n.cell / 2), far / 24});
  for (int y = -far; y <= far; y += step)
    for (int x = -far; x <= far; x += step) {
      float overlap;
      const float c = search.cost(x, y, overlap);
      if (c < std::numeric_limits<float>::max()) found.push_back({c + (overlap > 0.02f ? 1.f + overlap : 0.f), overlap, x, y});
    }
  if (found.empty()) return false;
  const auto better = [](const Found& a, const Found& b) {
    return a.cost != b.cost ? a.cost < b.cost : (a.y != b.y ? a.y < b.y : a.x < b.x);
  };
  const std::size_t some = std::min<std::size_t>(150, found.size()), top = std::min<std::size_t>(8, some);
  std::partial_sort(found.begin(), found.begin() + some, found.end(), better);
  for (std::size_t i = 0; i < some; i++) found[i].cost += search.strangeness(found[i].x, found[i].y);
  std::partial_sort(found.begin(), found.begin() + top, found.begin() + some, better);
  Found best = found[0];
  for (std::size_t i = 0; i < top; i++) {
    Found f = found[i];
    // Kept from the start: a few cells do not change which material this is.
    const float strange = search.strangeness(f.x, f.y);
    for (int s = std::max(1, step / 2);; s /= 2) {
      for (int turn = 0; turn < 4; turn++) {
        const Found from = f;
        for (int v = -1; v <= 1; v++)
          for (int u = -1; u <= 1; u++) {
            float overlap;
            float c = search.cost(from.x + u * s, from.y + v * s, overlap);
            if (c == std::numeric_limits<float>::max()) continue;
            c += strange + (overlap > 0.02f ? 1.f + overlap : 0.f);
            if (c < f.cost) f = {c, overlap, from.x + u * s, from.y + v * s};
          }
        if (f.x == from.x && f.y == from.y) break;
      }
      if (s <= 1) break;
    }
    if (f.cost < best.cost) best = f;
  }
  double ox = best.x * n.cell, oy = best.y * n.cell;
  align(img, region, ox, oy, n.cell);
  dx = ox / img.width;
  dy = oy / img.height;
  return best.overlap <= 0.02f;
}

std::vector<SpotDef> resolveSpots(const Image& level, const std::vector<SpotDef>& spots) {
  std::vector<SpotDef> out = spots;
  for (std::size_t i = 0; i < spots.size(); i++) {
    if (spots[i].source || spots[i].points.empty()) continue;
    double dx, dy;
    findHealSource(level, spots[i], dx, dy, &spots);
    out[i].source = Point{dx, dy};
  }
  return out;
}

void applySpots(Image& img, const std::vector<SpotDef>& spots) {
  for (const SpotDef& s : spots) {
    if (s.points.empty() || s.radius <= 0) continue;
    if (s.source) {
      applySpot(img, s, *s.source);
      continue;
    }
    double dx, dy;
    findHealSource(img, s, dx, dy, &spots);
    applySpot(img, s, {dx, dy});
  }
}

}  // namespace flux
