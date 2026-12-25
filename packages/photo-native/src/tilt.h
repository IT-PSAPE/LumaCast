// Which way is up, judged by the straight lines in a picture.
#pragma once
#include <optional>

#include "image.h"

namespace flux {

// Degrees clockwise that level the picture, or nothing when its lines do not
// agree. `luma` is display-encoded brightness, about 1000 px on the longer edge.
std::optional<double> measureTilt(const Plane& luma);

}  // namespace flux
