// The colour sliders, worked out in OKLab: a space where equal steps look
// equal, so hue stays put while saturation and brightness move.
#pragma once
#include <vector>

#include "color_space.h"
#include "photo.h"
#include "recipe_defs.h"

namespace flux {

// Rec.2020 light to lightness, green-red and blue-yellow.
void toOklab(const float* rgb, float* lab);

class ColorStage {
 public:
  ColorStage(const RecipeDef& recipe, const StartLook& look);
  bool active() const { return active_; }
  // Works on `n` linear Rec.2020 pixels in place. `saturation`, when given, is an
  // extra factor for each pixel (from masks).
  void apply(float* r, float* g, float* b, int n, const float* saturation) const;

 private:
  bool active_ = false, mixes_ = false, grades_ = false;
  float toLms_[9], toRgb_[9];
  float saturation_ = 1, vibrance_ = 0, color_ = 1;
  // Mixer and start look, one entry a degree: hue turn (radians), saturation factor, brightness.
  std::vector<float> turn_, fill_, light_;
  // Grading: colour push and brightness for shadows, midtones, highlights.
  float push_[3][3] = {};
  float split_ = 0;
};

// The colours a screen or file can hold. One outside moves towards grey until it
// fits, along a line on which hue looks the same: straight mixing with grey turns
// strong blues violet.
class Gamut {
 public:
  explicit Gamut(bool p3);
  // Rec.2020 light in, the output's own primaries out, 0..1.
  void convert(float* r, float* g, float* b, int n) const;

 private:
  void fit(float* rgb) const;
  float toOutput_[9], toLms_[9], fromLms_[9];
};

}  // namespace flux
