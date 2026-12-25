// The picture every stage works on. Shared by all engine sources; keep it small.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <new>
#include <utility>
#include <vector>

namespace flux {

// Leaves new values unset where a vector would write zeros. For pictures about
// to be written whole: the threads that fill them then also claim the memory,
// where zeroing would first take one thread through all of it.
template <typename T>
struct Unset : std::allocator<T> {
  template <typename U>
  struct rebind {
    using other = Unset<U>;
  };
  Unset() = default;
  template <typename U>
  Unset(const Unset<U>&) noexcept {}
  template <typename U>
  void construct(U* at) noexcept {
    ::new (static_cast<void*>(at)) U;
  }
  template <typename U, typename... Args>
  void construct(U* at, Args&&... args) {
    ::new (static_cast<void*>(at)) U(std::forward<Args>(args)...);
  }
};
using Floats = std::vector<float, Unset<float>>;

// Interleaved RGB floats, scene-linear, Rec.2020 primaries, D65. 1.0 is the
// white of an ordinary file; highlights recovered from a RAW file go above it.
struct Image {
  int width = 0;
  int height = 0;
  Floats px;  // width * height * 3

  Image() = default;
  Image(int w, int h) : width(w), height(h), px(static_cast<std::size_t>(w) * h * 3, 0.0f) {}
  // With anything in it, for a caller that writes every pixel.
  static Image unset(int w, int h) {
    Image image;
    image.width = w, image.height = h;
    image.px.resize(static_cast<std::size_t>(w) * h * 3);
    return image;
  }
  float* row(int y) { return px.data() + static_cast<std::size_t>(y) * width * 3; }
  const float* row(int y) const { return px.data() + static_cast<std::size_t>(y) * width * 3; }
};

// One float a pixel, 0..1. Masks and other single-channel maps.
struct Plane {
  int width = 0;
  int height = 0;
  Floats px;

  Plane() = default;
  Plane(int w, int h, float value = 0) : width(w), height(h), px(static_cast<std::size_t>(w) * h, value) {}
  static Plane unset(int w, int h) {
    Plane plane;
    plane.width = w, plane.height = h;
    plane.px.resize(static_cast<std::size_t>(w) * h);
    return plane;
  }
  float* row(int y) { return px.data() + static_cast<std::size_t>(y) * width; }
  const float* row(int y) const { return px.data() + static_cast<std::size_t>(y) * width; }
};

// Rec.2020 luminance.
inline float luma(float r, float g, float b) { return 0.2627f * r + 0.6780f * g + 0.0593f * b; }

// From 0 to 1 with soft ends.
template <typename T>
inline T smooth(T t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}
template <typename T>
inline T ramp(T from, T to, T x) {
  return smooth((x - from) / (to - from));
}

// Runs fn(firstRow, lastRow) over [0, rows) on the engine's threads and waits.
// Implemented in parallel.cc. Safe to call from any thread; do not nest.
void parallelRows(int rows, const std::function<void(int, int)>& fn);

}  // namespace flux
