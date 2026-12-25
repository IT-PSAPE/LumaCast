#include "warp.h"

#include "simd.h"

namespace flux {

LensMap::LensMap(const SizeD& image, const RecipeDef& r) : halfW_(image.width / 2), halfH_(image.height / 2) {
  const double diagonal = std::hypot(image.width, image.height);
  corner2_ = diagonal * diagonal / 4;
  manual_ = r.lensDistortion / 400;
  manualShade_ = r.lensVignette / 100;
  if (r.lens) {
    lens_ = *r.lens;
    // Lensfun measures radii against the calibration sensor: distortion and
    // colour fringes as Hugin does, shading as PTLens does.
    hugin_ = 2 * lens_.calibrationCrop * std::hypot(lens_.aspect, 1.0) / (lens_.cameraCrop * diagonal);
    pa_ = 2 * lens_.calibrationCrop / (lens_.cameraCrop * diagonal);
    tca_ = lens_.hasTca;
  }
  distorts_ = lens_.distortion != DistortionModel::None || manual_ != 0;
  shades_ = lens_.hasVignette || manualShade_ != 0;
  if (!bends()) return;
  // Shrink the reach until no edge of the picture asks for a place outside the sensor image.
  if (!fits(1)) {
    double low = 0.5, high = 1;
    for (int i = 0; i < 30; i++) {
      const double mid = (low + high) / 2;
      (fits(mid) ? low : high) = mid;
    }
    scale_ = low;
  }
}

double LensMap::distortion(double r) const {
  const auto& t = lens_.distortionTerms;
  switch (lens_.distortion) {
    case DistortionModel::Poly3: return 1 - t[0] + t[0] * r * r;
    case DistortionModel::Poly5: return 1 + t[0] * r * r + t[1] * r * r * r * r;
    case DistortionModel::PtLens: return t[0] * r * r * r + t[1] * r * r + t[2] * r + 1 - t[0] - t[1] - t[2];
    default: return 1;
  }
}

void LensMap::apply(double& x, double& y, int channel) const {
  if (!bends()) return;
  x *= scale_;
  y *= scale_;
  if (manual_ != 0) {
    const double f = 1 + manual_ * (x * x + y * y) / corner2_;
    x *= f;
    y *= f;
  }
  if (lens_.distortion != DistortionModel::None) {
    const double f = distortion(std::sqrt(x * x + y * y) * hugin_);
    x *= f;
    y *= f;
  }
  if (tca_ && channel != 1) {
    const double r = std::sqrt(x * x + y * y) * hugin_;
    const double* t = lens_.tca.data() + (channel == 0 ? 0 : 3);
    const double f = t[0] * r * r + t[1] * r + t[2];
    x *= f;
    y *= f;
  }
}

Point LensMap::toSensor(const Point& p) const {
  double x = (p.x - 0.5) * 2 * halfW_, y = (p.y - 0.5) * 2 * halfH_;
  apply(x, y, 1);
  return {x / (2 * halfW_) + 0.5, y / (2 * halfH_) + 0.5};
}

Point LensMap::fromSensor(const Point& p) const {
  Point found = p;
  for (int i = 0; i < 60; i++) {
    const Point there = toSensor(found);
    found.x += p.x - there.x;
    found.y += p.y - there.y;
  }
  return found;
}

bool LensMap::fits(double scale) const {
  LensMap probe = *this;
  probe.scale_ = scale;
  for (int n = 0; n <= 64; n++) {
    const double t = n / 32.0 - 1;
    const double at[4][2] = {{halfW_ * t, halfH_}, {halfW_ * t, -halfH_}, {halfW_, halfH_ * t}, {-halfW_, halfH_ * t}};
    for (const auto& p : at)
      for (int c = 0; c < 3; c++) {
        double x = p[0], y = p[1];
        probe.apply(x, y, c);
        if (!(std::abs(x) <= halfW_ && std::abs(y) <= halfH_)) return false;
      }
  }
  return true;
}

float LensMap::gain(double r2) const {
  double g = 1;
  if (lens_.hasVignette) {
    const double q = r2 * pa_ * pa_;
    g = 1 / std::max(0.25, 1 + lens_.vignette[0] * q + lens_.vignette[1] * q * q + lens_.vignette[2] * q * q * q);
  }
  if (manualShade_ != 0) {
    const double q = r2 / corner2_;
    g *= std::exp2(1.6 * manualShade_ * q * (0.35 + 0.65 * q));
  }
  return static_cast<float>(g);
}

int levelFor(const Photo& photo, const Warp& warp) {
  const double density = warp.density();
  int level = 0;
  while (level + 1 < static_cast<int>(photo.levels.size()) && photo.scaleOf(level + 1) * density >= 0.999) level++;
  return level;
}

namespace {

constexpr int kPhases = 1024;
constexpr int kMaxTaps = 12;

// Catmull-Rom, widened when several pixels fall under one.
struct Kernel {
  int taps;
  std::vector<float> weights;  // [phase][tap]

