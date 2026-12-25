#include "develop.h"

#include "color.h"
#include "mask.h"
#include "simd.h"
#include "tone.h"
#include "white_balance.h"

namespace flux {
namespace {

inline float ramp(float from, float to, float x) {
  float t = (x - from) / (to - from);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

struct Matrix3f {
  float m[9];
  explicit Matrix3f(const Mat3& a) {
    for (int i = 0; i < 9; i++) m[i] = static_cast<float>(a.m[i]);
  }
  void apply(float* r, float* g, float* b, int n) const {
    for (int i = 0; i < n; i++) {
      const float x = r[i], y = g[i], z = b[i];
      r[i] = m[0] * x + m[1] * y + m[2] * z;
      g[i] = m[3] * x + m[4] * y + m[5] * z;
      b[i] = m[6] * x + m[7] * y + m[8] * z;
    }
  }
};

// Applies a curve to the strongest and weakest channel and keeps the middle one
// at the same place between them, so brightness changes without a shift in hue.
void applyCurve(const Curve1D& curve, float* r, float* g, float* b, int n) {
  for (int i = 0; i < n; i++) {
    const float hi = std::max(r[i], std::max(g[i], b[i])), lo = std::min(r[i], std::min(g[i], b[i]));
    const float newHi = curve(hi), newLo = curve(lo);
    const float k = (newHi - newLo) / (hi - lo + 1e-9f);
    r[i] = newLo + (r[i] - lo) * k;
    g[i] = newLo + (g[i] - lo) * k;
    b[i] = newLo + (b[i] - lo) * k;
  }
}

struct MaskWork {
  const MaskDef* def;
  Plane strength;
  Matrix3f balance;
  bool balances = false;
  GainTable gain;     // with this mask's light settings on top of the picture's
  float white = 1;    // and the white that goes with them
  Curve1D shape;      // whites, blacks, contrast
};

// Everything the sliders come to, worked out once for all rows.
struct Work {
  const RecipeDef& recipe;
  Matrix3f balance;
  bool balances;
  GainTable gain;
  float white;
  Curve1D tone;    // start look, whites, blacks, contrast (and the curve panel when no mask comes between)
  Curve1D curve;   // the curve panel
  Curve1D channel[3];
  ColorStage color;
  std::vector<MaskWork> masks;
  float air[3] = {0, 0, 0};

  Work(const RecipeDef& r, const StartLook& look, const SceneGuide* guide, bool withMasks)
      : recipe(r), balance(whiteBalanceMatrix(r.adjust.temperature, r.adjust.tint) * look.matrix), balances(r.adjust.temperature != 0 || r.adjust.tint != 0 || !look.curve.empty()),
        gain(gainTable(r.adjust, look)), white(static_cast<float>(whiteAfter(r.adjust))), color(r, look) {
    std::vector<std::vector<float>> all, own[3];
    for (const CurveSet& set : r.curves) {
      if (set.rgb) all.push_back(curveTable(*set.rgb));
      if (set.red) own[0].push_back(curveTable(*set.red));
      if (set.green) own[1].push_back(curveTable(*set.green));
      if (set.blue) own[2].push_back(curveTable(*set.blue));
    }
    const auto through = [](const std::vector<std::vector<float>>& tables, double y) {
      for (const auto& t : tables) y = readCurve(t, y);
      return y;
    };
    bool shapedByMask = false;
    if (withMasks)
      for (const MaskDef& m : r.masks) shapedByMask = shapedByMask || (m.enabled && shapesCurve(m.adjust));
    const bool joined = !shapedByMask && !all.empty();
    if (!look.curve.empty() || shapesCurve(r.adjust) || joined)
      tone = Curve1D::make([&](double x) {
        if (!look.curve.empty()) {
          const double at = std::sqrt(x) * static_cast<double>(look.curve.size() - 1);
          const std::size_t i = std::min(static_cast<std::size_t>(at), look.curve.size() - 2);
          x = look.curve[i] + (look.curve[i + 1] - look.curve[i]) * (at - static_cast<double>(i));
        }
        double y = shapeDisplayed(encodeGamma(x), r.adjust);
        if (joined) y = through(all, y);
        return decodeGamma(y);
      });
    if (shapedByMask && !all.empty()) curve = Curve1D::make([&](double x) { return decodeGamma(through(all, encodeGamma(x))); });
    for (int c = 0; c < 3; c++)
      if (!own[c].empty()) channel[c] = Curve1D::make([&](double x) { return decodeGamma(through(own[c], encodeGamma(x))); });
    if (!guide) return;
    const auto a = whiteBalanceMatrix(r.adjust.temperature, r.adjust.tint) * look.matrix * std::array<double, 3>{guide->air[0], guide->air[1], guide->air[2]};
    for (int c = 0; c < 3; c++) air[c] = static_cast<float>(a[c]);
  }

  void addMask(const MaskDef& def, Plane strength, const StartLook& look) {
    const LocalAdjust& a = def.adjust;
    LocalAdjust sum = recipe.adjust;
    sum.exposure += a.exposure;
    sum.highlights = std::clamp(sum.highlights + a.highlights, -150.0, 150.0);
    sum.shadows = std::clamp(sum.shadows + a.shadows, -150.0, 150.0);
    MaskWork m{&def, std::move(strength), Matrix3f(whiteBalanceMatrix(a.temperature, a.tint)), a.temperature != 0 || a.tint != 0, {}, 1, {}};
    if (a.exposure != 0 || a.highlights != 0 || a.shadows != 0) m.gain = gainTable(sum, look);
    // Settings that cancel out still need a table, to take back the picture's own.
    if (m.gain.empty() && !gain.empty() && (a.exposure != 0 || a.highlights != 0 || a.shadows != 0)) m.gain.v.assign(GainTable::kSteps + 2, 0.0f);
    m.white = m.gain.empty() ? white : static_cast<float>(whiteAfter(sum));
    if (shapesCurve(a)) m.shape = Curve1D::make([&](double x) { return decodeGamma(shapeDisplayed(encodeGamma(x), a)); });
    masks.push_back(std::move(m));
  }

  template <typename Read>
  double most(Read&& read, double own) const {
    double v = std::abs(own);
    for (const MaskWork& m : masks) v = std::max(v, std::abs(read(m.def->adjust)));
    return v;
  }
};

// Noise that belongs to a place, not to a render.
inline float speckle(int x, int y) {
  std::uint32_t h = static_cast<std::uint32_t>(x) * 374761393u + static_cast<std::uint32_t>(y) * 668265263u;
  h = (h ^ (h >> 13)) * 1274126177u;
  h ^= h >> 16;
  return static_cast<float>(h & 0xffff) * (1.0f / 32767.5f) - 1.0f;
}

struct Finish {
  double cx, cy, sx, sy;  // finished picture coordinates to -1..1
  float vignette, grain;
  double cells;  // grain cells for a pixel
};

void vignetteRow(const Finish& f, float* r, float* g, float* b, int n, double x0, double y) {
  const float ny = static_cast<float>((y - f.cy) * f.sy), amount = f.vignette;
  for (int i = 0; i < n; i++) {
    const float nx = static_cast<float>((x0 + i - f.cx) * f.sx);
    const float d = std::sqrt((nx * nx + ny * ny) * 0.5f);
    const float w = ramp(0.30f, 1.05f, d);
    if (amount < 0) {
      const float k = fastExp2(amount * 2.6f * w);
      r[i] *= k, g[i] *= k, b[i] *= k;
    } else {
      const float k = 1 - fastExp2(-amount * 1.5f * w);  // towards white
      r[i] += (1 - r[i]) * k, g[i] += (1 - g[i]) * k, b[i] += (1 - b[i]) * k;
    }
  }
}

void grainRow(const Finish& f, float* r, float* g, float* b, int n, double x0, double y) {
  const double gy = y * f.cells;
  const int y0 = static_cast<int>(gy);
  const float fy = static_cast<float>(gy - y0);
  // Grain finer than a pixel averages out.
  const float strength = f.grain * 0.42f / std::max(1.0f, static_cast<float>(f.cells));
  for (int i = 0; i < n; i++) {
    const double gx = (x0 + i) * f.cells;
    const int cx = static_cast<int>(gx);
    const float fx = static_cast<float>(gx - cx);
    const float top = speckle(cx, y0) * (1 - fx) + speckle(cx + 1, y0) * fx, bottom = speckle(cx, y0 + 1) * (1 - fx) + speckle(cx + 1, y0 + 1) * fx;
    const float v = top * (1 - fy) + bottom * fy;
    const float light = std::sqrt(std::max(0.0f, luma(r[i], g[i], b[i])));
    const float k = fastExp2(v * strength * 2 * (0.25f + 2.2f * light * (1 - std::min(1.0f, light))));
    r[i] *= k, g[i] *= k, b[i] *= k;
  }
}

constexpr int kBlock = 1024;

// The light and colour of one stretch of a row, linear Rec.2020, 0..1.
void developRow(const Work& w, Prepared& p, const Plane* base, const Plane* local, const Plane* haze, const Plane* texture, const Plane* edges, int x0, int y, int n, float* r,
                float* g, float* b) {
  const LocalAdjust& a = w.recipe.adjust;
  const float* in = p.light.row(y) + x0 * 3;
  for (int i = 0; i < n; i++) r[i] = in[i * 3], g[i] = in[i * 3 + 1], b[i] = in[i * 3 + 2];

  if (w.balances) w.balance.apply(r, g, b, n);
  for (const MaskWork& m : w.masks) {
    if (!m.balances) continue;
    const float *s = m.strength.row(y) + x0, *k = m.balance.m;
    for (int i = 0; i < n; i++) {
      const float x = r[i], q = g[i], z = b[i];
      r[i] += s[i] * (k[0] * x + k[1] * q + k[2] * z - x);
      g[i] += s[i] * (k[3] * x + k[4] * q + k[5] * z - q);
      b[i] += s[i] * (k[6] * x + k[7] * q + k[8] * z - z);
    }
  }
  for (int i = 0; i < n; i++) r[i] = std::max(0.0f, r[i]), g[i] = std::max(0.0f, g[i]), b[i] = std::max(0.0f, b[i]);

  if (haze) {
    float amount[kBlock];
    std::fill(amount, amount + n, static_cast<float>(a.dehaze / 100));
    for (const MaskWork& m : w.masks) {
      const float *s = m.strength.row(y) + x0, k = static_cast<float>(m.def->adjust.dehaze / 100);
      for (int i = 0; i < n; i++) amount[i] += s[i] * k;
    }
    const float* h = haze->row(y) + x0;
    for (int i = 0; i < n; i++) {
      const float share = h[i] < 0 ? 0 : h[i] > 1 ? 1 : h[i];
      const float s = amount[i] < -1 ? -1 : amount[i] > 1 ? 1 : amount[i];
      const float clear = 1 - 0.76f * s * share, keep = 1 + s * (0.30f + 0.35f * share);
      const float scale = s > 0 ? 1 / clear : keep;
      const float veil = s > 0 ? (clear - 1) / clear : 1 - keep;
      r[i] = std::max(0.0f, r[i] * scale + w.air[0] * veil);
      g[i] = std::max(0.0f, g[i] * scale + w.air[1] * veil);
      b[i] = std::max(0.0f, b[i] * scale + w.air[2] * veil);
    }
  }

  bool lit = false;
  float stops[kBlock], white[kBlock];
  std::fill(stops, stops + n, 0.0f);
  std::fill(white, white + n, w.white);
  bool above = w.white > 1;
  if (base) {
    const float* s = base->row(y) + x0;
    if (!w.gain.empty()) {
      for (int i = 0; i < n; i++) stops[i] = w.gain(s[i]);
      lit = true;
    }
    for (const MaskWork& m : w.masks) {
      if (m.gain.empty()) continue;
      const float* k = m.strength.row(y) + x0;
      for (int i = 0; i < n; i++) {
        const float own = w.gain.empty() ? 0.0f : w.gain(s[i]);
        stops[i] += k[i] * (m.gain(s[i]) - own);
        white[i] += k[i] * (m.white - w.white);
      }
      above = above || m.white > 1;
      lit = true;
    }
    if (local) {
      const float* d = local->row(y) + x0;
      float amount[kBlock];
      std::fill(amount, amount + n, static_cast<float>(a.clarity / 100));
      for (const MaskWork& m : w.masks) {
        const float *k = m.strength.row(y) + x0, c = static_cast<float>(m.def->adjust.clarity / 100);
        for (int i = 0; i < n; i++) amount[i] += k[i] * c;
      }
      for (int i = 0; i < n; i++) {
        const float middle = ramp(-8.5f, -5.0f, s[i]) * (1 - 0.6f * ramp(-1.5f, 0.3f, s[i]));
        const float rise = d[i] / (1 + 0.45f * std::fabs(d[i]));  // strong edges need no help
        stops[i] += amount[i] * (amount[i] > 0 ? 0.95f : 0.75f) * middle * rise;
      }
      lit = true;
    }
  }
  if (texture) {
    const float *d = texture->row(y) + x0, k = static_cast<float>(w.recipe.texture / 100) * (w.recipe.texture > 0 ? 1.1f : 0.85f);
    for (int i = 0; i < n; i++) stops[i] += k * d[i];
    lit = true;
  }
  if (edges) {
    const float* d = edges->row(y) + x0;
    float amount[kBlock];
    std::fill(amount, amount + n, static_cast<float>(a.sharpening / 100));
    for (const MaskWork& m : w.masks) {
      const float *k = m.strength.row(y) + x0, c = static_cast<float>(m.def->adjust.sharpening / 100);
      for (int i = 0; i < n; i++) amount[i] += k[i] * c;
    }
    for (int i = 0; i < n; i++) stops[i] += std::max(-1.0f, amount[i]) * (amount[i] > 0 ? 1.9f : 1.0f) * d[i];
    lit = true;
  }
  if (lit)
    for (int i = 0; i < n; i++) {
      const float k = fastExp2(stops[i]);
      r[i] *= k, g[i] *= k, b[i] *= k;
    }
  if (above)
    for (int i = 0; i < n; i++) {
      const float top = white[i] < 1 ? 1 : white[i];
      const float hi = std::max(r[i], std::max(g[i], b[i])), lo = std::min(r[i], std::min(g[i], b[i]));
      const float newHi = shoulder(hi, top), newLo = shoulder(lo, top);
      const float k = (newHi - newLo) / (hi - lo + 1e-9f);
      r[i] = newLo + (r[i] - lo) * k;
      g[i] = newLo + (g[i] - lo) * k;
      b[i] = newLo + (b[i] - lo) * k;
    }

  if (!w.tone.empty()) applyCurve(w.tone, r, g, b, n);
  for (const MaskWork& m : w.masks) {
    if (m.shape.empty()) continue;
    const float* k = m.strength.row(y) + x0;
    float sr[kBlock], sg[kBlock], sb[kBlock];
    std::copy(r, r + n, sr), std::copy(g, g + n, sg), std::copy(b, b + n, sb);
    applyCurve(m.shape, sr, sg, sb, n);
    for (int i = 0; i < n; i++) r[i] += k[i] * (sr[i] - r[i]), g[i] += k[i] * (sg[i] - g[i]), b[i] += k[i] * (sb[i] - b[i]);
  }
  if (!w.curve.empty()) applyCurve(w.curve, r, g, b, n);
  float* const planes[3] = {r, g, b};
  for (int c = 0; c < 3; c++)
    if (!w.channel[c].empty())
      for (int i = 0; i < n; i++) planes[c][i] = w.channel[c](planes[c][i]);

  bool tinted = false;
  float saturation[kBlock];
  for (const MaskWork& m : w.masks) {
    if (m.def->adjust.saturation == 0) continue;
    if (!tinted) std::fill(saturation, saturation + n, 1.0f);
    tinted = true;
    const float *k = m.strength.row(y) + x0, c = static_cast<float>(m.def->adjust.saturation / 100);
    for (int i = 0; i < n; i++) saturation[i] *= 1 + k[i] * c;
  }
  if (tinted || w.color.active()) w.color.apply(r, g, b, n, tinted ? saturation : nullptr);
}

struct Maps {
  const Plane *base = nullptr, *local = nullptr, *haze = nullptr, *texture = nullptr, *edges = nullptr;
  Maps(const Work& w, Prepared& p) {
    const LocalAdjust& a = w.recipe.adjust;
    const bool clarity = w.most([](const LocalAdjust& m) { return m.clarity; }, a.clarity) > 0;
    bool gains = !w.gain.empty();
    for (const MaskWork& m : w.masks) gains = gains || !m.gain.empty();
    if (gains || clarity) base = &p.base();
    if (clarity) local = &p.local();
    if (w.most([](const LocalAdjust& m) { return m.dehaze; }, a.dehaze) > 0) haze = &p.haze();
    if (w.recipe.texture != 0) texture = &p.texture();
    if (w.most([](const LocalAdjust& m) { return m.sharpening; }, a.sharpening) > 0) edges = &p.edges();
  }
};

// Displayed brightness before any mask, which is what brightness masks look at.
Plane displayedLuma(Prepared& p, const StartLook& look, const RecipeDef& recipe) {
  const Work work(recipe, look, p.guide.get(), false);
  const Maps maps(work, p);
  Plane out = Plane::unset(p.light.width, p.light.height);
  const Curve1D encode = Curve1D::make([](double x) { return encodeGamma(x); });
  parallelRows(out.height, [&](int first, int last) {
    float r[kBlock], g[kBlock], b[kBlock];
    for (int y = first; y < last; y++)
      for (int x = 0; x < out.width; x += kBlock) {
        const int n = std::min(kBlock, out.width - x);
        developRow(work, p, maps.base, maps.local, maps.haze, maps.texture, maps.edges, x, y, n, r, g, b);
        for (int i = 0; i < n; i++) out.row(y)[x + i] = encode(luma(r[i], g[i], b[i]));
      }
  });
  return out;
}

bool changesAnything(const LocalAdjust& a) {
  return a.exposure != 0 || a.contrast != 0 || a.highlights != 0 || a.shadows != 0 || a.whites != 0 || a.blacks != 0 || a.temperature != 0 || a.tint != 0 || a.saturation != 0 ||
         a.clarity != 0 || a.dehaze != 0 || a.sharpening != 0;
}

}  // namespace

Plane maskStrength(Prepared& p, const StartLook& look, const RecipeDef& recipe, const MaskDef& mask) {
  return rasterizeMask(mask, p.warp.view, p.light.width, p.light.height, maskReadsLuma(mask) ? displayedLuma(p, look, recipe) : Plane());
}

void develop(Prepared& p, const StartLook& look, const RecipeDef& recipe, const Output& out) {
  Work work(recipe, look, p.guide.get(), true);
  Plane shown;
  for (const MaskDef& m : recipe.masks) {
    if (!m.enabled || !changesAnything(m.adjust)) continue;
    if (maskReadsLuma(m) && shown.px.empty()) shown = displayedLuma(p, look, recipe);
    work.addMask(m, rasterizeMask(m, p.warp.view, p.light.width, p.light.height, shown), look);
  }
  const Maps maps(work, p);
  const Gamut gamut(out.p3);
  static const Curve1D encode = Curve1D::make([](double x) { return encodeGamma(x) * 255 + 0.5; });
  const ViewMap& view = p.warp.view;
  const Finish finish{view.outWidth / 2, view.outHeight / 2, 2 / view.outWidth, 2 / view.outHeight, static_cast<float>(recipe.vignette / 100), static_cast<float>(recipe.grain / 100),
                      2200 / std::max(view.outWidth, view.outHeight)};
  // How much of a pixel the photo covers: none in the corners it was turned away from.
  const Homography place(view);
  const auto covered = [&](double x, double y) {
    double px, py;
    place.apply(x, y, px, py);
    const double inside = std::min(view.image.width / 2 - std::abs(px), view.image.height / 2 - std::abs(py));
    return inside < -1e-6 * view.image.width ? 0.0 : std::min(1.0, 0.5 + inside * view.pixelsPerImageUnit / std::max(view.image.width, view.image.height));
  };
  std::mutex merge;
  parallelRows(p.inner.height, [&](int first, int last) {
    float r[kBlock], g[kBlock], b[kBlock];
    auto counts = std::make_unique<HistogramData>();
    for (int row = first; row < last; row++) {
      const int y = row + p.inner.y;
      std::uint8_t* to = out.pixels + static_cast<std::size_t>(row) * p.inner.width * out.channels;
      for (int start = 0; start < p.inner.width; start += kBlock) {
        const int n = std::min(kBlock, p.inner.width - start), x = start + p.inner.x;
        developRow(work, p, maps.base, maps.local, maps.haze, maps.texture, maps.edges, x, y, n, r, g, b);
        const double wx = view.originX + x + 0.5, wy = view.originY + y + 0.5;
        if (finish.vignette != 0) vignetteRow(finish, r, g, b, n, wx, wy);
        if (finish.grain != 0) grainRow(finish, r, g, b, n, wx, wy);
        gamut.convert(r, g, b, n);
        for (int i = 0; i < n; i++, to += out.channels) {
          to[0] = static_cast<std::uint8_t>(encode(r[i]));
          to[1] = static_cast<std::uint8_t>(encode(g[i]));
          to[2] = static_cast<std::uint8_t>(encode(b[i]));
          if (out.channels == 4) to[3] = 255;
          if (out.corners) {
            // `wx`, `wy` count from the whole picture; the view from this buffer.
            const double cover = covered(x + i + 0.5, y + 0.5);
            if (out.channels == 4) to[3] = static_cast<std::uint8_t>(cover * 255 + 0.5);
            if (cover == 0) {
              to[0] = to[1] = to[2] = 0;
              continue;
            }
          }
          if (out.histogram) {
            counts->bins[0][to[0]]++;
            counts->bins[1][to[1]]++;
            counts->bins[2][to[2]]++;
            counts->bins[3][(to[0] * 54 + to[1] * 183 + to[2] * 19) >> 8]++;
          }
        }
      }
    }
    if (out.histogram) {
      std::lock_guard<std::mutex> lock(merge);
      for (int c = 0; c < 4; c++)
        for (int i = 0; i < 256; i++) out.histogram->bins[c][i] += counts->bins[c][i];
    }
  });
}

}  // namespace flux
