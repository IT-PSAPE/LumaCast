#include "guide.h"

#include <sstream>

#include "simd.h"
#include "warp.h"

namespace flux {

// A running mean along rows, then along columns. Edges repeat.
void boxBlur(Plane& plane, int radius) {
  if (radius < 1) return;
  const int w = plane.width, h = plane.height;
  const float scale = 1.0f / (2 * radius + 1);
  parallelRows(h, [&](int first, int last) {
    std::vector<float> line(w);
    for (int y = first; y < last; y++) {
      float* p = plane.row(y);
      std::copy(p, p + w, line.begin());
      double sum = 0;
      for (int i = -radius; i <= radius; i++) sum += line[std::clamp(i, 0, w - 1)];
      for (int x = 0; x < w; x++) {
        p[x] = static_cast<float>(sum) * scale;
        sum += line[std::min(x + radius + 1, w - 1)] - line[std::max(x - radius, 0)];
      }
    }
  });
  // Columns in strips that fit the cache.
  static constexpr int strip = 64;  // static, or MSVC does not take it for a constant inside the lambda
  parallelRows((w + strip - 1) / strip, [&](int first, int last) {
    std::vector<float> copy(static_cast<std::size_t>(h) * strip);
    for (int n = first; n < last; n++) {
      const int x0 = n * strip, count = std::min(strip, w - x0);
      for (int y = 0; y < h; y++) std::copy(plane.row(y) + x0, plane.row(y) + x0 + count, copy.data() + static_cast<std::size_t>(y) * strip);
      float sum[strip] = {};
      for (int i = -radius; i <= radius; i++) {
        const float* in = copy.data() + static_cast<std::size_t>(std::clamp(i, 0, h - 1)) * strip;
        for (int k = 0; k < count; k++) sum[k] += in[k];
      }
      for (int y = 0; y < h; y++) {
        float* out = plane.row(y) + x0;
        const float* add = copy.data() + static_cast<std::size_t>(std::min(y + radius + 1, h - 1)) * strip;
        const float* drop = copy.data() + static_cast<std::size_t>(std::max(y - radius, 0)) * strip;
        for (int k = 0; k < count; k++) {
          out[k] = sum[k] * scale;
          sum[k] += add[k] - drop[k];
        }
      }
    }
  });
}

namespace {

// The guided filter (He, Sun, Tang): `value` smoothed over `radius`, kept in
// step with `light` wherever that varies by more than `ease`.
GuidedMap guided(const Plane& light, const Plane& value, int radius, float ease) {
  const int w = light.width, h = light.height;
  const bool self = &light == &value;
  Plane meanL = light, meanLL(w, h), meanV, meanLV;
  if (!self) meanV = value, meanLV = Plane(w, h);
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float *l = light.row(y), *v = value.row(y);
      float *ll = meanLL.row(y), *lv = self ? nullptr : meanLV.row(y);
      for (int x = 0; x < w; x++) ll[x] = l[x] * l[x];
      if (lv)
        for (int x = 0; x < w; x++) lv[x] = l[x] * v[x];
    }
  });
  boxBlur(meanL, radius);
  boxBlur(meanLL, radius);
  if (!self) boxBlur(meanV, radius), boxBlur(meanLV, radius);
  GuidedMap map{Plane(w, h), Plane(w, h)};
  const float floor = ease * ease;
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float *l = meanL.row(y), *ll = meanLL.row(y), *v = self ? l : meanV.row(y), *lv = self ? ll : meanLV.row(y);
      float *a = map.slope.row(y), *b = map.offset.row(y);
      for (int x = 0; x < w; x++) {
        const float variance = std::max(0.0f, ll[x] - l[x] * l[x]);
        a[x] = (lv[x] - l[x] * v[x]) / (variance + floor);
        b[x] = v[x] - a[x] * l[x];
      }
    }
  });
  boxBlur(map.slope, radius);
  boxBlur(map.offset, radius);
  return map;
}

