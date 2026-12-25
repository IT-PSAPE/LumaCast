// Where a place on the photo ends up after turning, mirroring, perspective,
// straightening and cropping. The same formulas as packages/photo-model/src/geometry.ts;
// tests/packages/photo-native/geometry.test.ts compares the two.
#pragma once
#include <algorithm>
#include <cmath>

#include "recipe_defs.h"

namespace flux {

struct SizeD {
  double width = 1;
  double height = 1;
};

constexpr double kPerspectiveStrength = 0.35;
constexpr double kPi = 3.14159265358979323846;

inline SizeD frameSize(const SizeD& image, const GeometryDef& g) {
  return g.rotation % 2 ? SizeD{image.height, image.width} : image;
}

inline Point imageToFrame(const Point& p, const SizeD& image, const GeometryDef& g) {
  double x = (p.x - 0.5) * image.width, y = (p.y - 0.5) * image.height;
  for (int turn = 0; turn < g.rotation; turn++) {
    const double t = x;
    x = -y;
    y = t;
  }
  if (g.flipX) x = -x;
  if (g.flipY) y = -y;
  const SizeD f = frameSize(image, g);
  const double w = 1 + g.perspectiveX / 100 * kPerspectiveStrength * (x / (f.width / 2)) +
                   g.perspectiveY / 100 * kPerspectiveStrength * (y / (f.height / 2));
  x /= w;
  y /= w;
  const double a = g.straighten * kPi / 180, c = std::cos(a), s = std::sin(a);
  return {(x * c - y * s) / f.width + 0.5, (x * s + y * c) / f.height + 0.5};
}

inline Point frameToImage(const Point& p, const SizeD& image, const GeometryDef& g) {
  const SizeD f = frameSize(image, g);
  const double fx = (p.x - 0.5) * f.width, fy = (p.y - 0.5) * f.height;
  const double a = g.straighten * kPi / 180, c = std::cos(a), s = std::sin(a);
  double x = fx * c + fy * s, y = -fx * s + fy * c;
  const double kx = g.perspectiveX / 100 * kPerspectiveStrength / (f.width / 2);
  const double ky = g.perspectiveY / 100 * kPerspectiveStrength / (f.height / 2);
  const double w = 1 - kx * x - ky * y;
  x /= w;
  y /= w;
  if (g.flipX) x = -x;
  if (g.flipY) y = -y;
  for (int turn = 0; turn < g.rotation; turn++) {
    const double t = x;
    x = y;
    y = -t;
  }
  return {x / image.width + 0.5, y / image.height + 0.5};
}

inline bool pointIsFilled(double fx, double fy, const SizeD& image, const GeometryDef& g) {
  constexpr double edge = 1e-6;
  const Point p = frameToImage({fx, fy}, image, g);
  return p.x >= -edge && p.x <= 1 + edge && p.y >= -edge && p.y <= 1 + edge;
}
inline bool cropIsFilled(const CropDef& c, const SizeD& image, const GeometryDef& g) {
  return pointIsFilled(c.x, c.y, image, g) && pointIsFilled(c.x + c.width, c.y, image, g) &&
         pointIsFilled(c.x, c.y + c.height, image, g) && pointIsFilled(c.x + c.width, c.y + c.height, image, g);
}

inline CropDef largestCrop(const SizeD& image, const GeometryDef& g) {
  const CropDef whole;
  if (cropIsFilled(whole, image, g)) return whole;
  const auto at = [](double s) { return CropDef{0.5 - s / 2, 0.5 - s / 2, s, s}; };
  double low = 0, high = 1;
  for (int i = 0; i < 40; i++) {
    const double mid = (low + high) / 2;
    (cropIsFilled(at(mid), image, g) ? low : high) = mid;
  }
  return at(std::max(low, 0.01));
}
inline CropDef shownCrop(const SizeD& image, const GeometryDef& g) { return g.crop ? *g.crop : largestCrop(image, g); }

// Between pixels of the picture being made and places (0..1) on the photo.
// Coordinates are continuous: the middle of the first pixel is 0.5, 0.5.
struct ViewMap {
  SizeD image;  // full-resolution size of the photo
  GeometryDef geometry;
  CropDef crop;                      // the shown part of the frame
  double outWidth = 1, outHeight = 1;  // pixels of the whole finished picture
  double originX = 0, originY = 0;     // where this buffer starts inside it
  double pixelsPerImageUnit = 1;       // output pixels for the photo's longer edge (reaches * this = pixels)

  bool toImage(double ox, double oy, double& ix, double& iy) const {
    const Point p = frameToImage({crop.x + (ox + originX) / outWidth * crop.width, crop.y + (oy + originY) / outHeight * crop.height}, image, geometry);
    ix = p.x;
    iy = p.y;
    return ix >= 0 && ix <= 1 && iy >= 0 && iy <= 1;
  }
  void toOutput(double ix, double iy, double& ox, double& oy) const {
    const Point p = imageToFrame({ix, iy}, image, geometry);
    ox = (p.x - crop.x) / crop.width * outWidth - originX;
    oy = (p.y - crop.y) / crop.height * outHeight - originY;
  }
};

// `toImage` as one projective step, for loops over many pixels.
struct Homography {
  double x[3], y[3], w[3];  // each: per pixel across, per pixel down, at 0,0

  explicit Homography(const ViewMap& v) {
    const SizeD f = frameSize(v.image, v.geometry);
    const double ax = v.crop.width / v.outWidth * f.width, bx = (v.crop.x - 0.5) * f.width + v.originX * ax;
    const double ay = v.crop.height / v.outHeight * f.height, by = (v.crop.y - 0.5) * f.height + v.originY * ay;
    const double a = v.geometry.straighten * kPi / 180, c = std::cos(a), s = std::sin(a);
    const double kx = v.geometry.perspectiveX / 100 * kPerspectiveStrength / (f.width / 2);
    const double ky = v.geometry.perspectiveY / 100 * kPerspectiveStrength / (f.height / 2);
    const double fx[3] = {ax, 0, bx}, fy[3] = {0, ay, by};
    for (int i = 0; i < 3; i++) {
      double px = fx[i] * c + fy[i] * s, py = -fx[i] * s + fy[i] * c;
      w[i] = (i == 2 ? 1 : 0) - kx * px - ky * py;
      if (v.geometry.flipX) px = -px;
      if (v.geometry.flipY) py = -py;
      for (int turn = 0; turn < v.geometry.rotation; turn++) {
        const double t = px;
        px = py;
        py = -t;
      }
      x[i] = px;
      y[i] = py;
    }
  }
  // Pixels from the middle of the full-size photo.
  void apply(double ox, double oy, double& px, double& py) const {
    const double d = 1 / (w[0] * ox + w[1] * oy + w[2]);
    px = (x[0] * ox + x[1] * oy + x[2]) * d;
    py = (y[0] * ox + y[1] * oy + y[2]) * d;
  }
};

inline ViewMap makeView(const SizeD& image, const GeometryDef& g, const CropDef& crop, double outWidth, double outHeight) {
  ViewMap v;
  v.image = image;
  v.geometry = g;
  v.crop = crop;
  v.outWidth = outWidth;
  v.outHeight = outHeight;
  v.pixelsPerImageUnit = std::max(image.width, image.height) * outWidth / (crop.width * frameSize(image, g).width);
  return v;
}

}  // namespace flux
