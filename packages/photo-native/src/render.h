// One render: the parts above put together, with what can be reused kept.
#pragma once
#include <atomic>
#include <optional>
#include <string>
#include <vector>

#include "develop.h"
#include "photo.h"
#include "recipe_defs.h"

namespace flux {

struct RenderJob {
  RecipeDef recipe;
  int maxEdge = 0;                 // 0 for full size
  std::optional<CropDef> region;   // 0..1 of the finished picture
  bool uncropped = false;
  int channels = 4;
  std::string maskId;              // the strength of this mask instead of the picture
  bool keep = false;               // reuse the prepared picture next time
  const std::atomic<bool>* wanted = nullptr;  // turns false when nobody waits for the picture any more
};

// Placement of the finished picture, and the part of it that is wanted.
ViewMap finishedView(const Photo& photo, const RenderJob& job);
PixelRect wantedPart(const ViewMap& view, const RenderJob& job);

// Writes the wanted part, row by row, `job.channels` bytes a pixel.
void render(const PhotoPtr& photo, const RenderJob& job, std::uint8_t* pixels, HistogramData* histogram);

// Names the repairs of a recipe, and the lens settings they depend on. Empty without repairs.
std::string spotsKey(const RecipeDef& recipe);
void forgetPrepared();

}  // namespace flux
