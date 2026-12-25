// From the light of the photo to finished 8-bit pixels: every light and colour
// slider, pixel by pixel.
#pragma once
#include <array>
#include <cstdint>

#include "prepare.h"

namespace flux {

struct HistogramData {
  std::array<std::array<std::uint32_t, 256>, 4> bins{};  // red, green, blue, luminance
};

struct Output {
  std::uint8_t* pixels = nullptr;  // the wanted part, row by row
  int channels = 4;                // 3 or 4
  bool p3 = false;
  HistogramData* histogram = nullptr;
  bool corners = false;            // the photo may not fill the picture; what it leaves is transparent
};

void develop(Prepared& prepared, const StartLook& look, const RecipeDef& recipe, const Output& out);

// The strength of a mask over `light`.
Plane maskStrength(Prepared& prepared, const StartLook& look, const RecipeDef& recipe, const MaskDef& mask);

}  // namespace flux
