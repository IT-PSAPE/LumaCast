#include "measure.h"

#include <array>
#include <cstdio>
#include <functional>

#include "color_space.h"
#include "tilt.h"

namespace flux {
namespace {

constexpr int kSharpEdge = 1600;
constexpr int kTiltEdge = 1000;

// Display encoding by table; exact enough for measuring.
class Encoder {
 public:
  Encoder() {
    for (int i = 0; i <= kSize; i++) {
      const double root = static_cast<double>(i) / kSize;
      table_[i] = static_cast<float>(encodeGamma(root * root));
    }
  }
  float operator()(float v) const { return table_[static_cast<int>(std::sqrt(std::clamp(v, 0.f, 1.f)) * kSize + 0.5f)]; }

 private:
  static constexpr int kSize = 8192;
  std::array<float, kSize + 1> table_;
};
const Encoder& encoder() {
  static const Encoder e;
  return e;
}

// Area average, never larger.
Plane reduce(const Plane& in, int edge) {
  const double scale = static_cast<double>(edge) / std::max(in.width, in.height);
  if (scale >= 1) return in;
  Plane out(std::max(1, static_cast<int>(std::lround(in.width * scale))), std::max(1, static_cast<int>(std::lround(in.height * scale))));
  const double sx = static_cast<double>(in.width) / out.width, sy = static_cast<double>(in.height) / out.height;
  Plane lines(out.width, in.height);
  const auto share = [](double from, double to, int i) { return static_cast<float>(std::min<double>(to, i + 1) - std::max<double>(from, i)); };
  parallelRows(in.height, [&](int first, int last) {
    for (int y = first; y < last; y++)
      for (int x = 0; x < out.width; x++) {
        const double a = x * sx, b = std::min<double>(in.width, a + sx);
        float sum = 0;
        for (int u = static_cast<int>(a); u < b; u++) sum += in.row(y)[u] * share(a, b, u);
        lines.row(y)[x] = sum / static_cast<float>(b - a);
      }
  });
  parallelRows(out.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const double a = y * sy, b = std::min<double>(in.height, a + sy);
      float* to = out.row(y);
      for (int v = static_cast<int>(a); v < b; v++) {
        const float k = share(a, b, v) / static_cast<float>(b - a);
        const float* from = lines.row(v);
        for (int x = 0; x < out.width; x++) to[x] += k * from[x];
      }
    }
  });
  return out;
}

Plane blur(const Plane& in, const std::vector<float>& half) {
  const int r = static_cast<int>(half.size()) - 1, w = in.width, h = in.height;
  Plane mid(w, h), out(w, h);
  parallelRows(h, [&](int first, int last) {
    std::vector<float> line(static_cast<std::size_t>(w) + 2 * r);  // edges repeat
    for (int y = first; y < last; y++) {
      const float* p = line.data() + r;
      std::copy(in.row(y), in.row(y) + w, line.begin() + r);
      for (int k = 1; k <= r; k++) line[r - k] = p[0], line[r + w - 1 + k] = p[w - 1];
      float* q = mid.row(y);
      for (int x = 0; x < w; x++) q[x] = half[0] * p[x];
      for (int k = 1; k <= r; k++) {
        const float *a = p - k, *b = p + k;
        for (int x = 0; x < w; x++) q[x] += half[k] * (a[x] + b[x]);
      }
    }
  });
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      float* q = out.row(y);
      for (int x = 0; x < w; x++) q[x] = half[0] * mid.row(y)[x];
      for (int k = 1; k <= r; k++) {
        const float *a = mid.row(std::max(0, y - k)), *b = mid.row(std::min(h - 1, y + k));
        for (int x = 0; x < w; x++) q[x] += half[k] * (a[x] + b[x]);
      }
    }
  });
  return out;
}