  explicit Kernel(double stretch) {
    const double s = std::max(1.0, stretch);
    taps = std::min(kMaxTaps, 2 * static_cast<int>(std::ceil(2 * s - 1e-6)));
    weights.resize(static_cast<std::size_t>(kPhases + 1) * taps);
    for (int p = 0; p <= kPhases; p++) {
      const double f = static_cast<double>(p) / kPhases;
      double sum = 0;
      std::vector<double> w(taps);
      for (int i = 0; i < taps; i++) {
        const double t = std::abs(i - (taps / 2 - 1) - f) / s;
        w[i] = t < 1 ? 1.5 * t * t * t - 2.5 * t * t + 1 : t < 2 ? -0.5 * t * t * t + 2.5 * t * t - 4 * t + 2 : 0;
        sum += w[i];
      }
      for (int i = 0; i < taps; i++) weights[static_cast<std::size_t>(p) * taps + i] = static_cast<float>(w[i] / sum);
    }
  }
  const float* at(double fraction) const { return weights.data() + static_cast<std::size_t>(fraction * kPhases + 0.5) * taps; }
};

inline F4 lightAt(const std::uint16_t* p) {
  const F4 v = load4(p);
  return v * v;
}

// The weighted sum around x, y (pixels, first pixel's middle at 0).
inline F4 sample(const Level& level, const Kernel& k, double x, double y) {
  const int x0 = static_cast<int>(std::floor(x)), y0 = static_cast<int>(std::floor(y));
  const float *wx = k.at(x - x0), *wy = k.at(y - y0);
  const int left = x0 - (k.taps / 2 - 1), top = y0 - (k.taps / 2 - 1);
  F4 sum = set4(0);
  if (left >= 0 && top >= 0 && left + k.taps <= level.width && top + k.taps <= level.height) {
    for (int j = 0; j < k.taps; j++) {
      const std::uint16_t* in = level.row(top + j) + left * 3;
      F4 line = set4(0);
      for (int i = 0; i < k.taps; i++) line = line + lightAt(in + i * 3) * set4(wx[i]);
      sum = sum + line * set4(wy[j]);
    }
    return sum;
  }
  for (int j = 0; j < k.taps; j++) {
    const std::uint16_t* in = level.row(std::clamp(top + j, 0, level.height - 1));
    F4 line = set4(0);
    for (int i = 0; i < k.taps; i++) line = line + lightAt(in + std::clamp(left + i, 0, level.width - 1) * 3) * set4(wx[i]);
    sum = sum + line * set4(wy[j]);
  }
  return sum;
}

}  // namespace

void resample(const Level& level, const Warp& warp, Image& out) {
  const double w = warp.view.image.width, h = warp.view.image.height;
  const double sx = level.width / w, sy = level.height / h;
  const Kernel kernel(warp.density() * sx);
  const bool shades = warp.lens.shades(), splits = warp.lens.splitsColors();
  const F4 scale = set4(kDecodeStored), zero = set4(0);
  const Homography place(warp.view);
  const double halfW = w / 2 * (1 + 2e-6), halfH = h / 2 * (1 + 2e-6);
  parallelRows(out.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      float* to = out.row(y);
      for (int x = 0; x < out.width; x++, to += 3) {
        double cx, cy;
        place.apply(x + 0.5, y + 0.5, cx, cy);
        if (std::abs(cx) > halfW || std::abs(cy) > halfH) {
          to[0] = to[1] = to[2] = 0;
          continue;
        }
        double gx = cx, gy = cy;
        warp.lens.apply(gx, gy, 1);
        F4 light = sample(level, kernel, (gx + w / 2) * sx - 0.5, (gy + h / 2) * sy - 0.5);
        if (splits) {
          float rgb[4], other[4];
          store4(rgb, light);
          for (int c = 0; c < 3; c += 2) {
            double px = cx, py = cy;
            warp.lens.apply(px, py, c);
            store4(other, sample(level, kernel, (px + w / 2) * sx - 0.5, (py + h / 2) * sy - 0.5));
            rgb[c] = other[c];
          }
          light = load4(rgb);
        }
        light = max4(light * scale, zero);
        if (shades) light = light * set4(warp.lens.gain(gx * gx + gy * gy));
        store3(to, light);
      }
    }
  });
}

void readMaps(const Warp& warp, const std::vector<MapRead>& maps) {
  if (maps.empty()) return;
  const double w = warp.view.image.width, h = warp.view.image.height;
  const int mw = maps[0].slope->width, mh = maps[0].slope->height, width = maps[0].out->width;
  const Homography place(warp.view);
  parallelRows(maps[0].out->height, [&](int first, int last) {
    for (int y = first; y < last; y++)
      for (int x = 0; x < width; x++) {
        double cx, cy;
        place.apply(x + 0.5, y + 0.5, cx, cy);
        warp.lens.apply(cx, cy, 1);
        const float mx = std::clamp(static_cast<float>((cx / w + 0.5) * mw - 0.5), 0.0f, static_cast<float>(mw - 1));
        const float my = std::clamp(static_cast<float>((cy / h + 0.5) * mh - 0.5), 0.0f, static_cast<float>(mh - 1));
        const int x0 = std::min(static_cast<int>(mx), std::max(0, mw - 2)), y0 = std::min(static_cast<int>(my), std::max(0, mh - 2));
        const float fx = mx - static_cast<float>(x0), fy = my - static_cast<float>(y0);
        const std::size_t at = static_cast<std::size_t>(y0) * mw + x0;
        const std::size_t right = mw > 1 ? 1 : 0, below = mh > 1 ? mw : 0;
        const float a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
        for (const MapRead& m : maps) {
          const float *s = m.slope->px.data() + at, *o = m.offset->px.data() + at;
          m.out->row(y)[x] = (a * s[0] + b * s[right] + c * s[below] + d * s[below + right]) * m.guide->row(y)[x] +
                             (a * o[0] + b * o[right] + c * o[below] + d * o[below + right]);
        }
      }
  });
}

}  // namespace flux
