// What the light of the whole scene looks like, measured once on a small copy.
// Every render reads the same maps, so a close-up, a thumbnail and an export
// all brighten the same shadows by the same amount.
#pragma once
#include <string>
#include <vector>

#include "image.h"
#include "photo.h"
#include "recipe_defs.h"

namespace flux {

constexpr int kGuideEdge = 900;  // the copy has at least this many pixels on its longer edge

// Brightness in stops, with a floor so that noise in black does not count.
constexpr float kLightFloor = 1.0f / 512;

// Smooth brightness as a line over the pixel's own: edges stay where they are at any size.
struct GuidedMap {
  Plane slope, offset;
};

struct SceneGuide {
  GuidedMap base;   // broad light and shade, for highlights and shadows
  GuidedMap local;  // the surroundings a detail stands out from, for clarity
  GuidedMap fine;   // the picture without its finest texture, for clarity
  GuidedMap haze;   // share of haze, over the square root of brightness
  float air[3] = {1, 1, 1};  // the colour of the haze
};

std::string guideKey(const RecipeDef& recipe, const std::string& spotsKey);
SceneGuide makeGuide(const Photo& photo, const Level& level, const RecipeDef& recipe);

void boxBlur(Plane& plane, int radius);

}  // namespace flux
