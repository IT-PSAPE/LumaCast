#include "prepare.h"

#include "detail.h"
#include "simd.h"

namespace flux {

void gaussBlur(const Plane& in, Plane& out, double sigma) {
  const int w = in.width, h = in.height, radius = std::max(1, static_cast<int>(std::ceil(sigma * 3)));
  std::vector<float> k(radius + 1);
  double sum = 0;
  for (int i = 0; i <= radius; i++) {
    const double v = std::exp(-0.5 * i * i / (sigma * sigma));
    k[i] = static_cast<float>(v);
    sum += i ? 2 * v : v;
  }
  for (float& v : k) v = static_cast<float>(v / sum);
  if (out.width != w || out.height != h) out = Plane::unset(w, h);
  parallelRows(h, [&](int first, int last) {
    std::vector<float> line(static_cast<std::size_t>(w) + 2 * radius);
    for (int y = first; y < last; y++) {
      float* mid = line.data() + radius;
      const float* c = in.row(y);
      for (int x = 0; x < w; x++) mid[x] = c[x] * k[0];
      for (int j = 1; j <= radius; j++) {
        const float *a = in.row(std::max(0, y - j)), *b = in.row(std::min(h - 1, y + j));
        const float f = k[j];
        for (int x = 0; x < w; x++) mid[x] += (a[x] + b[x]) * f;
      }
      for (int j = 1; j <= radius; j++) mid[-j] = mid[0], mid[w - 1 + j] = mid[w - 1];
      float* to = out.row(y);
      for (int x = 0; x < w; x++) to[x] = mid[x] * k[0];
      for (int j = 1; j <= radius; j++) {
        const float *a = mid - j, *b = mid + j;
        const float f = k[j];
        for (int x = 0; x < w; x++) to[x] += (a[x] + b[x]) * f;
      }
    }
  });
}

const Plane& Prepared::stops() {
  if (stops_.px.empty()) {
    stops_ = Plane::unset(light.width, light.height);
    parallelRows(light.height, [&](int first, int last) {
      for (int y = first; y < last; y++) {
        const float* p = light.row(y);
        float* out = stops_.row(y);
        for (int x = 0; x < light.width; x++) out[x] = fastLog2(luma(p[x * 3], p[x * 3 + 1], p[x * 3 + 2]) + kLightFloor);
      }
    });
  }
  return stops_;
}

const Plane& Prepared::root() {
  if (root_.px.empty()) {
    root_ = Plane::unset(light.width, light.height);
    parallelRows(light.height, [&](int first, int last) {
      for (int y = first; y < last; y++) {
        const float* p = light.row(y);
        float* out = root_.row(y);
        for (int x = 0; x < light.width; x++) out[x] = std::sqrt(luma(p[x * 3], p[x * 3 + 1], p[x * 3 + 2]));
      }
    });
  }
  return root_;
}

void Prepared::read(const GuidedMap& map, const Plane& over, Plane& out) {
  out = Plane::unset(light.width, light.height);
  readMaps(warp, {{&map.slope, &map.offset, &over, &out}});
}

const Plane& Prepared::base() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (base_.px.empty()) read(guide_->base, stops(), base_);
  return base_;
}

const Plane& Prepared::haze() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (haze_.px.empty()) read(guide_->haze, root(), haze_);
  return haze_;
}

const Plane& Prepared::local() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (local_.px.empty()) {
    Plane fine = Plane::unset(light.width, light.height), broad = Plane::unset(light.width, light.height);
    readMaps(warp, {{&guide_->fine.slope, &guide_->fine.offset, &stops(), &fine}, {&guide_->local.slope, &guide_->local.offset, &stops(), &broad}});
    parallelRows(light.height, [&](int first, int last) {
      for (int y = first; y < last; y++) {
        float* to = fine.row(y);
        const float* from = broad.row(y);
        for (int x = 0; x < light.width; x++) to[x] -= from[x];
      }
    });
    local_ = std::move(fine);
  }
  return local_;
}

