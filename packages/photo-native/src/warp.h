// Lens correction and the one resampling every picture goes through.
#pragma once
#include "geometry.h"
#include "image.h"
#include "photo.h"
#include "recipe_defs.h"

namespace flux {

// From the corrected photo to the place on the sensor image where it was recorded.
class LensMap {
 public:
  LensMap(const SizeD& image, const RecipeDef& recipe);
  bool bends() const { return distorts_ || tca_; }
  bool splitsColors() const { return tca_; }
  bool shades() const { return shades_; }
  // `x`, `y` are pixels from the middle of the full-size photo; `channel` 0..2.
  void apply(double& x, double& y, int channel) const;
  // The same for places given as 0..1 of the photo, in green, and the way back.
  Point toSensor(const Point& p) const;
  Point fromSensor(const Point& p) const;
  // How much light to give back at this distance from the middle, squared.
  float gain(double r2) const;

 private:
  double distortion(double r) const;
  bool fits(double scale) const;
  double halfW_, halfH_, hugin_ = 0, pa_ = 0, corner2_ = 1, scale_ = 1;
  LensDef lens_;
  double manual_ = 0, manualShade_ = 0;
  bool distorts_ = false, tca_ = false, shades_ = false;
};

struct Warp {
  ViewMap view;
  LensMap lens;
  // Pixels of the full-size photo under each pixel of the finished picture.
  double density() const { return std::max(view.image.width, view.image.height) / view.pixelsPerImageUnit; }
};

// The smallest level that still has a pixel for every finished one.
int levelFor(const Photo& photo, const Warp& warp);

// Fills a buffer of the size of `out` at the view's origin. Places outside the
// photo stay black.
void resample(const Level& level, const Warp& warp, Image& out);

// Reads scene maps (made on a small copy of the sensor image) at every pixel of
// a buffer: slope * guide + offset, for each map in turn.
struct MapRead {
  const Plane* slope;
  const Plane* offset;
  const Plane* guide;  // same size as `out`
  Plane* out;
};
void readMaps(const Warp& warp, const std::vector<MapRead>& maps);

}  // namespace flux
