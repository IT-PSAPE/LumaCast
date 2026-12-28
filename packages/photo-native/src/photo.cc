#include "photo.h"

#include <atomic>

#include "detail.h"
#include "guide.h"
#include "heal.h"
#include "parallel.h"
#include "warp.h"

namespace flux {

Image Level::toImage() const {
  Image img(width, height);
  parallelRows(height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const std::uint16_t* in = row(y);
      float* out = img.row(y);
      for (int i = 0; i < width * 3; i++) {
        const float v = in[i];
        out[i] = v * v * kDecodeStored;
      }
    }
  });
  return img;
}

Level Level::fromImage(const Image& img) {
  Level level(img.width, img.height);
  parallelRows(img.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      const float* in = img.row(y);
      std::uint16_t* out = level.row(y);
      for (int i = 0; i < img.width * 3; i++) out[i] = encodeStored(in[i]);
    }
  });
  return level;
}

namespace {

// Averages light over 2x2 pixels. An odd last row or column is shared out by
// weighting, so that small levels stay aligned with the original.
Level halve(const Level& from) {
  const int w = std::max(1, from.width / 2), h = std::max(1, from.height / 2);
  Level to(w, h);
  const double sx = static_cast<double>(from.width) / w, sy = static_cast<double>(from.height) / h;
  const bool even = from.width == w * 2 && from.height == h * 2;
  parallelRows(h, [&](int first, int last) {
    std::vector<float> sum(static_cast<std::size_t>(w) * 3);
    for (int y = first; y < last; y++) {
      std::uint16_t* out = to.row(y);
      if (even) {
        const std::uint16_t *a = from.row(y * 2), *b = from.row(y * 2 + 1);
        for (int x = 0; x < w; x++)
          for (int c = 0; c < 3; c++) {
            const float p = a[x * 6 + c], q = a[x * 6 + 3 + c], r = b[x * 6 + c], s = b[x * 6 + 3 + c];
            sum[x * 3 + c] = (p * p + q * q + r * r + s * s) * 0.25f;
          }
      } else {
        std::fill(sum.begin(), sum.end(), 0.0f);
        const double y0 = y * sy, y1 = (y + 1) * sy;
        for (int fy = static_cast<int>(y0); fy < std::min<double>(from.height, y1); fy++) {
          const float wy = static_cast<float>((std::min<double>(fy + 1, y1) - std::max<double>(fy, y0)) / sy);
          if (wy <= 0) continue;
          const std::uint16_t* in = from.row(fy);
          for (int x = 0; x < w; x++) {
            const double x0 = x * sx, x1 = (x + 1) * sx;
            for (int fx = static_cast<int>(x0); fx < std::min<double>(from.width, x1); fx++) {
              const float wx = wy * static_cast<float>((std::min<double>(fx + 1, x1) - std::max<double>(fx, x0)) / sx);
              for (int c = 0; c < 3; c++) {
                const float v = in[fx * 3 + c];
                sum[x * 3 + c] += v * v * wx;
              }
            }
          }
        }
      }
      for (int i = 0; i < w * 3; i++) out[i] = static_cast<std::uint16_t>(std::sqrt(sum[i]) + 0.5f);
    }
  });
  return to;
}

LensMap lensOf(const Photo& photo, const RecipeDef& recipe) { return LensMap({static_cast<double>(photo.width), static_cast<double>(photo.height)}, recipe); }

// What a spot's source is measured from.
Point middleOf(const SpotDef& spot) {
  Point sum;
  for (const Point& p : spot.points) sum.x += p.x, sum.y += p.y;
  return {sum.x / spot.points.size(), sum.y / spot.points.size()};
}

// Spots are given on the lens-corrected photo and repaired on the sensor image.
SpotDef onSensor(const LensMap& lens, const SpotDef& spot, double width, double height) {
  if (!lens.bends() || spot.points.empty()) return spot;
  SpotDef out = spot;
  const double across = spot.radius * std::max(width, height) / width, down = spot.radius * std::max(width, height) / height;
  double stretch = 0;
  for (std::size_t i = 0; i < spot.points.size(); i++) {
    const Point& p = spot.points[i];
    const Point at = out.points[i] = lens.toSensor(p), right = lens.toSensor({p.x + across, p.y}), below = lens.toSensor({p.x, p.y + down});
    stretch = std::max({stretch, std::hypot((right.x - at.x) * width, (right.y - at.y) * height), std::hypot((below.x - at.x) * width, (below.y - at.y) * height)});
  }
  out.radius = stretch / std::max(width, height);
  if (spot.source) {
    const Point from = middleOf(spot), a = lens.toSensor(from), b = lens.toSensor({from.x + spot.source->x, from.y + spot.source->y});
    out.source = Point{b.x - a.x, b.y - a.y};
  }
  return out;
}

}  // namespace

std::uint64_t Photo::nextId() {
  static std::atomic<std::uint64_t> last{0};
  return ++last;
}

