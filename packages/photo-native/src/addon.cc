// What JavaScript sees. Every call that reads a file or touches pixels runs on
// the scheduler's threads and answers with a promise.
#include <napi.h>

#include <atomic>
#include <condition_variable>
#include <memory>
#ifdef __GLIBC__
#include <malloc.h>
#endif

#include "faces.h"
#include "heal.h"
#include "measure.h"
#include "raw_read.h"
#include "recipe_read.h"
#include "render.h"
#include "scheduler.h"
#include "start_look.h"
#include "white_balance.h"

namespace flux {
namespace {

// The way back to the JavaScript thread. Closed when its environment ends, after
// which finished work is simply dropped.
struct Bridge {
  std::mutex mutex;
  Napi::ThreadSafeFunction call;
  std::atomic<bool> open{true};
  int pending = 0;
  int borrowing = 0;  // calls at work in memory that goes when the environment does
  std::condition_variable returned;
};
Bridge& bridgeOf(Napi::Env env) { return **env.GetInstanceData<std::shared_ptr<Bridge>>(); }

using Answer = std::function<Napi::Value(Napi::Env)>;

// One call on its way. `work` and `answer` may hold references into JavaScript's
// heap, which only its own thread may drop. So that thread makes and deletes the
// job, and a worker does no more than borrow it.
struct Job {
  std::shared_ptr<Bridge> bridge;
  Napi::Promise::Deferred deferred;
  std::function<Answer()> work;
  bool borrows;
  Answer answer;
  std::string error;
};

void settle(Napi::Env env, Napi::Function, Job* finished) {
  const std::unique_ptr<Job> job(finished);
  if (--job->bridge->pending == 0) job->bridge->call.Unref(env);
  if (!job->answer) return job->deferred.Reject(Napi::Error::New(env, job->error).Value());
  try {
    job->deferred.Resolve(job->answer(env));
  } catch (const Napi::Error& e) {
    job->deferred.Reject(e.Value());
  }
}

// Runs `work` elsewhere; what it returns makes the answer, on the JavaScript thread.
// `borrows`: it reads or writes the memory of a JavaScript array.
Napi::Promise promise(Napi::Env env, Priority priority, std::function<Answer()> work, bool borrows = false) {
  auto bridge = *env.GetInstanceData<std::shared_ptr<Bridge>>();
  if (bridge->pending++ == 0) bridge->call.Ref(env);  // keep the process alive only while there is work
  auto* job = new Job{bridge, Napi::Promise::Deferred(env), std::move(work), borrows, {}, {}};
  const Napi::Promise promised = job->deferred.Promise();
  schedule(priority, [job] {
    const auto bridge = job->bridge;  // needed after the job is gone
    {
      // A job whose environment has ended is left behind on purpose, here and
      // below: nobody is left who may delete it.
      std::lock_guard<std::mutex> lock(bridge->mutex);
      if (!bridge->open) return;
      bridge->borrowing += job->borrows;
    }
    try {
      job->answer = job->work();
    } catch (const std::bad_alloc&) {
      job->error = "There is not enough memory for this photo.";
    } catch (const std::exception& e) {
      job->error = e.what();
    } catch (...) {
      job->error = "The photo could not be read.";
    }
    std::lock_guard<std::mutex> lock(bridge->mutex);
    bridge->borrowing -= job->borrows;
    if (bridge->open) bridge->call.NonBlockingCall(job, settle);  // fails only when that has ended too
    else bridge->returned.notify_all();
  });
  return promised;
}

Priority priorityOf(const Napi::Value& v) {
  const std::string name = v.IsString() ? v.As<Napi::String>().Utf8Value() : "";
  return name == "interactive" ? Priority::Interactive : name == "background" ? Priority::Background : Priority::Visible;
}

template <typename T>
std::shared_ptr<Napi::Reference<T>> hold(const T& value) {
  return std::make_shared<Napi::Reference<T>>(Napi::Persistent(value));
}

Napi::Value wrapPhoto(Napi::Env env, const PhotoPtr& photo) {
  auto handle = Napi::External<PhotoPtr>::New(env, new PhotoPtr(photo), [](Napi::Env, PhotoPtr* p) { delete p; });
  Napi::Object out = Napi::Object::New(env);
  out.Set("handle", handle);
  out.Set("width", photo->width);
  out.Set("height", photo->height);
  out.Set("bytes", static_cast<double>(photo->bytes()));
  return out;
}
PhotoPtr photoOf(const Napi::Value& v) {
  const PhotoPtr photo = *v.As<Napi::External<PhotoPtr>>().Data();
  if (!photo) throw Napi::Error::New(v.Env(), "The photo has been closed.");
  return photo;
}

Napi::Value RawInfoOf(const Napi::CallbackInfo& info) {
  const std::string path = info[0].As<Napi::String>();
  return promise(info.Env(), priorityOf(info[1]), [path]() -> Answer {
    const RawInfo raw = readRawInfo(path);
    return [raw](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("width", raw.width);
      o.Set("height", raw.height);
      o.Set("make", raw.make);
      o.Set("model", raw.model);
      o.Set("lens", raw.lens);
      o.Set("iso", raw.iso);
      o.Set("shutter", raw.shutter);
      o.Set("aperture", raw.aperture);
      o.Set("focal", raw.focal);
      o.Set("timestamp", static_cast<double>(raw.timestamp));
      o.Set("bits", raw.bits);
      return o;
    };
  });
}

Napi::Value RawPreviewOf(const Napi::CallbackInfo& info) {
  const std::string path = info[0].As<Napi::String>();
  return promise(info.Env(), priorityOf(info[1]), [path]() -> Answer {
    auto preview = std::make_shared<RawPreview>(readRawPreview(path));
    return [preview](Napi::Env env) -> Napi::Value {
      if (preview->data.empty()) return env.Null();
      Napi::Object o = Napi::Object::New(env);
      o.Set("data", Napi::Buffer<std::uint8_t>::Copy(env, preview->data.data(), preview->data.size()));
      o.Set("width", preview->width);
      o.Set("height", preview->height);
      o.Set("turn", preview->turn);
      return o;
    };
  });
}

// openRaw(path, quick, reference | null, priority); `reference` is the camera's own picture, small, upright sRGB.
Napi::Value OpenRaw(const Napi::CallbackInfo& info) {
  const std::string path = info[0].As<Napi::String>();
  const bool quick = info[1].ToBoolean();
  std::vector<std::uint8_t> shown;
  int width = 0, height = 0;
  if (info[2].IsObject()) {
    const auto o = info[2].As<Napi::Object>();
    const auto data = o.Get("data").As<Napi::Uint8Array>();
    width = o.Get("width").ToNumber();
    height = o.Get("height").ToNumber();
    if (data.ByteLength() == static_cast<std::size_t>(width) * height * 3) shown.assign(data.Data(), data.Data() + data.ByteLength());
  }
  return promise(info.Env(), priorityOf(info[3]), [path, quick, shown = std::move(shown), width, height]() -> Answer {
    PhotoPtr photo = readRaw(path, quick);
    photo->look = startLook(*photo, shown.empty() ? nullptr : shown.data(), width, height);
    return [photo](Napi::Env env) { return wrapPhoto(env, photo); };
  });
}

// openPixels({ data, width, height, channels, sixteenBit, curves, matrix, fullWidth, fullHeight }, priority).
// `curves` turn stored values into light, `matrix` takes that to XYZ (D65).
Napi::Value OpenPixels(const Napi::CallbackInfo& info) {
  const auto o = info[0].As<Napi::Object>();
  auto source = std::make_shared<PixelSource>();
  const auto data = o.Get("data").As<Napi::Uint8Array>();
  source->data = data.Data();
  source->width = o.Get("width").ToNumber();
  source->height = o.Get("height").ToNumber();
  source->channels = o.Get("channels").ToNumber();
  source->sixteenBit = o.Get("sixteenBit").ToBoolean();
  const auto curves = o.Get("curves").As<Napi::Array>();
  const std::size_t entries = source->sixteenBit ? 65536 : 256;
  const std::size_t needed = static_cast<std::size_t>(source->width) * source->height * source->channels * (source->sixteenBit ? 2 : 1);
  if (data.ByteLength() < needed) throw Napi::RangeError::New(info.Env(), "The picture is smaller than its size says.");
  for (std::uint32_t c = 0; c < 3; c++) {
    const auto curve = curves.Get(c).As<Napi::Float32Array>();
    if (curve.ElementLength() != entries) throw Napi::RangeError::New(info.Env(), "A curve needs one entry for each value.");
    source->curve[c].assign(curve.Data(), curve.Data() + entries);
  }
  Mat3 toXyz;
  const auto matrix = o.Get("matrix").As<Napi::Array>();
  for (std::uint32_t i = 0; i < 9; i++) toXyz.m[i] = matrix.Get(i).ToNumber().DoubleValue();
  source->toRec2020 = inverse(rec2020ToXyz()) * toXyz;
  const int fullWidth = o.Get("fullWidth").ToNumber(), fullHeight = o.Get("fullHeight").ToNumber();
  auto held = hold<Napi::Object>(data);
  return promise(info.Env(), priorityOf(info[1]), [source, held, fullWidth, fullHeight]() -> Answer {
    PhotoPtr photo = photoFromPixels(*source, fullWidth, fullHeight);
    return [photo](Napi::Env env) { return wrapPhoto(env, photo); };
  }, true);
}

Napi::Value Release(const Napi::CallbackInfo& info) {
  info[0].As<Napi::External<PhotoPtr>>().Data()->reset();
  return info.Env().Undefined();
}

Napi::Value Forget(const Napi::CallbackInfo& info) {
  forgetPrepared();
  return info.Env().Undefined();
}

RenderJob readJob(const Napi::Object& recipe, const Napi::Object& o) {
  RenderJob job;
  job.recipe = readRecipe(recipe);
  if (o.Get("maxEdge").IsNumber()) job.maxEdge = o.Get("maxEdge").ToNumber();
  if (o.Get("region").IsObject()) {
    const auto r = o.Get("region").As<Napi::Object>();
    job.region = CropDef{r.Get("x").ToNumber(), r.Get("y").ToNumber(), r.Get("width").ToNumber(), r.Get("height").ToNumber()};
  }
  job.uncropped = o.Get("uncropped").ToBoolean();
  if (o.Get("channels").IsNumber()) job.channels = o.Get("channels").ToNumber().Int32Value() == 3 ? 3 : 4;
  if (o.Get("maskId").IsString()) job.maskId = o.Get("maskId").As<Napi::String>();
  job.keep = o.Get("keep").ToBoolean();
  return job;
}

// render(handle, recipe, options, priority). The pixels go straight into memory JavaScript owns.
Napi::Value Render(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  const auto options = info[2].As<Napi::Object>();
  auto job = std::make_shared<RenderJob>(readJob(info[1].As<Napi::Object>(), options));
  const PixelRect want = wantedPart(finishedView(*photo, *job), *job);
  auto pixels = Napi::Uint8Array::New(info.Env(), static_cast<std::size_t>(want.width) * want.height * job->channels);
  std::uint8_t* out = pixels.Data();
  job->wanted = &bridgeOf(info.Env()).open;
  auto held = hold<Napi::Object>(pixels);
  const bool counts = options.Get("histogram").ToBoolean();
  return promise(info.Env(), priorityOf(info[3]), [photo, job, held, out, want, counts]() -> Answer {
    std::shared_ptr<HistogramData> histogram = counts ? std::make_shared<HistogramData>() : nullptr;
    render(photo, *job, out, histogram.get());
    return [held, want, histogram](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("width", want.width);
      o.Set("height", want.height);
      o.Set("data", held->Value());
      if (histogram) {
        const char* names[4] = {"red", "green", "blue", "luminance"};
        Napi::Object bins = Napi::Object::New(env);
        for (int c = 0; c < 4; c++) {
          auto list = Napi::Array::New(env, 256);
          for (std::uint32_t i = 0; i < 256; i++) list.Set(i, static_cast<double>(histogram->bins[c][i]));
          bins.Set(names[c], list);
        }
        o.Set("histogram", bins);
      }
      return o;
    };
  }, true);
}

struct Small {
  int width, height;
  std::vector<std::uint8_t> rgba;
};
Small renderSmall(const PhotoPtr& photo, RenderJob job) {
  job.channels = 4;
  const PixelRect want = wantedPart(finishedView(*photo, job), job);
  Small small{want.width, want.height, std::vector<std::uint8_t>(static_cast<std::size_t>(want.width) * want.height * 4)};
  render(photo, job, small.rgba.data(), nullptr);
  return small;
}
std::vector<FaceBox> facesIn(const Small& s) {
  std::vector<std::uint8_t> bgr(static_cast<std::size_t>(s.width) * s.height * 3);
  for (std::size_t i = 0; i < static_cast<std::size_t>(s.width) * s.height; i++)
    for (int c = 0; c < 3; c++) bgr[i * 3 + c] = s.rgba[i * 4 + 2 - c];
  return findFaces(bgr.data(), s.width, s.height);
}

Napi::Object faceObject(Napi::Env env, const FaceBox& f) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("x", f.x);
  o.Set("y", f.y);
  o.Set("width", f.width);
  o.Set("height", f.height);
  o.Set("confidence", f.confidence);
  o.Set("sharpness", f.sharpness);
  return o;
}

Napi::Value Measure(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  return promise(info.Env(), priorityOf(info[1]), [photo]() -> Answer {
    RenderJob job;
    job.maxEdge = 1600;
    const Small small = renderSmall(photo, job);
    // Judged as it is displayed, so a RAW file counts like its picture.
    Image light(small.width, small.height);
    const Mat3 m = inverse(rec2020ToXyz()) * srgbToXyz();
    float decode[256];
    for (int i = 0; i < 256; i++) decode[i] = static_cast<float>(decodeGamma(i / 255.0));
    parallelRows(small.height, [&](int first, int last) {
      for (int y = first; y < last; y++) {
        const std::uint8_t* in = small.rgba.data() + static_cast<std::size_t>(y) * small.width * 4;
        float* out = light.row(y);
        for (int x = 0; x < small.width; x++, in += 4, out += 3)
          for (int c = 0; c < 3; c++) out[c] = static_cast<float>(m(c, 0) * decode[in[0]] + m(c, 1) * decode[in[1]] + m(c, 2) * decode[in[2]]);
      }
    });
    const Measures found = measurePhoto(light, facesIn(small));
    return [found](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("sharpness", found.sharpness);
      o.Set("brightness", found.brightness);
      o.Set("blackShare", found.blackShare);
      o.Set("whiteShare", found.whiteShare);
      auto faces = Napi::Array::New(env, found.faces.size());
      for (std::size_t i = 0; i < found.faces.size(); i++) faces.Set(static_cast<std::uint32_t>(i), faceObject(env, found.faces[i]));
      o.Set("faces", faces);
      o.Set("tilt", found.tilt ? Napi::Value(Napi::Number::New(env, *found.tilt)) : env.Null());
      o.Set("fingerprint", found.fingerprint);
      return o;
    };
  });
}

Napi::Value StatsFor(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  auto job = std::make_shared<RenderJob>();
  job->recipe = readRecipe(info[1].As<Napi::Object>());
  job->maxEdge = 1024;
  return promise(info.Env(), priorityOf(info[2]), [photo, job]() -> Answer {
    const Small small = renderSmall(photo, *job);
    const Stats s = statsOf(small.rgba.data(), small.width, small.height);
    return [s](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("mean", s.mean);
      o.Set("median", s.median);
      o.Set("low", s.low);
      o.Set("high", s.high);
      o.Set("contrast", s.contrast);
      o.Set("blackShare", s.blackShare);
      o.Set("whiteShare", s.whiteShare);
      o.Set("saturation", s.saturation);
      o.Set("warmth", s.warmth);
      o.Set("tint", s.tint);
      return o;
    };
  });
}

Napi::Value AutoLightFor(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  auto recipe = std::make_shared<RecipeDef>(readRecipe(info[1].As<Napi::Object>()));
  return promise(info.Env(), priorityOf(info[2]), [photo, recipe]() -> Answer {
    LocalAdjust& a = recipe->adjust;
    a.exposure = a.contrast = a.highlights = a.shadows = a.whites = a.blacks = 0;
    recipe->vibrance = 0;
    RenderJob job;
    job.recipe = *recipe;
    job.maxEdge = 1280;
    const std::vector<FaceBox> faces = facesIn(renderSmall(photo, job));
    job.maxEdge = 256;
    const ViewMap view = finishedView(*photo, job);
    const PixelRect all = wantedPart(view, job);
    const auto prepared = prepare(*photo, job.recipe, spotsKey(job.recipe), view, all);
    a.exposure = 1;  // some light will be tried, so its map is needed next to what the recipe reads itself
    prepared->need(*photo, *recipe, spotsKey(job.recipe));
    a.exposure = 0;
    const AutoLight found = autoLight(
        all.width, all.height,
        [&](const AutoLight& light) {
          a.exposure = light.exposure;
          a.contrast = light.contrast;
          a.highlights = light.highlights;
          a.shadows = light.shadows;
          a.whites = light.whites;
          a.blacks = light.blacks;
          recipe->vibrance = light.vibrance;
          std::vector<std::uint8_t> rgba(static_cast<std::size_t>(all.width) * all.height * 4);
          develop(*prepared, photo->look, *recipe, {rgba.data(), 4, nullptr});
          return rgba;
        },
        faces);
    return [found](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("exposure", found.exposure);
      o.Set("contrast", found.contrast);
      o.Set("highlights", found.highlights);
      o.Set("shadows", found.shadows);
      o.Set("whites", found.whites);
      o.Set("blacks", found.blacks);
      o.Set("vibrance", found.vibrance);
      return o;
    };
  });
}

Napi::Value WhiteBalanceFor(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  auto recipe = std::make_shared<RecipeDef>(readRecipe(info[1].As<Napi::Object>()));
  std::optional<Point> at;
  if (info[2].IsArray()) {
    const auto p = info[2].As<Napi::Array>();
    at = Point{p.Get(0u).ToNumber(), p.Get(1u).ToNumber()};
  }
  return promise(info.Env(), priorityOf(info[3]), [photo, recipe, at]() -> Answer {
    RenderJob job;  // the whole upright photo, whatever the crop
    job.recipe.lens = recipe->lens;
    job.recipe.lensDistortion = recipe->lensDistortion;
    job.maxEdge = 1000;
    const ViewMap view = finishedView(*photo, job);
    const auto prepared = prepare(*photo, job.recipe, "", view, wantedPart(view, job));
    const auto& m = photo->look.matrix.m;
    for (std::size_t i = 0; i < prepared->light.px.size(); i += 3) {
      float* p = prepared->light.px.data() + i;
      const double r = p[0], g = p[1], b = p[2];
      for (int c = 0; c < 3; c++) p[c] = static_cast<float>(std::max(0.0, m[c * 3] * r + m[c * 3 + 1] * g + m[c * 3 + 2] * b));
    }
    const WhiteBalance found = judgeWhiteBalance(prepared->light, at);
    return [found](Napi::Env env) {
      Napi::Object o = Napi::Object::New(env);
      o.Set("temperature", found.temperature);
      o.Set("tint", found.tint);
      return o;
    };
  });
}

Napi::Value HealSource(const Napi::CallbackInfo& info) {
  const PhotoPtr photo = photoOf(info[0]);
  const RecipeDef recipe = readRecipe(info[1].As<Napi::Object>());
  const SpotDef spot = readSpot(info[2].As<Napi::Object>());
  return promise(info.Env(), priorityOf(info[3]), [photo, recipe, spot]() -> Answer {
    const Point found = photo->healSource(recipe, spot);
    return [found](Napi::Env env) {
      auto pair = Napi::Array::New(env, 2);
      pair.Set(0u, found.x);
      pair.Set(1u, found.y);
      return pair;
    };
  });
}

// placeOf(recipe, width, height, x, y, toImage): the geometry in geometry.h, for the test that compares it with geometry.ts.
Napi::Value PlaceOf(const Napi::CallbackInfo& info) {
  const RecipeDef recipe = readRecipe(info[0].As<Napi::Object>());
  const SizeD image{info[1].ToNumber(), info[2].ToNumber()};
  const ViewMap view = makeView(image, recipe.geometry, shownCrop(image, recipe.geometry), 1, 1);
  Point p{info[3].ToNumber(), info[4].ToNumber()}, out;
  if (info[5].ToBoolean()) {
    Homography(view).apply(p.x, p.y, out.x, out.y);
    out = {out.x / image.width + 0.5, out.y / image.height + 0.5};
  } else {
    view.toOutput(p.x, p.y, out.x, out.y);
  }
  auto pair = Napi::Array::New(info.Env(), 2);
  pair.Set(0u, out.x);
  pair.Set(1u, out.y);
  return pair;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
#ifdef __GLIBC__
  mallopt(M_MMAP_THRESHOLD, 4 << 20);  // hand pictures back to the system when they are done
#endif
  auto* bridge = new std::shared_ptr<Bridge>(std::make_shared<Bridge>());
  (*bridge)->call = Napi::ThreadSafeFunction::New(env, Napi::Function::New(env, [](const Napi::CallbackInfo&) {}), "photo-native", 0, 1);
  (*bridge)->call.Unref(env);
  env.SetInstanceData(bridge);
  env.AddCleanupHook([shared = *bridge] {
    std::unique_lock<std::mutex> lock(shared->mutex);
    shared->open = false;
    shared->returned.wait(lock, [&] { return shared->borrowing == 0; });
    shared->call.Release();
  });
  const auto add = [&](const char* name, Napi::Value (*fn)(const Napi::CallbackInfo&)) { exports.Set(name, Napi::Function::New(env, fn, name)); };
  add("rawInfo", RawInfoOf);
  add("rawPreview", RawPreviewOf);
  add("openRaw", OpenRaw);
  add("openPixels", OpenPixels);
  add("release", Release);
  add("forget", Forget);
  add("render", Render);
  add("measure", Measure);
  add("stats", StatsFor);
  add("autoLight", AutoLightFor);
  add("whiteBalance", WhiteBalanceFor);
  add("healSource", HealSource);
  add("placeOf", PlaceOf);
  return exports;
}

}  // namespace
}  // namespace flux

Napi::Object InitModule(Napi::Env env, Napi::Object exports) { return flux::Init(env, exports); }
NODE_API_MODULE(photo_native, InitModule)