// How wide edges are, from how much a known extra blur weakens them. That does
// not depend on contrast, so photos of different scenes compare.
class Sharpness {
 public:
  explicit Sharpness(const Plane& luma) : w_(luma.width), h_(luma.height), columns_((w_ + kCell - 1) / kCell), rows_((h_ + kCell - 1) / kCell) {
    const Plane fine = blur(luma, {0.5f, 0.25f});
    std::vector<float> wide;
    float sum = 0;
    for (int i = 0; i <= 7; i++) wide.push_back(std::exp(-0.5f * i * i / (kExtra * kExtra)));
    for (int i = -7; i <= 7; i++) sum += wide[std::abs(i)];
    for (float& v : wide) v /= sum;
    const Plane coarse = blur(fine, wide);
    cells_.resize(static_cast<std::size_t>(columns_) * rows_);
    // The quietest cells show the grain, which would pass for detail.
    std::vector<std::array<float, 2>> quiet(cells_.size());
    parallelRows(rows_, [&](int first, int last) {
      for (int cy = first; cy < last; cy++)
        for (int cx = 0; cx < columns_; cx++) {
          Cell& c = cells_[static_cast<std::size_t>(cy) * columns_ + cx];
          double calm[2] = {0, 0};
          int n = 0;
          for (int y = std::max(1, cy * kCell); y < std::min(h_ - 1, (cy + 1) * kCell); y++) {
            const float *f0 = fine.row(y - 1), *f = fine.row(y), *f1 = fine.row(y + 1);
            const float *g0 = coarse.row(y - 1), *g = coarse.row(y), *g1 = coarse.row(y + 1);
            for (int x = std::max(1, cx * kCell); x < std::min(w_ - 1, (cx + 1) * kCell); x++) {
              const float fx = f[x + 1] - f[x - 1], fy = f1[x] - f0[x], gx = g[x + 1] - g[x - 1], gy = g1[x] - g0[x];
              const float edge = gx * gx + gy * gy;
              calm[0] += fx * fx;
              calm[1] += fy * fy;
              n++;
              if (edge < kEdge * kEdge) continue;
              c.fine[0] += fx * fx;
              c.fine[1] += fy * fy;
              c.coarse[0] += gx * gx;
              c.coarse[1] += gy * gy;
              c.count++;
            }
          }
          quiet[static_cast<std::size_t>(cy) * columns_ + cx] = {static_cast<float>(calm[0] / std::max(1, n)), static_cast<float>(calm[1] / std::max(1, n))};
        }
    });
    for (int i = 0; i < 2; i++) {
      std::vector<float> v;
      for (const auto& q : quiet) v.push_back(q[i]);
      const std::size_t at = v.size() / 10;
      std::nth_element(v.begin(), v.begin() + at, v.end());
      grain_[i] = v[at];
    }
  }

  // The sharp end of all places with enough edges to judge: not the single best
  // one, which is always some hair-thin line.
  double sharpest() const {
    for (const bool strict : {true, false}) {
      std::vector<double> all;
      for (int y = 0; y + 2 < rows_; y++)
        for (int x = 0; x + 2 < columns_; x++) {
          const double s = score(x, y, x + 3, y + 3, kCell * kCell / 2, strict);
          if (s >= 0) all.push_back(s);
        }
      if (all.size() < 4) continue;
      const std::size_t at = all.size() * 6 / 100;
      std::nth_element(all.begin(), all.begin() + at, all.end(), std::greater<double>());
      return all[at];
    }
    return std::max(0.0, score(0, 0, columns_, rows_, 20, false));
  }
  double within(double x, double y, double width, double height) const {
    const int x0 = std::clamp(static_cast<int>(x * w_ / kCell), 0, columns_ - 1), y0 = std::clamp(static_cast<int>(y * h_ / kCell), 0, rows_ - 1);
    const int x1 = std::clamp(static_cast<int>(std::ceil((x + width) * w_ / kCell)), x0 + 1, columns_);
    const int y1 = std::clamp(static_cast<int>(std::ceil((y + height) * h_ / kCell)), y0 + 1, rows_);
    return std::max(0.0, score(x0, y0, x1, y1, 12, false));
  }