void Photo::buildLevels(Level full) {
  levels.clear();
  levels.push_back(std::make_shared<const Level>(std::move(full)));
  while (std::max(levels.back()->width, levels.back()->height) > 200 && std::min(levels.back()->width, levels.back()->height) > 8)
    levels.push_back(std::make_shared<const Level>(halve(*levels.back())));
  measureNoise(*this);
}

std::size_t Photo::bytes() const {
  std::size_t total = 0;
  for (const auto& level : levels) total += level->px.size() * sizeof(std::uint16_t);
  return total;
}

Image Photo::searchLevel() const {
  int pick = 0;
  while (pick + 1 < static_cast<int>(levels.size()) && std::max(levels[pick + 1]->width, levels[pick + 1]->height) >= 1500) pick++;
  return levels[pick]->toImage();
}

Point Photo::healSource(const RecipeDef& recipe, const SpotDef& spot) {
  const LensMap lens = lensOf(*this, recipe);
  const Point found = findHealSource(searchLevel(), onSensor(lens, spot, width, height));
  if (!lens.bends() || spot.points.empty()) return found;
  const Point from = middleOf(spot), at = lens.toSensor(from), source = lens.fromSensor({at.x + found.x, at.y + found.y});
  return {source.x - from.x, source.y - from.y};
}

LevelPtr Photo::healed(int level, const RecipeDef& recipe, const std::string& spotsKey) {
  if (recipe.spots.empty()) return levels[level];
  std::lock_guard<std::mutex> lock(mutex_);
  const Hurry hurry;
  if (spotsKey != healKey_) {
    const LensMap lens = lensOf(*this, recipe);
    std::vector<SpotDef> spots;
    bool open = false;
    for (const SpotDef& s : recipe.spots) spots.push_back(onSensor(lens, s, width, height)), open = open || !s.source;
    resolved_ = open ? resolveSpots(searchLevel(), spots) : std::move(spots);
    healed_.assign(levels.size(), nullptr);
    healKey_ = spotsKey;
  }
  if (!healed_[level]) {
    Image img = levels[level]->toImage();
    applySpots(img, resolved_);
    healed_[level] = std::make_shared<const Level>(Level::fromImage(img));
  }
  return healed_[level];
}

void Photo::forgetRepairs() {
  std::lock_guard<std::mutex> lock(mutex_);
  healKey_.clear();
  resolved_.clear();
  healed_.clear();
}

std::shared_ptr<const SceneGuide> Photo::guide(const RecipeDef& recipe, const std::string& spotsKey, GuideParts parts) {
  const std::string key = guideKey(recipe, spotsKey);
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (guideKey_ == key)
      if (auto kept = guide_.lock()) {
        if (kept->parts.covers(parts)) return kept;
        // With what it already had, so that two sliders do not take turns.
        parts = {parts.clarity || kept->parts.clarity, parts.haze || kept->parts.haze};
      }
  }
  int pick = 0;
  while (pick + 1 < static_cast<int>(levels.size()) && std::max(levels[pick + 1]->width, levels[pick + 1]->height) >= kGuideEdge) pick++;
  auto made = std::make_shared<const SceneGuide>(makeGuide(*this, *healed(pick, recipe, spotsKey), recipe, parts));
  std::lock_guard<std::mutex> lock(mutex_);
  guideKey_ = key;
  guide_ = made;
  return made;
}

PhotoPtr photoFromPixels(const PixelSource& s, int fullWidth, int fullHeight) {
  auto photo = std::make_shared<Photo>();
  photo->width = fullWidth;
  photo->height = fullHeight;
  Level level(s.width, s.height);
  float m[9];
  for (int i = 0; i < 9; i++) m[i] = static_cast<float>(s.toRec2020.m[i]);
  parallelRows(s.height, [&](int first, int last) {
    for (int y = first; y < last; y++) {
      std::uint16_t* out = level.row(y);
      const std::size_t start = static_cast<std::size_t>(y) * s.width * s.channels;
      for (int x = 0; x < s.width; x++) {
        const std::size_t i = start + static_cast<std::size_t>(x) * s.channels;
        float v[3];
        for (int c = 0; c < 3; c++) {
          const std::size_t at = i + (s.channels >= 3 ? c : 0);
          v[c] = s.curve[c][s.sixteenBit ? static_cast<const std::uint16_t*>(s.data)[at] : static_cast<const std::uint8_t*>(s.data)[at]];
        }
        out[x * 3] = encodeStored(m[0] * v[0] + m[1] * v[1] + m[2] * v[2]);
        out[x * 3 + 1] = encodeStored(m[3] * v[0] + m[4] * v[1] + m[5] * v[2]);
        out[x * 3 + 2] = encodeStored(m[6] * v[0] + m[7] * v[1] + m[8] * v[2]);
      }
    }
  });
  photo->buildLevels(std::move(level));
  return photo;
}

}  // namespace flux
