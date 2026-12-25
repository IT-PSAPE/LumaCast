// Spot repair on the upright picture, before crop and tone.
#pragma once
#include <vector>

#include "image.h"
#include "recipe_defs.h"

namespace flux {

// Repairs the spots in order, on any mip level of the picture. Each needs a source.
void applySpots(Image& img, const std::vector<SpotDef>& spots);

// Chooses where a spot's replacement comes from, as an offset in image
// coordinates. `others` are places to keep away from, such as other blemishes.
Point findHealSource(const Image& img, const SpotDef& spot, const std::vector<SpotDef>* others = nullptr);

// Spots with every missing source filled in. Call it on one fixed level (about
// 2000 px on the longer edge) and use the result on all levels.
std::vector<SpotDef> resolveSpots(const Image& level, const std::vector<SpotDef>& spots);

}  // namespace flux
