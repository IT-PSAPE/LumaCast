#include "render.h"

#include <list>

namespace flux {
namespace {

// The last few prepared pictures, so that a slider does not start from the file.
class PreparedCache {
 public:
  std::shared_ptr<Prepared> find(const std::string& key) {
    std::lock_guard<std::mutex> lock(mutex_);
    for (auto it = entries_.begin(); it != entries_.end(); ++it)
      if (it->first == key) {
        entries_.splice(entries_.begin(), entries_, it);
        return entries_.front().second;
      }
    return nullptr;
  }
  void add(const std::string& key, std::shared_ptr<Prepared> value) {
    std::lock_guard<std::mutex> lock(mutex_);
    entries_.emplace_front(key, std::move(value));
    std::size_t total = 0, count = 0;
    for (auto it = entries_.begin(); it != entries_.end();) {
      total += it->second->bytes();
      if (++count > 1 && (total > kLimit || count > 6)) it = entries_.erase(it);
      else ++it;
    }
  }
  void clear() {
    std::lock_guard<std::mutex> lock(mutex_);
    entries_.clear();
  }

 private:
  static constexpr std::size_t kLimit = 300u << 20;
  std::mutex mutex_;
  std::list<std::pair<std::string, std::shared_ptr<Prepared>>> entries_;
};
PreparedCache& cache = *new PreparedCache;  // never destroyed: a render may outlive the end of the program

struct Key {
  std::string text;
  void add(double v) { text.append(reinterpret_cast<const char*>(&v), sizeof v); }
  void addLens(const RecipeDef& r) {
    add(r.lensDistortion);
    if (!r.lens) return;
    const LensDef& l = *r.lens;
    for (const double n : {l.cameraCrop, l.calibrationCrop, l.aspect, double(int(l.distortion)), double(l.hasTca), double(l.hasVignette)}) add(n);
    for (const double n : l.distortionTerms) add(n);
    for (const double n : l.tca) add(n);
    for (const double n : l.vignette) add(n);
  }
};

std::string prepareKey(const Photo& photo, const RecipeDef& r, const std::string& spots, const ViewMap& v, const PixelRect& rect) {
  Key k;
  k.add(static_cast<double>(photo.id));
  const GeometryDef& g = r.geometry;
  for (const double n : {double(g.rotation), double(g.flipX), double(g.flipY), g.straighten, g.perspectiveX, g.perspectiveY, v.crop.x, v.crop.y, v.crop.width, v.crop.height, v.outWidth, v.outHeight,
                         double(rect.x), double(rect.y), double(rect.width), double(rect.height), r.noiseLuminance, r.noiseColor, r.defringe, r.lensVignette})
    k.add(n);
  k.addLens(r);
  return k.text + spots;
}

const MaskDef* findMask(const RecipeDef& r, const std::string& id) {
  for (const MaskDef& m : r.masks)
    if (m.id == id) return &m;
  return nullptr;
}

}  // namespace

void forgetPrepared() { cache.clear(); }

std::string spotsKey(const RecipeDef& recipe) {
  if (recipe.spots.empty()) return "";
  Key k;
  k.addLens(recipe);
  for (const SpotDef& s : recipe.spots) {
    for (const double n : {double(s.clone), s.radius, s.feather, s.opacity, double(s.source.has_value()), s.source ? s.source->x : 0, s.source ? s.source->y : 0, double(s.points.size())}) k.add(n);
    for (const Point& p : s.points) k.add(p.x), k.add(p.y);
  }
  return k.text;
}

ViewMap finishedView(const Photo& photo, const RenderJob& job) {
  const SizeD image{static_cast<double>(photo.width), static_cast<double>(photo.height)};
  const GeometryDef& g = job.recipe.geometry;
  const CropDef crop = job.uncropped ? CropDef{} : shownCrop(image, g);
  const SizeD frame = frameSize(image, g);
  double w = std::max(1.0, std::round(crop.width * frame.width)), h = std::max(1.0, std::round(crop.height * frame.height));
  const double edge = std::max(w, h);
  if (job.maxEdge > 0 && edge > job.maxEdge) {
    w = std::max(1.0, std::round(w * job.maxEdge / edge));
    h = std::max(1.0, std::round(h * job.maxEdge / edge));
  }
  return makeView(image, g, crop, w, h);
}

PixelRect wantedPart(const ViewMap& view, const RenderJob& job) {
  const int width = static_cast<int>(view.outWidth), height = static_cast<int>(view.outHeight);
  PixelRect want{0, 0, width, height};
  if (job.region) {
    const auto edge = [](double v, int size) { return std::clamp(static_cast<int>(std::lround(v * size)), 0, size); };
    want.x = std::min(edge(job.region->x, width), width - 1);
    want.y = std::min(edge(job.region->y, height), height - 1);
    want.width = std::max(1, edge(job.region->x + job.region->width, width) - want.x);
    want.height = std::max(1, edge(job.region->y + job.region->height, height) - want.y);
  }
  return want;
}

void render(const PhotoPtr& photo, const RenderJob& job, std::uint8_t* out, HistogramData* histogram) {
  const ViewMap view = finishedView(*photo, job);
  const PixelRect want = wantedPart(view, job);
  const std::size_t stride = static_cast<std::size_t>(want.width) * job.channels;
  const std::string spots = spotsKey(job.recipe);
  const std::size_t pixels = static_cast<std::size_t>(want.width) * want.height;
  const bool keep = job.keep && pixels < 9'000'000;
  // Large pictures are made in bands, which keeps an export of any size within
  // a few hundred megabytes. A band equals the same rows of the whole.
  const int band = keep || pixels < 6'000'000 ? want.height : std::max(256, static_cast<int>(6'000'000 / want.width));
  std::shared_ptr<const SceneGuide> guide;  // the same one for every band
  for (int y = 0; y < want.height && (!job.wanted || *job.wanted); y += band) {
    const PixelRect rect{want.x, want.y + y, want.width, std::min(band, want.height - y)};
    std::shared_ptr<Prepared> prepared;
    std::string key;
    if (keep) {
      key = prepareKey(*photo, job.recipe, spots, view, rect);
      prepared = cache.find(key);
    }
    if (!prepared) {
      prepared = prepare(*photo, job.recipe, spots, view, rect);
      if (keep) cache.add(key, prepared);
    }
    prepared->need(*photo, job.recipe, spots);
    guide = prepared->guide();
    std::uint8_t* to = out + stride * y;
    if (const MaskDef* mask = job.maskId.empty() ? nullptr : findMask(job.recipe, job.maskId)) {
      const Plane strength = maskStrength(*prepared, photo->look, job.recipe, *mask);
      for (int row = 0; row < rect.height; row++) {
        const float* in = strength.row(row + prepared->inner.y) + prepared->inner.x;
        for (int x = 0; x < rect.width; x++, to += job.channels) {
          to[0] = to[1] = to[2] = static_cast<std::uint8_t>(std::clamp(in[x], 0.0f, 1.0f) * 255 + 0.5f);
          if (job.channels == 4) to[3] = 255;
        }
      }
    } else {
      develop(*prepared, photo->look, job.recipe, {to, job.channels, histogram, job.uncropped});
    }
  }
  if (!keep && !job.recipe.spots.empty()) photo->forgetRepairs();
}

}  // namespace flux
