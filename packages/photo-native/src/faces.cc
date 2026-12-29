#include "faces.h"

#include <algorithm>
#include <cmath>
#include <mutex>

#include "../vendor/facedetection/facedetectcnn.h"
#include "image.h"

void init_parameters();
extern bool param_initialized;

namespace flux {
namespace {

// Most faces at an event are small, so one pass is large; faces that fill the
// frame are only recognised in a small picture.
constexpr int kLargeEdge = 1088;
constexpr int kSmallEdge = 320;
constexpr double kMinScore = 0.68;
constexpr double kMinShare = 0.008;  // of the longer edge; below this it is guesswork

struct Bgr {
  int w = 0, h = 0;
  std::vector<std::uint8_t> px;
};

// Area average, by whole-picture weights for each axis.
Bgr reduce(const std::uint8_t* src, int w, int h, int edge) {
  const double scale = std::min(1.0, static_cast<double>(edge) / std::max(w, h));
  Bgr out;
  out.w = std::max(1, static_cast<int>(std::lround(w * scale)));
  out.h = std::max(1, static_cast<int>(std::lround(h * scale)));
  out.px.resize(static_cast<std::size_t>(out.w) * out.h * 3);
  if (out.w == w && out.h == h) {
    std::copy(src, src + out.px.size(), out.px.begin());
    return out;
  }
  const double sx = static_cast<double>(w) / out.w, sy = static_cast<double>(h) / out.h;
  // Which pixels of a row make up each one of the small picture, and how much each counts.
  struct Part {
    int first, count;
    std::size_t weights;
  };
  std::vector<Part> parts(out.w);
  std::vector<float> weights;
  for (int x = 0; x < out.w; x++) {
    const double left = x * sx, right = std::min<double>(w, (x + 1) * sx);
    parts[x] = {static_cast<int>(left), 0, weights.size()};
    for (int u = parts[x].first; u < right; u++, parts[x].count++) weights.push_back(static_cast<float>(std::min<double>(right, u + 1) - std::max<double>(left, u)));
  }
  parallelRows(out.h, [&](int firstRow, int lastRow) {
    std::vector<float> sum(static_cast<std::size_t>(out.w) * 3);
    for (int y = firstRow; y < lastRow; y++) {
      const double top = y * sy, bottom = std::min<double>(h, (y + 1) * sy);
      std::fill(sum.begin(), sum.end(), 0.f);
      for (int v = static_cast<int>(top); v < bottom; v++) {
        const float wy = static_cast<float>(std::min<double>(bottom, v + 1) - std::max<double>(top, v));
        const std::uint8_t* row = src + static_cast<std::size_t>(v) * w * 3;
        for (int x = 0; x < out.w; x++) {
          const float* wx = weights.data() + parts[x].weights;
          const std::uint8_t* in = row + static_cast<std::size_t>(parts[x].first) * 3;
          float b = 0, g = 0, r = 0;
          for (int u = 0; u < parts[x].count; u++, in += 3) {
            b += wx[u] * in[0];
            g += wx[u] * in[1];
            r += wx[u] * in[2];
          }
          sum[x * 3] += wy * b;
          sum[x * 3 + 1] += wy * g;
          sum[x * 3 + 2] += wy * r;
        }
      }
      const float norm = static_cast<float>(1 / (sx * sy));
      std::uint8_t* to = out.px.data() + static_cast<std::size_t>(y) * out.w * 3;
      for (std::size_t i = 0; i < sum.size(); i++) to[i] = static_cast<std::uint8_t>(std::min(255.f, sum[i] * norm + 0.5f));
    }
  });
  return out;
}

std::vector<FaceBox> detect(const Bgr& picture) {
  std::vector<FaceBox> found;
  for (const FaceRect& r : objectdetect_cnn(picture.px.data(), picture.w, picture.h, picture.w * 3)) {
    if (r.score < kMinScore) continue;
    FaceBox f;
    const double x0 = std::clamp(static_cast<double>(r.x) / picture.w, 0.0, 1.0);
    const double y0 = std::clamp(static_cast<double>(r.y) / picture.h, 0.0, 1.0);
    f.x = x0;
    f.y = y0;
    f.width = std::clamp(static_cast<double>(r.x + r.w) / picture.w, 0.0, 1.0) - x0;
    f.height = std::clamp(static_cast<double>(r.y + r.h) / picture.h, 0.0, 1.0) - y0;
    f.confidence = r.score;
    const double edge = std::max(picture.w, picture.h);
    if (std::max(f.width * picture.w, f.height * picture.h) / edge >= kMinShare && f.width > 0 && f.height > 0) found.push_back(f);
  }
  return found;
}

double shared(const FaceBox& a, const FaceBox& b) {
  const double w = std::min(a.x + a.width, b.x + b.width) - std::max(a.x, b.x);
  const double h = std::min(a.y + a.height, b.y + b.height) - std::max(a.y, b.y);
  return w > 0 && h > 0 ? w * h / std::min(a.width * a.height, b.width * b.height) : 0;
}

}  // namespace

std::vector<FaceBox> findFaces(const std::uint8_t* bgr, int w, int h) {
  if (w < 16 || h < 16) return {};
  static std::once_flag once;
  std::call_once(once, [] {
    init_parameters();
    param_initialized = true;
  });
  const Bgr large = reduce(bgr, w, h, kLargeEdge);
  std::vector<FaceBox> all = detect(large);
  if (std::max(large.w, large.h) > kSmallEdge)
    for (const FaceBox& f : detect(reduce(large.px.data(), large.w, large.h, kSmallEdge))) all.push_back(f);
  std::sort(all.begin(), all.end(), [](const FaceBox& a, const FaceBox& b) { return a.confidence > b.confidence; });
  std::vector<FaceBox> kept;
  for (const FaceBox& f : all)
    if (std::none_of(kept.begin(), kept.end(), [&](const FaceBox& k) { return shared(f, k) > 0.5; })) kept.push_back(f);
  return kept;
}

}  // namespace flux