 private:
  static constexpr int kCell = 32;
  static constexpr float kExtra = 2.2f;
  static constexpr float kEdge = 0.016f;  // over two pixels, after the extra blur
  struct Cell {
    double fine[2] = {0, 0}, coarse[2] = {0, 0};
    int count = 0;
  };

  // Negative when there is too little to judge; `strict` asks for edges in both directions.
  double score(int x0, int y0, int x1, int y1, int least, bool strict) const {
    Cell t;
    for (int y = y0; y < y1; y++)
      for (int x = x0; x < x1; x++) {
        const Cell& c = cells_[static_cast<std::size_t>(y) * columns_ + x];
        for (int i = 0; i < 2; i++) t.fine[i] += c.fine[i], t.coarse[i] += c.coarse[i];
        t.count += c.count;
      }
    if (t.count < least) return -1;
    double width[2];
    for (int i = 0; i < 2; i++) width[i] = edgeWidth(std::max(0.0, t.fine[i] - t.count * grain_[i]), t.coarse[i]);
    // A shaken camera blurs one direction only, so the worse one counts for more.
    const double all = t.coarse[0] + t.coarse[1];
    const bool both = std::min(t.coarse[0], t.coarse[1]) > 0.2 * all;
    if (strict && !both) return -1;
    const double edge = both ? 0.3 * std::min(width[0], width[1]) + 0.7 * std::max(width[0], width[1])
                             : edgeWidth(std::max(0.0, t.fine[0] + t.fine[1] - t.count * (grain_[0] + grain_[1])), all);
    return 100 * std::exp(-edge / 2.2);
  }
  // The blur of the picture itself, in pixels.
  static double edgeWidth(double fine, double coarse) {
    if (coarse <= 0) return 10;
    const double ratio = fine / coarse, q = ratio * ratio;
    if (q <= 1.02) return 10;
    return std::sqrt(std::max(0.0, kExtra * kExtra / (q - 1) - 0.5));
  }

  int w_, h_, columns_, rows_;
  std::vector<Cell> cells_;
  double grain_[2] = {0, 0};
};

// Coarse waves of a 32 x 32 picture against their median.
std::string fingerprintOf(const Plane& luma) {
  constexpr int n = 32, k = 8;
  double small[n][n] = {};
  for (int y = 0; y < n; y++)
    for (int x = 0; x < n; x++) {
      const int x0 = x * luma.width / n, x1 = std::max(x0 + 1, (x + 1) * luma.width / n);
      const int y0 = y * luma.height / n, y1 = std::max(y0 + 1, (y + 1) * luma.height / n);
      double sum = 0;
      for (int v = y0; v < y1; v++)
        for (int u = x0; u < x1; u++) sum += luma.row(std::min(v, luma.height - 1))[std::min(u, luma.width - 1)];
      small[y][x] = sum / ((x1 - x0) * (y1 - y0));
    }
  std::array<double, k * k> waves{};
  for (int v = 0; v < k; v++)
    for (int u = 0; u < k; u++) {
      double sum = 0;
      for (int y = 0; y < n; y++)
        for (int x = 0; x < n; x++) sum += small[y][x] * std::cos((2 * x + 1) * (u + 1) * 3.14159265358979 / (2 * n)) * std::cos((2 * y + 1) * (v + 1) * 3.14159265358979 / (2 * n));
      waves[v * k + u] = sum;
    }
  auto sorted = waves;
  std::nth_element(sorted.begin(), sorted.begin() + 32, sorted.end());
  std::uint64_t bits = 0;
  for (const double w : waves) bits = bits << 1 | (w > sorted[32] ? 1u : 0u);
  char text[17];
  std::snprintf(text, sizeof text, "%016llx", static_cast<unsigned long long>(bits));
  return text;
}

}  // namespace

