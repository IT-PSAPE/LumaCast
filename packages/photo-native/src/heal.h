// Spot repair on the upright picture, before crop and tone.
#pragma once
#include <vector>

#include "image.h"
#include "recipe_defs.h"

namespace flux {

// Repairs the spots in order, on any mip level of the picture. A spot without
// a source gets one from `findHealSource` on this level; to make every level
// choose alike, fill the sources first with `resolveSpots`.
void applySpots(Image& img, const std::vector<SpotDef>& spots);

// Chooses where a spot's replacement comes from, as an offset in image
// coordinates. `others` are places to keep away from, such as other blemishes.
// False when there is no room for a source; the offset is then the least bad.
bool findHealSource(const Image& img, const SpotDef& spot, double& dx, double& dy,
                    const std::vector<SpotDef>* others = nullptr);

// Spots with every missing source filled in. Call it on one fixed level (about
// 2000 px on the longer edge) and use the result on all levels.
std::vector<SpotDef> resolveSpots(const Image& level, const std::vector<SpotDef>& spots);

}  // namespace flux
