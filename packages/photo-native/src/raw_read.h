// RAW files, through LibRaw.
#pragma once
#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include "photo.h"

namespace flux {

struct RawInfo {
  int width = 0, height = 0;  // upright
  int turn = 0;               // clockwise quarter turns that make the sensor image upright
  std::string make, model, lens;
  double iso = 0, shutter = 0, aperture = 0, focal = 0;
  long long timestamp = 0;
  int bits = 0;
};
RawInfo readRawInfo(const std::string& path);

struct RawPreview {
  std::vector<std::uint8_t> data;  // a JPEG, or RGB when `width` is set
  int width = 0, height = 0;
  int turn = 0;
};
// The largest picture the camera put in the file; empty when there is none.
RawPreview readRawPreview(const std::string& path);

// Developed to scene-linear light. `quick` reads at a half or a third of the size.
PhotoPtr readRaw(const std::string& path, bool quick);

}  // namespace flux
