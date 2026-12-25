// Finds faces with the vendored detector (vendor/facedetection).
#pragma once
#include <cstdint>
#include <vector>

namespace flux {

// 0..1 of the picture handed in.
struct FaceBox {
  double x = 0, y = 0, width = 0, height = 0;
  double confidence = 0;  // 0..1
  double sharpness = 0;   // 0..100, filled in by measurePhoto
};

// `bgr` is 8-bit, display-encoded, three bytes a pixel without row padding.
// About 1600 px on the longer edge is ideal; larger is reduced first.
// Runs on the calling thread and may be called from several at once.
std::vector<FaceBox> findFaces(const std::uint8_t* bgr, int w, int h);

}  // namespace flux
