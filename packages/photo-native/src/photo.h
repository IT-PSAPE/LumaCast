// An opened photo: upright, as read from the file, at several sizes.
#pragma once
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "color_space.h"
#include "image.h"
#include "recipe_defs.h"

namespace flux {

// Pixels rest as 16-bit square roots, which keeps shadows finer than any camera
// records at half the memory of floats, and costs one multiplication to read.
constexpr float kStoredPeak = 4.0f;
constexpr float kDecodeStored = kStoredPeak / (65535.0f * 65535.0f);
inline std::uint16_t encodeStored(float v) {
  const float c = v < 0 ? 0 : v > kStoredPeak ? kStoredPeak : v;
  return static_cast<std::uint16_t>(std::sqrt(c / kStoredPeak) * 65535.0f + 0.5f);
}

struct Level {
  int width = 0;
  int height = 0;
  std::vector<std::uint16_t> px;  // RGB, with one spare value so that four can be read at once

  Level() = default;
  Level(int w, int h) : width(w), height(h), px(static_cast<std::size_t>(w) * h * 3 + 1) {}
  std::uint16_t* row(int y) { return px.data() + static_cast<std::size_t>(y) * width * 3; }
  const std::uint16_t* row(int y) const { return px.data() + static_cast<std::size_t>(y) * width * 3; }
  Image toImage() const;
  static Level fromImage(const Image& img);
};
using LevelPtr = std::shared_ptr<const Level>;

// Turns scene light into the picture the camera showed: a colour matrix, a curve
// over 0..1, and what the camera does to single hues. Only RAW files have one.
struct StartLook {
  std::vector<float> curve;  // linear out over sqrt(linear in), empty for none
  Mat3 matrix;
  // Round the OKLab hue circle in equal steps: turn (radians), change of
  // saturation and of brightness, as the colour mixer means them. Empty for none.
  struct Hue {
    float turn = 0, fill = 0, light = 0;
  };
  std::vector<Hue> hues;
};

struct SceneGuide;  // guide.h

class Photo {
 public:
  const std::uint64_t id = nextId();  // unlike an address, never used twice
  int width = 0, height = 0;  // upright size of the original
  bool raw = false;
  // How noisy the original is: spread of brightness and colour, in square-root units.
  float noiseLuma = 0, noiseChroma = 0;
  StartLook look;
  std::vector<LevelPtr> levels;  // largest first, each half the one before

  void buildLevels(Level full);
  std::size_t bytes() const;
  double scaleOf(int level) const { return static_cast<double>(levels[level]->width) / width; }

  // The level with its blemishes repaired. The last set of repairs is kept until `forgetRepairs`.
  LevelPtr healed(int level, const std::vector<SpotDef>& spots, const std::string& key);
  Point healSource(const SpotDef& spot);
  // Kept only as long as someone uses it: it is large, and most photos in a folder need none.
  std::shared_ptr<const SceneGuide> guide(const RecipeDef& recipe, const std::string& spotsKey);
  void forgetRepairs();

 private:
  static std::uint64_t nextId();
  Image searchLevel() const;  // where replacements for blemishes are looked for, at every render size
  const std::vector<SpotDef>& resolved(const std::vector<SpotDef>& spots, const std::string& key);
  std::mutex mutex_;
  std::string healKey_;
  std::vector<SpotDef> resolved_;
  std::vector<LevelPtr> healed_;
  std::string guideKey_;
  std::weak_ptr<const SceneGuide> guide_;
};
using PhotoPtr = std::shared_ptr<Photo>;

// Makes a photo from decoded pixels. `curve` turns a stored value into light;
// `toRec2020` is the file's colour space.
struct PixelSource {
  const void* data = nullptr;
  int width = 0, height = 0, channels = 3;
  bool sixteenBit = false;
  std::vector<float> curve[3];  // 256 or 65536 entries each
  Mat3 toRec2020;
};
PhotoPtr photoFromPixels(const PixelSource& source, int fullWidth, int fullHeight);

}  // namespace flux
