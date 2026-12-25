// One-click light and colour balance.
#include <array>

#include "color_space.h"
#include "measure.h"
#include "white_balance.h"

namespace flux {
namespace {

double ramp(double from, double to, double x) { return std::clamp((x - from) / (to - from), 0.0, 1.0); }
double towards(double v, double low, double high) { return v < low ? low - v : v > high ? high - v : 0; }

// Brightness of a finished small picture, 0..1 as displayed.
struct Tones {
  std::array<double, 257> below{};  // share darker than n / 256
  double mean = 0;
  double middle = 0;  // mean without the ends
  double faces = 0;   // typical brightness of the faces
  double color = 0;   // mean strength of colour
  double burnt = 0;   // share with a channel at its end

  double at(double share) const {
    int i = 0;
    while (i < 256 && below[i + 1] < share) i++;
    const double here = below[i + 1] - below[i];
    return (i + (here > 0 ? std::clamp((share - below[i]) / here, 0.0, 1.0) : 0.5)) / 256;
  }
  double under(double level) const { return below[std::clamp(static_cast<int>(std::lround(level * 256)), 0, 256)]; }
};

inline double brightness(const std::uint8_t* p) { return (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255; }

struct FaceArea {
  int x0, y0, x1, y1;
  double weight;
};

Tones tonesOf(const std::vector<std::uint8_t>& rgba, int w, int h, const std::vector<FaceArea>& faces) {
  Tones t;
  std::array<double, 256> bins{};
  const std::size_t n = static_cast<std::size_t>(w) * h;
  for (std::size_t i = 0; i < n; i++) {
    const std::uint8_t* p = rgba.data() + i * 4;
    const double y = brightness(p);
    bins[std::min(255, static_cast<int>(y * 255 + 0.5))]++;
    t.mean += y / n;
    const int high = std::max({p[0], p[1], p[2]}), low = std::min({p[0], p[1], p[2]});
    t.color += (high - low) / 255.0 / n;
    t.burnt += high >= 254 ? 1.0 / n : 0;
  }
  for (int i = 0; i < 256; i++) t.below[i + 1] = t.below[i] + bins[i] / n;
  double sum = 0;
  for (int i = 5; i <= 95; i++) sum += t.at(i / 100.0);
  t.middle = sum / 91;
  double total = 0;
  for (const FaceArea& f : faces) {
    std::vector<double> v;
    for (int y = f.y0; y < f.y1; y++)
      for (int x = f.x0; x < f.x1; x++) v.push_back(brightness(rgba.data() + (static_cast<std::size_t>(y) * w + x) * 4));
    // The lit part of the face, not beard, hair or shadow.
    const std::size_t k = v.size() * 6 / 10;
    std::nth_element(v.begin(), v.begin() + k, v.end());
    t.faces += v[k] * f.weight;
    total += f.weight;
  }
  if (total > 0) t.faces /= total;
  return t;
}

}  // namespace

AutoLight autoLight(int w, int h, const LightPreview& render, const std::vector<FaceBox>& boxes) {
  AutoLight light;
  if (w < 2 || h < 2) return light;
  std::vector<FaceArea> faces;
  double faceShare = 0, largest = 0;
  for (const FaceBox& f : boxes)
    if (f.confidence > 0.75) largest = std::max(largest, f.width * f.height);
  for (const FaceBox& f : boxes) {
    // The people the picture is about, not the crowd behind them.
    const double area = f.width * f.height;
    if (f.confidence <= 0.75 || area < largest * 0.2) continue;
    FaceArea a;
    a.x0 = std::clamp(static_cast<int>((f.x + f.width * 0.18) * w), 0, w - 1);
    a.x1 = std::clamp(static_cast<int>((f.x + f.width * 0.82) * w + 0.5), a.x0 + 1, w);
    a.y0 = std::clamp(static_cast<int>((f.y + f.height * 0.15) * h), 0, h - 1);
    a.y1 = std::clamp(static_cast<int>((f.y + f.height * 0.8) * h + 0.5), a.y0 + 1, h);
    a.weight = area;
    faces.push_back(a);
    faceShare += area;
  }
  const auto look = [&] { return tonesOf(render(light), w, h, faces); };
  const Tones start = look();
  const double high = start.at(0.98), low = start.at(0.02);
  if (high - low < 0.03) return light;  // a blank frame

  // A stage or a night: mostly black around something bright. Meant to be dark.
  // Black is where this picture has it; haze and faded looks lift it.
  const double dark = start.under(low + 0.2 * (1 - low)), stage = ramp(0.35, 0.65, dark) * ramp(0.45, 0.75, start.at(0.99));

  // How far the middle should move, as displayed.
  double want = towards(start.middle, 0.42, 0.6);
  want *= want > 0 ? 0.75 * (1 - 0.8 * stage) : 0.45;
  if (!faces.empty()) {
    // Any skin is fine between these; only faces lost in shadow or glare count.
    const double byFace = towards(start.faces, 0.44, 0.74) * 0.75;
    const double weight = ramp(0.0008, 0.008, faceShare) * 0.9;
    want = want * (1 - weight) + byFace * weight;
  }
  const double goal = start.middle + want;
  if (std::abs(want) > 0.012) {
    // A dark hall is lifted less than a dark photo, least of all when someone
    // stands in the light already.
    const double lit = stage * (0.65 + 0.35 * ramp(0.75, 0.92, start.at(0.99)));
    double least = want > 0 ? 0 : -1.2, most = want > 0 ? 1.6 - 0.9 * lit : 0;
    for (int i = 0; i < 6; i++) {
      light.exposure = (least + most) / 2;
      const Tones t = look();
      // Bright areas may come close to white but not run into it.
      const bool burns = want > 0 && t.under(0.97) < start.under(0.97) - 0.012;
      (t.middle < goal && !burns ? least : most) = light.exposure;
    }
    light.exposure = std::round((least + most) / 2 * 20) / 20;
  }

  // Nothing in it near white: too dark whatever its middle says.
  const double top99 = std::max(0.05, start.at(0.99));
  const double room = std::log2(decodeGamma(0.9) / decodeGamma(top99)) * 0.75 * (1 - 0.8 * stage) * (faces.empty() ? 1 : 1 - ramp(0.62, 0.74, start.faces));
  if (room > 0.15 && room > light.exposure) light.exposure = std::round(std::min(2.0, room) * 20) / 20;

  Tones now = look();
  // Bring detail back into large bright areas.
  const double bright = 1 - now.under(0.88);
  light.highlights = -std::round(45 * ramp(0.015, 0.2, bright) + (light.exposure > 0 ? 18 * ramp(0.2, 1.0, light.exposure) : 0));
  // Open the shadows of an ordinary scene; a stage keeps its black.
  const double deep = now.under(0.16);
  light.shadows = std::round(34 * ramp(0.06, 0.4, deep) * (1 - 0.85 * stage));

  // Let the ends of the scale reach black and white.
  now = look();
  const double top = now.at(0.995), bottom = now.at(0.005);
  if (top < 0.95) light.whites = std::round(std::min(26.0, (0.95 - top) / 0.18 * 100 * 0.6) * (1 - 0.6 * stage) * (1 - ramp(8, 32, -light.highlights)));  // not against the highlights
  if (bottom > 0.03) light.blacks = -std::round(std::min(20.0, (bottom - 0.03) / 0.13 * 100 * 0.45));

  // A flat picture gets some depth, a harsh one none.
  now = look();
  const double range = now.at(0.9) - now.at(0.1);
  light.contrast = std::round(14 * (1 - ramp(0.3, 0.66, range)) * (1 - 0.7 * stage));
  light.vibrance = std::round(12 * (1 - ramp(0.1, 0.34, now.color)));

  // None of this may cost detail in the light parts: at most half a percent of
  // the photo more at its end. What burns them gives way, brightness last.
  double allowed = start.burnt + 0.0015;
  double burnt = look().burnt;
  const auto ease = [&](double& value, double end, double unit) {
    if (burnt <= allowed || value == end) return;
    const double full = value;
    value = end;
    const double least = look().burnt;
    if (burnt - least < 0.25 * (burnt - allowed)) {
      value = full;  // not the cause
      return;
    }
    burnt = least;
    if (least > allowed) return;
    double good = end, bad = full;
    for (int i = 0; i < 4; i++) {
      value = (good + bad) / 2;
      const double b = look().burnt;
      if (b <= allowed) good = value, burnt = b;
      else bad = value;
    }
    value = std::max(end, std::floor(good / unit) * unit);
  };
  ease(light.whites, 0, 1);
  if (burnt > allowed && light.whites != 0) light.whites = 0, burnt = look().burnt;  // no pushing against what follows
  ease(light.highlights, std::min(-45.0, light.highlights), 1);
  ease(light.vibrance, 0, 1);
  ease(light.contrast, 0, 1);
  // People in the dark are worse than a burnt poster: exposure has more room,
  // and loses half its lift at most. This small picture counts nearly white as
  // burnt, which can be more than the photo itself will show.
  allowed += 0.006;
  if (light.exposure > 0) ease(light.exposure, std::floor(light.exposure * 10) / 20, 0.05);
  light.exposure = std::round(light.exposure * 20) / 20;
  return light;
}

WhiteBalance judgeWhiteBalance(const Image& img, std::optional<Point> at) {
  WhiteBalance found;
  if (img.width < 1 || img.height < 1) return found;
  const auto usable = [](const float* p) { return std::max({p[0], p[1], p[2]}) < 0.97f && p[0] + p[1] + p[2] > 0.004f; };
  if (at) {
    // A small patch, so grain does not decide.
    const int r = std::max(1, std::max(img.width, img.height) / 250);
    const int cx = std::clamp(static_cast<int>(at->x * img.width), 0, img.width - 1), cy = std::clamp(static_cast<int>(at->y * img.height), 0, img.height - 1);
    double sum[3] = {0, 0, 0}, all[3] = {0, 0, 0};
    int n = 0;
    for (int y = std::max(0, cy - r); y <= std::min(img.height - 1, cy + r); y++)
      for (int x = std::max(0, cx - r); x <= std::min(img.width - 1, cx + r); x++) {
        const float* p = img.row(y) + x * 3;
        for (int i = 0; i < 3; i++) all[i] += p[i];
        if (!usable(p)) continue;
        for (int i = 0; i < 3; i++) sum[i] += p[i];
        n++;
      }
    const double* c = n > 0 ? sum : all;
    if (c[0] + c[1] + c[2] > 0) balanceFor(c[0], c[1], c[2], found.temperature, found.tint);
    found.temperature = std::round(found.temperature);
    found.tint = std::round(found.tint);
    return found;
  }

  // Every place votes for the sliders that would turn it grey. Under one light
  // the grey and white things of a scene agree; coloured things and stage
  // lights scatter, or fall outside what a room or the sky can look like.
  constexpr int kTemp = 60, kTint = 36, kCell = 3;
  constexpr int cols = 2 * kTemp / kCell + 1, rows = 2 * kTint / kCell + 1;
  std::vector<double> votes(cols * rows, 0);
  double total = 0;
  const int step = std::max(1, std::max(img.width, img.height) / 330);
  for (int y = step / 2; y < img.height; y += step)
    for (int x = step / 2; x < img.width; x += step) {
      const float* p = img.row(y) + x * 3;
      const double l = luma(p[0], p[1], p[2]);
      if (!usable(p) || l < 0.015) continue;
      double t, n;
      balanceFor(p[0], p[1], p[2], t, n);
      const double weight = std::sqrt(l);
      total += weight;
      if (std::abs(t) > kTemp || std::abs(n) > kTint) continue;
      votes[static_cast<std::size_t>(std::lround((n + kTint) / kCell)) * cols + std::lround((t + kTemp) / kCell)] += weight;
    }
  if (total <= 0) return found;
  const auto around = [&](double t, double n, double* mt, double* mn) {
    double sum = 0, st = 0, sn = 0;
    for (int r = 0; r < rows; r++)
      for (int c = 0; c < cols; c++) {
        const double vt = c * kCell - kTemp, vn = r * kCell - kTint, d = (vt - t) * (vt - t) / 100 + (vn - n) * (vn - n) / 50;
        if (d >= 1) continue;
        const double k = votes[r * cols + c] * (1 - d);
        sum += k;
        st += k * vt;
        sn += k * vn;
      }
    if (mt && sum > 0) *mt = st / sum, *mn = sn / sum;
    return sum / total;
  };
  double best = 0, bt = 0, bn = 0;
  for (int n = -kTint; n <= kTint; n += kCell)
    for (int t = -kTemp; t <= kTemp; t += kCell) {
      // A camera is rarely far off, least of all towards green or magenta.
      const double score = around(t, n, nullptr, nullptr) * std::exp(-(t * t / 2048.0 + n * n / 512.0));
      if (score > best) best = score, bt = t, bn = n;
    }
  for (int i = 0; i < 4; i++) around(bt, bn, &bt, &bn);
  // Few agree: coloured light, or a colourful scene. Better left alone.
  const double trust = ramp(0.02, 0.045, best);
  found.temperature = std::round(bt * 0.85 * trust);
  found.tint = std::round(bn * 0.85 * trust);
  if (std::abs(found.temperature) < 3 && std::abs(found.tint) < 3) return {};
  return found;
}

}  // namespace flux
