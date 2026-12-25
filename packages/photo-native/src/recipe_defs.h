// The flattened recipe (flattenRecipe in packages/photo-model) as plain structs.
// Numbers keep the recipe's own units: sliders -100..100, percents 0..100,
// exposure in stops, places 0..1 on the image, lengths as a share of its
// longer edge. recipe_read.cc fills these from the JS object.
#pragma once
#include <array>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace flux {

struct Point {
  double x = 0;
  double y = 0;
};

struct SpotDef {
  bool clone = false;  // false heals: texture from the source, colour from around the spot
  std::vector<Point> points;
  double radius = 0;
  double feather = 0;
  double opacity = 100;
  std::optional<Point> source;  // offset to where the replacement comes from
};

struct BrushStrokeDef {
  std::vector<Point> points;
  double radius = 0;
  double feather = 0;
  double flow = 100;
  bool erase = false;
};

enum class MaskShapeType { Linear, Radial, Brush, Luminance };

struct MaskShapeDef {
  MaskShapeType type = MaskShapeType::Linear;
  Point from, to;                        // Linear: full at `from` and behind it
  Point center;                          // Radial
  double radiusX = 0, radiusY = 0;       // Radial
  double angle = 0;                      // Radial, degrees clockwise
  double feather = 0;                    // Radial, Luminance
  std::vector<BrushStrokeDef> strokes;   // Brush
  double min = 0, max = 1;               // Luminance, as displayed
};

struct MaskPartDef {
  bool subtract = false;
  MaskShapeDef shape;
};

// The sliders the whole picture and a mask share.
struct LocalAdjust {
  double exposure = 0, contrast = 0, highlights = 0, shadows = 0, whites = 0, blacks = 0;
  double temperature = 0, tint = 0, saturation = 0, clarity = 0, dehaze = 0, sharpening = 0;
};

struct MaskDef {
  std::string id;
  bool enabled = true;
  bool invert = false;
  std::vector<MaskPartDef> parts;
  LocalAdjust adjust;
};

struct CropDef {
  double x = 0, y = 0, width = 1, height = 1;
};

struct GeometryDef {
  int rotation = 0;  // quarter turns clockwise
  bool flipX = false, flipY = false;
  double straighten = 0;
  double perspectiveX = 0, perspectiveY = 0;
  std::optional<CropDef> crop;
};

enum class DistortionModel { None, Poly3, Poly5, PtLens };

struct LensDef {
  double cameraCrop = 1, calibrationCrop = 1, aspect = 1.5, focal = 0;
  DistortionModel distortion = DistortionModel::None;
  std::array<double, 3> distortionTerms{0, 0, 0};
  bool hasTca = false;
  std::array<double, 6> tca{0, 0, 1, 0, 0, 1};  // red b c v, blue b c v
  bool hasVignette = false;
  std::array<double, 3> vignette{0, 0, 0};
};

using CurvePoints = std::vector<std::pair<double, double>>;
struct CurveSet {
  std::optional<CurvePoints> rgb, red, green, blue;
};

struct MixerBandDef {
  double hue = 0, saturation = 0, luminance = 0;
};
// In the order of `mixerColors`: red orange yellow green aqua blue purple magenta.
using MixerDef = std::array<MixerBandDef, 8>;

struct GradeWheelDef {
  double hue = 0, saturation = 0, luminance = 0;
};
struct GradingDef {
  GradeWheelDef shadows, midtones, highlights;
  double balance = 0;
};

struct RecipeDef {
  LocalAdjust adjust;  // adjust.sharpening is the Detail slider, 0..100
  double vibrance = 0;
  double monochrome = 0;  // 0..1
  std::vector<CurveSet> curves;
  std::optional<MixerDef> mixer;
  std::optional<GradingDef> grading;
  double texture = 0;
  double vignette = 0, grain = 0;
  double noiseLuminance = 0, noiseColor = 0;
  std::optional<LensDef> lens;  // absent when switched off
  double lensDistortion = 0, lensVignette = 0, defringe = 0;
  GeometryDef geometry;
  std::vector<SpotDef> spots;
  std::vector<MaskDef> masks;
};

}  // namespace flux