// Detail between two sizes (in pixels of the photo), as stops. Differences below
// `quiet` are mostly noise and count less.
void Prepared::band(double smaller, double larger, float quiet, Plane& out) {
  const Plane& light = root();
  Plane broad;
  gaussBlur(light, broad, std::max(0.15, larger * scale()));
  const Plane* sharp = &light;
  Plane softened;
  if (smaller * scale() > 0.2) {
    gaussBlur(light, softened, smaller * scale());
    sharp = &softened;
  }
  parallelRows(light.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float *s = sharp->row(y), *p = light.row(y);
      float* o = broad.row(y);
      for (int x = 0; x < light.width; x++) {
        const float d = s[x] - o[x], size = std::fabs(d);
        const float v = 2.885f * d * (size / (size + quiet)) / (p[x] + 0.05f);
        o[x] = v < -1.5f ? -1.5f : v > 1.5f ? 1.5f : v;
      }
    }
  });
  out = std::move(broad);
}

const Plane& Prepared::texture() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (texture_.px.empty()) band(1.2, 5.5, 0.004f, texture_);
  return texture_;
}

const Plane& Prepared::edges() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (edges_.px.empty()) band(0, 0.9, 0.006f, edges_);
  return edges_;
}

std::shared_ptr<const SceneGuide> Prepared::guide() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return guide_;
}

std::size_t Prepared::bytes() const {
  std::lock_guard<std::mutex> lock(mutex_);
  std::size_t floats = light.px.size();
  for (const Plane* p : {&stops_, &root_, &base_, &local_, &haze_, &texture_, &edges_}) floats += p->px.size();
  return floats * sizeof(float);
}

std::shared_ptr<Prepared> prepare(Photo& photo, const RecipeDef& recipe, const std::string& spotsKey, const ViewMap& whole, const PixelRect& rect) {
  Warp warp{whole, LensMap({static_cast<double>(photo.width), static_cast<double>(photo.height)}, recipe)};
  const int margin = static_cast<int>(std::ceil(detailReach(recipe) / warp.density())) + 2;
  const int x0 = std::max(0, rect.x - margin), y0 = std::max(0, rect.y - margin);
  const int x1 = std::min(static_cast<int>(whole.outWidth), rect.x + rect.width + margin), y1 = std::min(static_cast<int>(whole.outHeight), rect.y + rect.height + margin);
  const int level = levelFor(photo, warp);
  warp.view.originX = x0;
  warp.view.originY = y0;
  Image light = Image::unset(x1 - x0, y1 - y0);
  resample(*photo.healed(level, recipe, spotsKey), warp, light);
  cleanUp(light, photo, recipe, 1 / warp.density());
  return std::make_shared<Prepared>(std::move(light), warp, PixelRect{rect.x - x0, rect.y - y0, rect.width, rect.height});
}

void Prepared::need(Photo& photo, const RecipeDef& recipe, const std::string& spotsKey) {
  const auto uses = [](const LocalAdjust& a) { return a.exposure != 0 || a.highlights != 0 || a.shadows != 0 || a.clarity != 0 || a.dehaze != 0; };
  bool wanted = uses(recipe.adjust);
  GuideParts parts{recipe.adjust.clarity != 0, recipe.adjust.dehaze != 0};
  for (const MaskDef& m : recipe.masks) {
    if (!m.enabled) continue;
    wanted = wanted || uses(m.adjust);
    parts = {parts.clarity || m.adjust.clarity != 0, parts.haze || m.adjust.dehaze != 0};
  }
  std::lock_guard<std::mutex> lock(mutex_);
  if (!wanted || (guide_ && guide_->parts.covers(parts))) return;
  if (guide_) {
    parts = {parts.clarity || guide_->parts.clarity, parts.haze || guide_->parts.haze};
    replaced_.push_back(guide_);
  }
  guide_ = photo.guide(recipe, spotsKey, parts);
}

}  // namespace flux
