#include "detail.h"

#include "prepare.h"

namespace flux {
namespace {

// Brightness and two colour differences of the square root of light, in which
// noise is about as strong in shadows as in highlights.
struct Split {
  Plane y, u, v;
};
constexpr float kR = 0.2627f, kG = 0.6780f, kB = 0.0593f;

inline float root(float x) { return std::sqrt(x < 0 ? 0 : x); }

Split split(const Image& light) {
  const auto plane = [&] { return Plane::unset(light.width, light.height); };
  Split s{plane(), plane(), plane()};
  parallelRows(light.height, [&](int first, int last) {
    for (int row = first; row < last; row++) {
      const float* p = light.row(row);
      float *y = s.y.row(row), *u = s.u.row(row), *v = s.v.row(row);
      for (int x = 0; x < light.width; x++) {
        const float r = root(p[x * 3]), g = root(p[x * 3 + 1]), b = root(p[x * 3 + 2]);
        y[x] = kR * r + kG * g + kB * b;
        u[x] = b - y[x];
        v[x] = r - y[x];
      }
    }
  });
  return s;
}

void join(const Split& s, Image& light) {
  parallelRows(light.height, [&](int first, int last) {
    for (int row = first; row < last; row++) {
      float* p = light.row(row);
      const float *y = s.y.row(row), *u = s.u.row(row), *v = s.v.row(row);
      for (int x = 0; x < light.width; x++) {
        const float b = y[x] + u[x], r = y[x] + v[x], g = (y[x] - kR * r - kB * b) / kG;
        p[x * 3] = r > 0 ? r * r : 0;
        p[x * 3 + 1] = g > 0 ? g * g : 0;
        p[x * 3 + 2] = b > 0 ? b * b : 0;
      }
    }
  });
}

// One row of a five-point blur whose points lie `step` apart. `line` has room for the row and `step` * 4 more.
void spreadRow(const Plane& in, int row, int step, std::vector<float>& line, float* to) {
  const int w = in.width;
  float* mid = line.data() + 2 * step;
  const auto at = [&](int d) { return in.row(std::clamp(row + d * step, 0, in.height - 1)); };
  const float *a = at(-2), *b = at(-1), *c = at(0), *d = at(1), *e = at(2);
  for (int x = 0; x < w; x++) mid[x] = (a[x] + e[x]) * 0.0625f + (b[x] + d[x]) * 0.25f + c[x] * 0.375f;
  for (int i = 1; i <= 2 * step; i++) mid[-i] = mid[0], mid[w - 1 + i] = mid[w - 1];
  for (int x = 0; x < w; x++) to[x] = (mid[x - 2 * step] + mid[x + 2 * step]) * 0.0625f + (mid[x - step] + mid[x + step]) * 0.25f + mid[x] * 0.375f;
}

// How much of the noise of single pixels is left in each octave of detail of
// the full-size photo, finest first. More than for pure noise in the coarse
// ones: filling in the sensor's colours smears it.
constexpr float kLeft[6] = {0.80f, 0.34f, 0.18f, 0.10f, 0.055f, 0.03f};

// Takes the picture apart into octaves and removes what is no larger than noise.
// The octaves are the photo's own, so a small render loses the same as a large one.
void quieten(Plane& p, float noise, int octaves, double scale) {
  const double skipped = std::log2(1 / std::min(1.0, scale));
  // `p` holds the first smooth picture and `kept` collects the detail worth keeping.
  Plane rest = Plane::unset(p.width, p.height), kept = Plane::unset(p.width, p.height), smooth = std::move(p);
  bool first = true;
  int step = 1;
  for (double octave = skipped; octave < octaves; octave += 1, step *= 2, first = false) {
    const int k = std::min(4, static_cast<int>(octave));
    const float f = static_cast<float>(octave - k), share = octave + 1 > octaves ? static_cast<float>(octaves - octave) : 1.0f;
    const float limit = noise * (kLeft[k] + (kLeft[k + 1] - kLeft[k]) * f) * share, limit2 = limit * limit;
    parallelRows(smooth.height, [&](int from, int to) {
      std::vector<float> line(static_cast<std::size_t>(smooth.width) + 4 * step);
      for (int row = from; row < to; row++) {
        const float* a = smooth.row(row);
        float *b = rest.row(row), *sum = kept.row(row);
        spreadRow(smooth, row, step, line, b);
        if (first) std::fill(sum, sum + smooth.width, 0.0f);
        for (int x = 0; x < smooth.width; x++) {
          const float d = a[x] - b[x], d2 = d * d;
          sum[x] += d2 > limit2 ? d - limit2 * d / d2 : 0.0f;
        }
      }
    });
    std::swap(smooth, rest);
  }
  p = std::move(smooth);
  if (first) return;
  parallelRows(p.height, [&](int from, int to) {
    for (int row = from; row < to; row++) {
      const float* sum = kept.row(row);
      float* out = p.row(row);
      for (int x = 0; x < p.width; x++) out[x] += sum[x];
    }
  });
}

inline float ramp(float from, float to, float x) {
  const float t = std::clamp((x - from) / (to - from), 0.0f, 1.0f);
  return t * t * (3 - 2 * t);
}

// Purple and green rims beside strong edges take on the colour around them.
void defringe(Split& s, float strength, double scale) {
  Plane broad, edge = Plane::unset(s.y.width, s.y.height), near, u, v;
  gaussBlur(s.y, broad, std::max(0.4, 3 * scale));
  for (std::size_t i = 0; i < edge.px.size(); i++) edge.px[i] = std::fabs(s.y.px[i] - broad.px[i]);
  gaussBlur(edge, near, std::max(0.4, 2.5 * scale));
  gaussBlur(s.u, u, std::max(0.4, 7 * scale));
  gaussBlur(s.v, v, std::max(0.4, 7 * scale));
  parallelRows(s.y.height, [&](int first, int last) {
    for (int row = first; row < last; row++) {
      const float *e = near.row(row), *bu = u.row(row), *bv = v.row(row);
      float *pu = s.u.row(row), *pv = s.v.row(row);
      for (int x = 0; x < s.y.width; x++) {
        // Against the surroundings: a purple dress has no rim.
        const float du = pu[x] - 0.6f * bu[x], dv = pv[x] - 0.6f * bv[x];
        const float purple = std::min(du, dv + 0.4f * std::max(0.0f, du)), green = std::min(-du, -dv);
        const float w = strength * ramp(0.012f, 0.05f, e[x]) * ramp(0.008f, 0.04f, std::max(purple, green));
        pu[x] += (bu[x] * 0.6f - pu[x]) * w;
        pv[x] += (bv[x] * 0.6f - pv[x]) * w;
      }
    }
  });
}

}  // namespace

double detailReach(const RecipeDef& r) { return r.noiseLuminance > 0 || r.noiseColor > 0 || r.defringe > 0 ? 72 : 20; }

void cleanUp(Image& light, const Photo& photo, const RecipeDef& r, double scale) {
  const bool luminance = r.noiseLuminance > 0 && scale > 1.0 / 16, color = r.noiseColor > 0 && scale > 1.0 / 32;
  if (!luminance && !color && r.defringe <= 0) return;
  Split s = split(light);
  if (r.defringe > 0) defringe(s, static_cast<float>(std::min(1.0, r.defringe / 60)), scale);
  if (luminance) quieten(s.y, photo.noiseLuma * static_cast<float>(r.noiseLuminance / 100) * 4.5f, 4, scale);
  if (color) {
    const float noise = photo.noiseChroma * static_cast<float>(std::sqrt(r.noiseColor / 100)) * 5.0f;
    quieten(s.u, noise, 5, scale);
    quieten(s.v, noise, 5, scale);
  }
  join(s, light);
}

void measureNoise(Photo& photo) {
  const Level& level = *photo.levels[0];
  constexpr int size = 16;
  const int across = std::min(64, level.width / size), down = std::min(48, level.height / size);
  if (across < 2 || down < 2) return;
  std::vector<float> luma, chroma;
  for (int by = 0; by < down; by++)
    for (int bx = 0; bx < across; bx++) {
      const int x0 = static_cast<int>(static_cast<long long>(level.width - size) * bx / (across - 1)), y0 = static_cast<int>(static_cast<long long>(level.height - size) * by / (down - 1));
      float sum = 0, y2 = 0, c2 = 0;
      for (int y = 0; y < size; y++) {
        const std::uint16_t* p = level.row(y0 + y) + static_cast<std::size_t>(x0) * 3;
        float before[3] = {}, here[3] = {};
        for (int x = 0; x < size; x++, p += 3) {
          const float scale = std::sqrt(kDecodeStored), r = p[0] * scale, g = p[1] * scale, b = p[2] * scale;
          const float now[3] = {kR * r + kG * g + kB * b, b - (kR * r + kG * g + kB * b), r - (kR * r + kG * g + kB * b)};
          sum += now[0];
          if (x >= 2) {  // the middle one against its neighbours
            const float dy = here[0] - (before[0] + now[0]) / 2, du = here[1] - (before[1] + now[1]) / 2, dv = here[2] - (before[2] + now[2]) / 2;
            y2 += dy * dy;
            c2 += (du * du + dv * dv) / 2;
          }
          for (int c = 0; c < 3; c++) before[c] = here[c], here[c] = now[c];
        }
      }
      const float mean = sum / (size * size);
      if (mean < 0.06f || mean > 0.93f) continue;  // cut off at black or white
      const float count = size * (size - 2) * 1.5f;
      luma.push_back(std::sqrt(y2 / count));
      chroma.push_back(std::sqrt(c2 / count));
    }
  if (luma.size() < 8) return;
  const auto low = [](std::vector<float>& v) {
    const auto at = v.begin() + static_cast<std::ptrdiff_t>(v.size() / 5);
    std::nth_element(v.begin(), at, v.end());
    return *at;
  };
  // A smaller reading of the file has averaged some of it away.
  const float back = static_cast<float>(1 / photo.scaleOf(0));
  photo.noiseLuma = low(luma) * back;
  photo.noiseChroma = low(chroma) * back;
}

}  // namespace flux
