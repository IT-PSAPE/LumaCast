// How strongly a mask's adjustments apply at each pixel of a rendered picture.
#pragma once
#include "geometry.h"
#include "image.h"
#include "recipe_defs.h"

namespace flux {

// 0..1 for a buffer of outW x outH pixels placed by `map`. `displayedLuma` is
// the display-encoded brightness of the same buffer; only luminance shapes read
// it, so it may be empty when there are none.
Plane rasterizeMask(const MaskDef& mask, const ViewMap& map, int outW, int outH, const Plane& displayedLuma);

bool maskReadsLuma(const MaskDef& mask);

}  // namespace flux
