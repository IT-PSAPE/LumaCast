// Fills in the two missing colours of each pixel of a Fujifilm X-Trans sensor.
// Frank Markesteijn's method in one pass, after the implementation in LibRaw
// (LGPL 2.1 / CDDL 1.0, like that one), reworked for small tiles that stay in
// the cache and for the vector units.
#pragma once
#include <functional>

namespace flux {

struct Xtrans {
  int color[6][6];  // 0 red, 1 green, 2 blue
  // Offsets (down, right) to the greens around each kind of pixel, and the
  // place of the lone green in every 3x3 block.
  int hexDown[3][3][8], hexRight[3][3][8];
  int loneRow = 0, loneColumn = 0;
  explicit Xtrans(const std::function<int(int, int)>& colorAt);  // throws for any other pattern

  // `read(row, first, count, out)` gives sensor values, `write(row, first,
  // count, rgb)` takes finished pixels. Both are called from several threads.
  void demosaic(int width, int height, const std::function<void(int, int, int, float*)>& read, const std::function<void(int, int, int, const float*)>& write) const;
};

}  // namespace flux
