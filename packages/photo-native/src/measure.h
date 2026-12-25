// Numbers about a photo: for curating, for automatic light and colour, and for
// checking a finished picture.
#pragma once
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "faces.h"
#include "image.h"
#include "recipe_defs.h"

namespace flux {

struct Measures {
  double sharpness = 0;   // 0..100, of the sharpest part
  double brightness = 0;  // mean as displayed, 0..1
  double blackShare = 0, whiteShare = 0;
  std::vector<FaceBox> faces;   // with their sharpness
  std::optional<double> tilt;   // degrees clockwise that level the picture
  std::string fingerprint;      // 16 hex digits
};

// `small` is the untouched upright picture. Give it about 1600 px on the longer
// edge for every photo: sharpness is only comparable at one size.
Measures measurePhoto(const Image& small, std::vector<FaceBox> faces);

// Mirrors RenderStats in packages/photo-model/src/analysis.ts.
struct Stats {
  double mean = 0, median = 0, low = 0, high = 0, contrast = 0;
  double blackShare = 0, whiteShare = 0, saturation = 0, warmth = 0, tint = 0;
};
Stats statsOf(const std::uint8_t* rgba, int w, int h);

struct AutoLight {
  double exposure = 0, contrast = 0, highlights = 0, shadows = 0, whites = 0, blacks = 0, vibrance = 0;
};
// Renders the small picture with these light settings through the real pipeline
// and returns 8-bit sRGB RGBA of the same size.
using LightPreview = std::function<std::vector<std::uint8_t>(const AutoLight&)>;
// One-click light for the picture as it is cropped and balanced now. About
// 256 px on the longer edge is plenty. `faces` are 0..1 of this same picture.
AutoLight autoLight(int w, int h, const LightPreview& render, const std::vector<FaceBox>& faces);

struct WhiteBalance {
  double temperature = 0, tint = 0;
};
// `img` is the picture before white balance. With `at` (0..1) that place turns
// neutral; without it the whole picture is judged, cautiously.
WhiteBalance judgeWhiteBalance(const Image& img, std::optional<Point> at = std::nullopt);

}  // namespace flux
