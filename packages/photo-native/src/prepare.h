// The part of a render that depends on geometry, lens, repairs and noise
// reduction but on no light or colour slider. It is kept between renders, so
// those sliders only run `develop`.
#pragma once
#include <memory>
#include <mutex>

#include "guide.h"
#include "image.h"
#include "photo.h"
#include "recipe_defs.h"
#include "warp.h"

namespace flux {

struct PixelRect {
  int x = 0, y = 0, width = 0, height = 0;
};

class Prepared {
 public:
  Image light;     // with some margin around the wanted part, for the filters below
  Warp warp;       // its view starts where `light` does
  PixelRect inner;  // the wanted part inside `light`

  Prepared(Image l, Warp w, PixelRect i) : light(std::move(l)), warp(std::move(w)), inner(i) {}
  // Fetches the scene's maps if the recipe reads them. Before `develop`.
  void need(Photo& photo, const RecipeDef& recipe, const std::string& spotsKey);
  std::shared_ptr<const SceneGuide> guide() const;  // null until needed

  // Maps of the size of `light`, made when a slider first needs them.
  const Plane& base();     // broad brightness of the scene, in stops
  const Plane& local();    // stops a place stands out from its surroundings
  const Plane& haze();     // share of haze
  const Plane& texture();  // stops of fine detail
  const Plane& edges();    // stops of the finest detail
  std::size_t bytes() const;

 private:
  const Plane& stops();
  const Plane& root();
  void read(const GuidedMap& map, const Plane& over, Plane& out);
  void band(double smaller, double larger, float quiet, Plane& out);
  double scale() const { return 1 / warp.density(); }  // finished pixels for one of the photo's
  mutable std::mutex mutex_;  // several renders may share what is prepared
  std::shared_ptr<const SceneGuide> guide_;
  std::vector<std::shared_ptr<const SceneGuide>> replaced_;  // a render under way may still read them; two at most
  Plane stops_, root_, base_, local_, haze_, texture_, edges_;
};

// `rect` is the wanted part of a finished picture of `whole` pixels.
std::shared_ptr<Prepared> prepare(Photo& photo, const RecipeDef& recipe, const std::string& spotsKey, const ViewMap& whole, const PixelRect& rect);

// A soft blur; `sigma` in pixels.
void gaussBlur(const Plane& in, Plane& out, double sigma);

}  // namespace flux