// The smallest or largest value within `radius`, along rows and then columns.
template <typename Pick>
void extreme(Plane& p, int radius, Pick&& pick) {
  const int w = p.width, h = p.height;
  Plane rows(w, h);
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++)
      for (int x = 0; x < w; x++) {
        const float* in = p.row(y);
        float m = in[x];
        for (int i = std::max(0, x - radius); i <= std::min(w - 1, x + radius); i++) m = pick(m, in[i]);
        rows.row(y)[x] = m;
      }
  });
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      float* out = p.row(y);
      std::copy(rows.row(y), rows.row(y) + w, out);
      for (int j = std::max(0, y - radius); j <= std::min(h - 1, y + radius); j++) {
        const float* in = rows.row(j);
        for (int x = 0; x < w; x++) out[x] = pick(out[x], in[x]);
      }
    }
  });
}

}  // namespace

std::string guideKey(const RecipeDef& r, const std::string& spotsKey) {
  std::ostringstream key;
  key << r.lensVignette << '|' << spotsKey;
  if (r.lens && r.lens->hasVignette)
    key << '|' << r.lens->cameraCrop << ',' << r.lens->calibrationCrop << ',' << r.lens->vignette[0] << ',' << r.lens->vignette[1] << ',' << r.lens->vignette[2];
  return key.str();
}

SceneGuide makeGuide(const Photo& photo, const Level& level, const RecipeDef& recipe, const GuideParts& parts) {
  const int w = level.width, h = level.height;
  Image light = level.toImage();
  const LensMap lens({static_cast<double>(photo.width), static_cast<double>(photo.height)}, recipe);
  Plane stops(w, h), root(w, h);
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      float* p = light.row(y);
      for (int x = 0; x < w; x++, p += 3) {
        if (lens.shades()) {
          const double dx = ((x + 0.5) / w - 0.5) * photo.width, dy = ((y + 0.5) / h - 0.5) * photo.height;
          const float g = lens.gain(dx * dx + dy * dy);
          for (int c = 0; c < 3; c++) p[c] *= g;
        }
        const float v = luma(p[0], p[1], p[2]);
        stops.row(y)[x] = fastLog2(v + kLightFloor);
        root.row(y)[x] = std::sqrt(v);
      }
    }
  });
  const double unit = std::max(w, h) / 1000.0;
  const auto radius = [&](double r) { return std::max(1, static_cast<int>(r * unit + 0.5)); };
  SceneGuide guide;
  guide.parts = parts;
  guide.base = guided(stops, stops, radius(26), 0.45f);
  if (parts.clarity) {
    guide.local = guided(stops, stops, radius(14), 0.9f);
    guide.fine = guided(stops, stops, radius(2), 0.12f);
  }
  if (!parts.haze) return guide;

  // Haze: even the darkest channel of the darkest thing nearby is lit.
  Plane dark(w, h);
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float* p = light.row(y);
      for (int x = 0; x < w; x++, p += 3) dark.row(y)[x] = std::min(1.0f, std::min({p[0], p[1], p[2]}));
    }
  });
  const auto low = [](float a, float b) { return a < b ? a : b; };
  const auto high = [](float a, float b) { return a > b ? a : b; };
  extreme(dark, radius(7), low);
  extreme(dark, radius(7), high);  // back out to the edges, or dark things get a pale rim
  Floats order = dark.px;
  const std::size_t top = order.size() - 1 - order.size() / 400;
  std::nth_element(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(top), order.end());
  double sum[3] = {0, 0, 0};
  int count = 0;
  for (std::size_t i = 0; i < dark.px.size(); i++)
    if (dark.px[i] >= order[top]) {
      for (int c = 0; c < 3; c++) sum[c] += std::min(1.2f, light.px[i * 3 + c]);
      count++;
    }
  // Mostly the light's brightness, a little of its colour: lamps would tint the rest.
  const double bright = std::max<double>(0.25, luma(static_cast<float>(sum[0]), static_cast<float>(sum[1]), static_cast<float>(sum[2])) / std::max(1, count));
  for (int c = 0; c < 3; c++) guide.air[c] = static_cast<float>(0.7 * bright + 0.3 * std::max(0.2 * bright, sum[c] / std::max(1, count)));
  for (float& v : dark.px) v = std::min(1.0f, v / static_cast<float>(bright));
  guide.haze = guided(root, dark, radius(20), 0.05f);
  return guide;
}

}  // namespace flux
