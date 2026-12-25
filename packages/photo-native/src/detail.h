// Noise reduction and colour fringes, on the light of the picture before any
// slider brightens it.
#pragma once
#include "image.h"
#include "photo.h"
#include "recipe_defs.h"

namespace flux {

// How far around a pixel these filters look, in pixels of the photo.
double detailReach(const RecipeDef& recipe);

// `scale` is the size of a finished pixel against the photo's: 0.25 for a render at a quarter.
void cleanUp(Image& light, const Photo& photo, const RecipeDef& recipe, double scale);

// Measures the noise of a photo in its flattest places: `noiseLuma` and `noiseChroma`.
void measureNoise(Photo& photo);

}  // namespace flux
