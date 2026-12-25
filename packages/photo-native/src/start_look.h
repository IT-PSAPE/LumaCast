// A RAW file holds what the sensor saw, not a picture. The camera's own JPEG,
// stored beside it, shows how the photographer saw it: the tone curve and the
// colours are fitted to that, so a RAW file opens looking like the camera's screen.
#pragma once
#include <cstdint>

#include "photo.h"

namespace flux {

// `rgb` is that JPEG, upright, 8-bit sRGB, small (about 256 px). Without one
// (null) the photo gets an ordinary contrast curve.
StartLook startLook(const Photo& photo, const std::uint8_t* rgb, int width, int height);

}  // namespace flux