Measures measurePhoto(const Image& small, std::vector<FaceBox> faces) {
  Measures m;
  if (small.width < 1 || small.height < 1) return m;
  const Encoder& encode = encoder();
  Plane luma(small.width, small.height);
  std::vector<std::array<double, 3>> counts(small.height);
  parallelRows(small.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float* p = small.row(y);
      float* out = luma.row(y);
      double sum = 0, black = 0, white = 0;
      for (int x = 0; x < small.width; x++, p += 3) {
        out[x] = encode(flux::luma(p[0], p[1], p[2]));
        sum += out[x];
        // Within two levels of the end in every channel.
        if (std::max({p[0], p[1], p[2]}) < 0.0006f) black++;
        if (std::min({p[0], p[1], p[2]}) > 0.982f) white++;
      }
      counts[y] = {sum, black, white};
    }
  });
  const double pixels = static_cast<double>(small.width) * small.height;
  for (const auto& c : counts) {
    m.brightness += c[0] / pixels;
    m.blackShare += c[1] / pixels;
    m.whiteShare += c[2] / pixels;
  }
  const Plane even = reduce(luma, kSharpEdge);
  const Sharpness sharp(even);
  m.sharpness = sharp.sharpest();
  for (FaceBox& f : faces) f.sharpness = sharp.within(f.x, f.y, f.width, f.height);
  m.faces = std::move(faces);
  m.tilt = measureTilt(reduce(even, kTiltEdge));
  m.fingerprint = fingerprintOf(even);
  return m;
}

Stats statsOf(const std::uint8_t* rgba, int w, int h) {
  static const auto linear = [] {
    std::array<float, 256> t{};
    for (int i = 0; i < 256; i++) t[i] = static_cast<float>(decodeGamma(i / 255.0));
    return t;
  }();
  Stats s;
  const std::size_t pixels = static_cast<std::size_t>(std::max(0, w)) * std::max(0, h);
  if (!pixels) return s;
  std::array<std::size_t, 1025> bins{};
  double sum = 0, squares = 0, chroma = 0, a = 0, b = 0, neutral = 0;
  std::size_t black = 0, white = 0;
  const auto lab = [](float t) { return t > 0.008856f ? std::cbrt(t) : 7.787f * t + 16.f / 116; };
  for (std::size_t i = 0; i < pixels; i++) {
    const std::uint8_t* p = rgba + i * 4;
    const float r = linear[p[0]], g = linear[p[1]], bl = linear[p[2]];
    const float y = 0.2126f * r + 0.7152f * g + 0.0722f * bl;
    const float shown = encoder()(y);
    bins[static_cast<int>(shown * 1024 + 0.5f)]++;
    sum += shown;
    squares += shown * shown;
    if (std::min({p[0], p[1], p[2]}) == 0) black++;
    if (std::max({p[0], p[1], p[2]}) == 255) white++;
    const float fx = lab((0.4124f * r + 0.3576f * g + 0.1805f * bl) / 0.9505f), fy = lab(y), fz = lab((0.0193f * r + 0.1192f * g + 0.9505f * bl) / 1.089f);
    const float light = 116 * fy - 16, ca = 500 * (fx - fy), cb = 200 * (fy - fz), c = std::sqrt(ca * ca + cb * cb);
    chroma += std::min(c, 100.f);
    if (light > 12 && light < 97) {
      const double k = std::max(0.0, 1 - c / 20.0);
      neutral += k;
      a += k * ca;
      b += k * cb;
    }
  }
  const auto at = [&](double share) {
    std::size_t seen = 0;
    for (std::size_t i = 0; i < bins.size(); i++) {
      seen += bins[i];
      if (seen >= share * pixels) return static_cast<double>(i) / 1024;
    }
    return 1.0;
  };
  s.mean = sum / pixels;
  s.median = at(0.5);
  s.low = at(0.02);
  s.high = at(0.98);
  s.contrast = std::sqrt(std::max(0.0, squares / pixels - s.mean * s.mean));
  s.blackShare = static_cast<double>(black) / pixels;
  s.whiteShare = static_cast<double>(white) / pixels;
  s.saturation = chroma / pixels / 100;
  // Too little that is nearly grey says nothing about the balance.
  if (neutral > 0.01 * pixels) s.warmth = b / neutral, s.tint = a / neutral;
  return s;
}

}  // namespace flux
