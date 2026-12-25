#include "recipe_read.h"

namespace flux {
namespace {

double number(const Napi::Object& o, const char* key, double fallback = 0) {
  const Napi::Value v = o.Get(key);
  return v.IsNumber() ? v.As<Napi::Number>().DoubleValue() : fallback;
}
bool flag(const Napi::Object& o, const char* key) { return o.Get(key).ToBoolean(); }
std::string text(const Napi::Object& o, const char* key) {
  const Napi::Value v = o.Get(key);
  return v.IsString() ? v.As<Napi::String>().Utf8Value() : std::string();
}
std::optional<Napi::Object> object(const Napi::Object& o, const char* key) {
  const Napi::Value v = o.Get(key);
  if (!v.IsObject()) return std::nullopt;
  return v.As<Napi::Object>();
}
Point pair(const Napi::Value& v) {
  const auto a = v.As<Napi::Array>();
  return {a.Get(0u).ToNumber().DoubleValue(), a.Get(1u).ToNumber().DoubleValue()};
}
template <typename F>
void each(const Napi::Object& o, const char* key, F&& f) {
  const Napi::Value v = o.Get(key);
  if (!v.IsArray()) return;
  const auto list = v.As<Napi::Array>();
  for (std::uint32_t i = 0; i < list.Length(); i++) f(list.Get(i));
}
template <std::size_t N>
std::array<double, N> numbers(const Napi::Object& o, const char* key, std::array<double, N> values) {
  std::size_t i = 0;
  each(o, key, [&](const Napi::Value& v) {
    if (i < N) values[i++] = v.ToNumber().DoubleValue();
  });
  return values;
}

LocalAdjust readAdjust(const Napi::Object& o) {
  LocalAdjust a;
  a.exposure = number(o, "exposure");
  a.contrast = number(o, "contrast");
  a.highlights = number(o, "highlights");
  a.shadows = number(o, "shadows");
  a.whites = number(o, "whites");
  a.blacks = number(o, "blacks");
  a.temperature = number(o, "temperature");
  a.tint = number(o, "tint");
  a.saturation = number(o, "saturation");
  a.clarity = number(o, "clarity");
  a.dehaze = number(o, "dehaze");
  a.sharpening = number(o, "sharpening");
  return a;
}

std::optional<CurvePoints> readCurvePoints(const Napi::Object& o, const char* key) {
  CurvePoints points;
  each(o, key, [&](const Napi::Value& v) {
    const Point p = pair(v);
    points.push_back({p.x, p.y});
  });
  if (points.size() < 2) return std::nullopt;
  return points;
}

MaskShapeDef readShape(const Napi::Object& o) {
  MaskShapeDef s;
  const std::string type = text(o, "type");
  s.feather = number(o, "feather");
  if (type == "linear") {
    s.type = MaskShapeType::Linear;
    s.from = pair(o.Get("from"));
    s.to = pair(o.Get("to"));
  } else if (type == "radial") {
    s.type = MaskShapeType::Radial;
    s.center = pair(o.Get("center"));
    s.radiusX = number(o, "radiusX");
    s.radiusY = number(o, "radiusY");
    s.angle = number(o, "angle");
  } else if (type == "brush") {
    s.type = MaskShapeType::Brush;
    each(o, "strokes", [&](const Napi::Value& v) {
      const auto from = v.As<Napi::Object>();
      BrushStrokeDef stroke;
      each(from, "points", [&](const Napi::Value& p) { stroke.points.push_back(pair(p)); });
      stroke.radius = number(from, "radius");
      stroke.feather = number(from, "feather");
      stroke.flow = number(from, "flow", 100);
      stroke.erase = flag(from, "erase");
      s.strokes.push_back(std::move(stroke));
    });
  } else {
    s.type = MaskShapeType::Luminance;
    s.min = number(o, "min");
    s.max = number(o, "max", 1);
  }
  return s;
}

LensDef readLens(const Napi::Object& o) {
  LensDef lens;
  lens.cameraCrop = number(o, "cameraCrop", 1);
  lens.calibrationCrop = number(o, "calibrationCrop", 1);
  lens.aspect = number(o, "aspect", 1.5);
  lens.focal = number(o, "focal");
  if (const auto d = object(o, "distortion")) {
    const std::string model = text(*d, "model");
    lens.distortion = model == "poly3" ? DistortionModel::Poly3 : model == "poly5" ? DistortionModel::Poly5 : DistortionModel::PtLens;
    lens.distortionTerms = numbers<3>(*d, "terms", lens.distortionTerms);
  }
  if (const auto t = object(o, "tca")) {
    lens.hasTca = true;
    lens.tca = numbers<6>(*t, "terms", lens.tca);
  }
  if (o.Get("vignette").IsArray()) {
    lens.hasVignette = true;
    lens.vignette = numbers<3>(o, "vignette", lens.vignette);
  }
  return lens;
}

}  // namespace

SpotDef readSpot(const Napi::Object& o) {
  SpotDef s;
  s.clone = text(o, "mode") == "clone";
  each(o, "points", [&](const Napi::Value& v) { s.points.push_back(pair(v)); });
  s.radius = number(o, "radius");
  s.feather = number(o, "feather");
  s.opacity = number(o, "opacity", 100);
  if (o.Get("source").IsArray()) s.source = pair(o.Get("source"));
  return s;
}

RecipeDef readRecipe(const Napi::Object& o) {
  RecipeDef r;
  r.adjust = readAdjust(o);
  r.vibrance = number(o, "vibrance");
  r.monochrome = number(o, "monochrome");
  each(o, "curves", [&](const Napi::Value& v) {
    const auto set = v.As<Napi::Object>();
    r.curves.push_back({readCurvePoints(set, "rgb"), readCurvePoints(set, "red"), readCurvePoints(set, "green"), readCurvePoints(set, "blue")});
  });
  if (const auto mixer = object(o, "mixer")) {
    const char* names[8] = {"red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"};
    MixerDef bands;
    for (int i = 0; i < 8; i++)
      if (const auto band = object(*mixer, names[i])) bands[i] = {number(*band, "hue"), number(*band, "saturation"), number(*band, "luminance")};
    r.mixer = bands;
  }
  if (const auto grading = object(o, "grading")) {
    const auto wheel = [&](const char* key) {
      const auto w = object(*grading, key);
      return w ? GradeWheelDef{number(*w, "hue"), number(*w, "saturation"), number(*w, "luminance")} : GradeWheelDef{};
    };
    r.grading = GradingDef{wheel("shadows"), wheel("midtones"), wheel("highlights"), number(*grading, "balance")};
  }
  r.texture = number(o, "texture");
  r.vignette = number(o, "vignette");
  r.grain = number(o, "grain");
  r.noiseLuminance = number(o, "noiseLuminance");
  r.noiseColor = number(o, "noiseColor");
  if (flag(o, "lensProfileOn"))
    if (const auto lens = object(o, "lensProfile")) r.lens = readLens(*lens);
  r.lensDistortion = number(o, "lensDistortion");
  r.lensVignette = number(o, "lensVignette");
  r.defringe = number(o, "defringe");
  GeometryDef& g = r.geometry;
  g.rotation = static_cast<int>(number(o, "rotation")) & 3;
  g.flipX = flag(o, "flipX");
  g.flipY = flag(o, "flipY");
  g.straighten = number(o, "straighten");
  g.perspectiveX = number(o, "perspectiveX");
  g.perspectiveY = number(o, "perspectiveY");
  if (const auto crop = object(o, "crop")) g.crop = CropDef{number(*crop, "x"), number(*crop, "y"), number(*crop, "width", 1), number(*crop, "height", 1)};
  each(o, "spots", [&](const Napi::Value& v) { r.spots.push_back(readSpot(v.As<Napi::Object>())); });
  each(o, "masks", [&](const Napi::Value& v) {
    const auto from = v.As<Napi::Object>();
    MaskDef m;
    m.id = text(from, "id");
    m.enabled = flag(from, "enabled");
    m.invert = flag(from, "invert");
    each(from, "parts", [&](const Napi::Value& p) {
      const auto part = p.As<Napi::Object>();
      m.parts.push_back({text(part, "op") == "subtract", readShape(part.Get("shape").As<Napi::Object>())});
    });
    if (const auto adjust = object(from, "adjustments")) m.adjust = readAdjust(*adjust);
    r.masks.push_back(std::move(m));
  });
  return r;
}

}  // namespace flux
