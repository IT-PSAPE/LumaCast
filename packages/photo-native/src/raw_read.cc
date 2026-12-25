#include "raw_read.h"

#include <atomic>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <stdexcept>

#include "libraw.h"
#include "xtrans.h"

namespace flux {
namespace {

[[noreturn]] void fail(int code) {
  const char* why = code == LIBRAW_FILE_UNSUPPORTED || code == LIBRAW_NOT_IMPLEMENTED
                        ? "This camera or kind of RAW file is not supported."
                        : "The RAW file is damaged or incomplete.";
  throw std::runtime_error(std::string(why) + " (" + libraw_strerror(code) + ")");
}
void check(int code) {
  if (code != LIBRAW_SUCCESS) fail(code);
}

int turnOf(int flip) { return flip == 3 ? 2 : flip == 5 ? 3 : flip == 6 ? 1 : 0; }

// A file held in memory, which the decoders may read from several threads. It
// counts the bytes they asked for past its end.
class MemoryStream : public LibRaw_buffer_datastream {
 public:
  explicit MemoryStream(const std::vector<char>& bytes) : LibRaw_buffer_datastream(bytes.data(), bytes.size()) {}
  int lock() override {
    mutex_.lock();
    return 1;
  }
  void unlock() override { mutex_.unlock(); }
  int read(void* to, size_t size, size_t count) override {
    const INT64 before = tell();
    const int got = LibRaw_buffer_datastream::read(to, size, count);
    missing_ += static_cast<INT64>(size * count) - (tell() - before);
    return got;
  }
  int get_char() override {
    const int c = LibRaw_buffer_datastream::get_char();
    if (c < 0) missing_++;
    return c;
  }
  INT64 missing() const { return missing_; }

 private:
  std::mutex mutex_;
  std::atomic<INT64> missing_{0};
};

// Large tables live inside the decoder, so it is always created on the heap.
class Decoder : public LibRaw {
 public:
  Decoder() : LibRaw(LIBRAW_OPTIONS_NO_DATAERR_CALLBACK) {}
  // `whole` reads the file into memory, for decoding; otherwise only the parts asked for are read.
  explicit Decoder(const std::string& path, bool whole = false) : Decoder() {
    const auto file = std::filesystem::u8path(path);
    std::error_code error;
    const auto size = std::filesystem::file_size(file, error);
    if (error) throw std::runtime_error("The file cannot be read.");
    if (size > 512ull * 1024 * 1024) throw std::runtime_error("The RAW file is larger than 512 MB.");
    if (whole) {
      bytes_.resize(size);
      std::ifstream in(file, std::ios::binary);
      if (!in.read(bytes_.data(), static_cast<std::streamsize>(size))) throw std::runtime_error("The file cannot be read.");
      stream_ = std::make_unique<MemoryStream>(bytes_);
      check(open_datastream(stream_.get()));
    } else {
      check(open_file(file.c_str()));
    }
    const auto& s = imgdata.sizes;
    if (s.raw_width <= 0 || s.raw_height <= 0 || static_cast<long long>(s.raw_width) * s.raw_height > 160'000'000ll)
      throw std::runtime_error("The RAW picture is too large.");
  }

  void decodeSensor() {
    const INT64 before = stream_->missing();
    check(unpack());
    if (cutShort(stream_->missing() - before)) fail(LIBRAW_IO_ERROR);
  }

  void blackLevels() { adjust_bl(); }
  // The sensor values are decoded; the file itself is no longer needed.
  void forgetFile() {
    libraw_internal_data.internal_data.input = nullptr;
    stream_.reset();
    bytes_ = {};
  }

  // Runs LibRaw's demosaicer on a horizontal strip of the sensor.
  void demosaicStrip(const Decoder& whole, ushort (*pixels)[4], int rows) {
    imgdata.idata = whole.imgdata.idata;
    imgdata.idata.xmpdata = nullptr;  // belongs to `whole`, which frees it
    imgdata.idata.xmplen = 0;
    // Both greens count as one from here on.
    auto& filters = imgdata.idata.filters;
    if (filters > 1000) filters &= ~((filters & 0x55555555u) << 1);
    imgdata.color.maximum = 65535;
    std::copy(&whole.imgdata.color.rgb_cam[0][0], &whole.imgdata.color.rgb_cam[0][0] + 12, &imgdata.color.rgb_cam[0][0]);
    imgdata.sizes = whole.imgdata.sizes;
    imgdata.sizes.height = imgdata.sizes.iheight = static_cast<ushort>(rows);
    imgdata.sizes.iwidth = imgdata.sizes.width;
    imgdata.image = pixels;
    try {
      ahd_interpolate();
    } catch (...) {
      imgdata.image = nullptr;
      throw;
    }
    imgdata.image = nullptr;  // not ours to free
  }

 protected:
  // LibRaw decodes the independent parts of Fujifilm and Canon CR3 files one after the other; here they share the threads.
  void fuji_decode_loop(fuji_compressed_params* common, int count, INT64* offsets, unsigned* sizes, uchar* bases) override {
    const int lineStep = (libraw_internal_data.unpacker_data.fuji_total_lines + 0xF) & ~0xF;
    parallelRows(count, [&](int first, int last) {
      for (int i = first; i < last; i++) fuji_decode_strip(common, i, offsets[i], sizes[i], bases ? bases + i * lineStep : nullptr);
    });
  }
  void crxLoadDecodeLoop(void* image, int planes) override {
    std::atomic<bool> broken{false};
    parallelRows(planes, [&](int first, int last) {
      for (int i = first; i < last; i++)
        if (crxDecodePlane(image, static_cast<std::uint32_t>(i))) broken = true;
    });
    if (broken) throw LIBRAW_EXCEPTION_IO_CORRUPT;
  }

 private:
  // Whether the file stopped before the sensor did. Decoders look a little past
  // the end of a sound file, so a few missing bytes only count when the last
  // rows are blank.
  bool cutShort(INT64 missing) const {
    const auto& s = imgdata.sizes;
    const ushort* sensor = imgdata.rawdata.raw_image;
    if (missing > 65536) return true;
    if (missing == 0 || !sensor) return false;
    const ushort* last = sensor + static_cast<std::size_t>(s.top_margin + s.height - std::min<int>(8, s.height)) * (s.raw_pitch / 2) + s.left_margin;
    return std::all_of(last, last + s.width, [&](ushort v) { return v == last[0]; });
  }

  std::vector<char> bytes_;
  std::unique_ptr<MemoryStream> stream_;
};

Mat3 cameraToRec2020(const float rgbCam[3][4]) {
  Mat3 cam;
  for (int r = 0; r < 3; r++)
    for (int c = 0; c < 3; c++) cam(r, c) = rgbCam[r][c];
  return inverse(rec2020ToXyz()) * srgbToXyz() * cam;
}

// Where the sensor ran out in some channels, the others still tell how bright it
// was. The lost ones follow them, and what is lost altogether turns white
// instead of pink.
struct Highlights {
  float limit[3];
  void repair(float* v) const {
    float lost[3], sum = 0;
    for (int c = 0; c < 3; c++) {
      const float t = std::clamp((v[c] / limit[c] - 0.90f) / 0.09f, 0.0f, 1.0f);
      lost[c] = t * t * (3 - 2 * t);
      sum += lost[c];
    }
    if (sum <= 0) return;
    const float known[3] = {1 - lost[0], 1 - lost[1], 1 - lost[2]};
    const float weight = known[0] + known[1] + known[2];
    const float top = std::max({v[0], v[1], v[2]});
    const float guess = weight > 0.02f ? (known[0] * v[0] + known[1] * v[1] + known[2] * v[2]) / weight : top;
    for (int c = 0; c < 3; c++) v[c] += lost[c] * (std::max(v[c], guess) - v[c]);
    // The more channels are gone, the less colour can be trusted.
    const float grey = std::max({v[0], v[1], v[2]}) * 0.5f + (v[0] + v[1] + v[2]) / 6;
    const float fade = std::min(1.0f, sum / 2) * std::min(1.0f, sum / 2);
    for (int c = 0; c < 3; c++) v[c] += (grey - v[c]) * fade;
  }
};

// Writes camera colours as stored, upright pixels.
struct Writer {
  Level& level;
  int turn, width, height;  // before turning
  float m[9];
  Highlights highlights;

  void put(int x, int y, float* v) const {
    highlights.repair(v);
    int ox = x, oy = y;
    if (turn == 1) ox = height - 1 - y, oy = x;
    else if (turn == 2) ox = width - 1 - x, oy = height - 1 - y;
    else if (turn == 3) ox = y, oy = width - 1 - x;
    std::uint16_t* out = level.row(oy) + static_cast<std::size_t>(ox) * 3;
    out[0] = encodeStored(m[0] * v[0] + m[1] * v[1] + m[2] * v[2]);
    out[1] = encodeStored(m[3] * v[0] + m[4] * v[1] + m[5] * v[2]);
    out[2] = encodeStored(m[6] * v[0] + m[7] * v[1] + m[8] * v[2]);
  }
};

struct Balance {
  float gain[4];   // per sensor colour, the smallest is 1
  float limit[3];  // where each colour runs out, after the gain
};

Balance cameraBalance(const libraw_colordata_t& color) {
  float mul[4];
  const bool asShot = color.cam_mul[0] > 0.00001f && color.cam_mul[2] > 0.00001f;
  for (int c = 0; c < 4; c++) mul[c] = color.as_shot_wb_applied ? 1 : asShot ? color.cam_mul[c] : color.pre_mul[c];
  if (mul[1] <= 0) mul[1] = 1;
  if (mul[3] <= 0) mul[3] = mul[1];
  const float low = std::min({mul[0], mul[1], mul[2]});
  Balance b;
  for (int c = 0; c < 4; c++) b.gain[c] = mul[c] / low;
  for (int c = 0; c < 3; c++) b.limit[c] = b.gain[c];
  return b;
}

PhotoPtr emptyPhoto(const libraw_image_sizes_t& s, int turn) {
  auto photo = std::make_shared<Photo>();
  photo->raw = true;
  photo->width = turn % 2 ? s.height : s.width;
  photo->height = turn % 2 ? s.width : s.height;
  return photo;
}

Writer writerFor(Level& level, const Decoder& raw, const Balance& balance, int turn, int width, int height) {
  Writer w{level, turn, width, height, {}, {}};
  const Mat3 m = cameraToRec2020(raw.imgdata.color.rgb_cam);
  for (int i = 0; i < 9; i++) w.m[i] = static_cast<float>(m.m[i]);
  for (int c = 0; c < 3; c++) w.highlights.limit[c] = balance.limit[c];
  return w;
}

// Sensors with a colour mosaic: levels, balance, demosaicing and colour in one
// pass over strips, on all cores.
PhotoPtr developMosaic(Decoder& raw, bool quick) {
  auto& s = raw.imgdata.sizes;
  auto& color = raw.imgdata.color;
  raw.blackLevels();
  const bool xtrans = raw.imgdata.idata.filters == LIBRAW_XTRANS;
  const int turn = turnOf(s.flip);
  const int width = std::min<int>(s.width, s.raw_width - s.left_margin), height = std::min<int>(s.height, s.raw_height - s.top_margin);
  s.width = static_cast<ushort>(width);
  s.height = static_cast<ushort>(height);
  const ushort* sensor = raw.imgdata.rawdata.raw_image;
  const int pitch = s.raw_pitch / 2;
  const Balance balance = cameraBalance(color);

  // Some files never reach the maximum their camera is listed with.
  std::atomic<int> highest{0};
  parallelRows(height, [&](int first, int last) {
    int top = 0;
    for (int y = first; y < last; y++) {
      const ushort* in = sensor + static_cast<std::size_t>(y + s.top_margin) * pitch + s.left_margin;
      for (int x = 0; x < width; x++) top = std::max<int>(top, in[x]);
    }
    int seen = highest.load();
    while (top > seen && !highest.compare_exchange_weak(seen, top)) {
    }
  });
  int maximum = static_cast<int>(color.maximum);
  if (highest.load() < maximum && highest.load() > maximum * 0.75) maximum = highest.load();
  const float range = std::max(1.0f, static_cast<float>(maximum) - static_cast<float>(color.black));

  const unsigned pr = color.cblack[4], pc = color.cblack[5];
  const auto black = [&](int y, int x, int c) {
    return static_cast<float>(color.cblack[c] + (pr && pc ? color.cblack[6 + (y % pr) * pc + x % pc] : 0));
  };
  const auto read = [&](int y, int x) { return static_cast<float>(sensor[static_cast<std::size_t>(y + s.top_margin) * pitch + s.left_margin + x]); };

  auto photo = emptyPhoto(s, turn);
  if (quick) {
    const int block = xtrans ? 3 : 2, w = width / block, h = height / block;
    Level level(turn % 2 ? h : w, turn % 2 ? w : h);
    const Writer writer = writerFor(level, raw, balance, turn, w, h);
    parallelRows(h, [&](int first, int last) {
      for (int y = first; y < last; y++)
        for (int x = 0; x < w; x++) {
          float sum[3] = {0, 0, 0}, count[3] = {0, 0, 0};
          for (int dy = 0; dy < block; dy++)
            for (int dx = 0; dx < block; dx++) {
              const int yy = y * block + dy, xx = x * block + dx, c = raw.COLOR(yy, xx);
              const int k = c == 3 ? 1 : c;
              sum[k] += std::max(0.0f, read(yy, xx) - black(yy, xx, c)) / range * balance.gain[c];
              count[k]++;
            }
          float v[3];
          for (int c = 0; c < 3; c++) v[c] = count[c] ? sum[c] / count[c] : 0;
          writer.put(x, y, v);
        }
    });
    photo->buildLevels(std::move(level));
    return photo;
  }

  Level level(photo->width, photo->height);
  const Writer writer = writerFor(level, raw, balance, turn, width, height);
  if (xtrans) {
    const Xtrans pattern([&](int r, int c) { return raw.COLOR(r, c); });
    pattern.demosaic(
        width, height,
        [&](int y, int first, int count, float* out) {
          for (int x = first; x < first + count; x++) {
            const int c = raw.COLOR(y, x);
            *out++ = std::max(0.0f, read(y, x) - black(y, x, c)) / range * balance.gain[c];
          }
        },
        [&](int y, int first, int count, const float* rgb) {
          for (int x = first; x < first + count; x++, rgb += 3) {
            float v[3] = {rgb[0], rgb[1], rgb[2]};
            writer.put(x, y, v);
          }
        });
    photo->buildLevels(std::move(level));
    return photo;
  }

  // The demosaicer works in 16 bits, so the brightest channel sets the scale.
  const float headroom = std::max({balance.gain[0], balance.gain[1], balance.gain[2], balance.gain[3]});
  const float toSixteen = 65535.0f / (range * headroom), fromSixteen = headroom / 65535.0f;
  const int strip = 504, overlap = 24;  // even, to keep the mosaic in step
  const int strips = std::max(1, height / strip);
  std::atomic<bool> failed{false};
  parallelRows(strips, [&](int first, int last) {
    auto worker = std::make_unique<Decoder>();
    for (int n = first; n < last && !failed; n++) {
      const int top = n * strip, bottom = n == strips - 1 ? height : top + strip;
      const int from = std::max(0, top - overlap), to = std::min(height, bottom + overlap), rows = to - from;
      std::vector<ushort> buffer(static_cast<std::size_t>(rows) * width * 4);
      auto* pixels = reinterpret_cast<ushort(*)[4]>(buffer.data());
      for (int y = from; y < to; y++)
        for (int x = 0; x < width; x++) {
          const int c = raw.COLOR(y, x);
          const float v = (read(y, x) - black(y, x, c)) * balance.gain[c] * toSixteen;
          pixels[static_cast<std::size_t>(y - from) * width + x][c == 3 ? 1 : c] = static_cast<ushort>(std::clamp(v, 0.0f, 65535.0f));
        }
      try {
        worker->demosaicStrip(raw, pixels, rows);
      } catch (...) {
        failed = true;
        return;
      }
      for (int y = top; y < bottom; y++)
        for (int x = 0; x < width; x++) {
          const ushort* p = pixels[static_cast<std::size_t>(y - from) * width + x];
          float v[3] = {p[0] * fromSixteen, p[1] * fromSixteen, p[2] * fromSixteen};
          writer.put(x, y, v);
        }
    }
  });
  if (failed) throw std::runtime_error("The RAW file is damaged or incomplete.");
  photo->buildLevels(std::move(level));
  return photo;
}

// Everything else (Foveon, sensor-side RGB, rotated sensors): LibRaw's own route.
PhotoPtr developOther(Decoder& raw, bool quick) {
  auto& p = raw.imgdata.params;
  p.half_size = quick;
  p.use_camera_wb = 1;
  p.output_color = 8;  // Rec.2020
  p.output_bps = 16;
  p.no_auto_bright = 1;
  p.gamm[0] = p.gamm[1] = 1;
  p.user_flip = 0;
  p.highlight = 0;
  const int turn = turnOf(raw.imgdata.sizes.flip);
  const int times = quick && raw.imgdata.idata.filters ? 2 : 1;  // without a colour pattern LibRaw does not halve
  check(raw.dcraw_process());
  int code = LIBRAW_SUCCESS;
  libraw_processed_image_t* made = raw.dcraw_make_mem_image(&code);
  if (!made) fail(code);
  const std::unique_ptr<libraw_processed_image_t, void (*)(libraw_processed_image_t*)> image(made, LibRaw::dcraw_clear_mem);
  const int w = image->width, h = image->height, colors = image->colors;
  Level level(turn % 2 ? h : w, turn % 2 ? w : h);
  Writer writer{level, turn, w, h, {1, 0, 0, 0, 1, 0, 0, 0, 1}, {{1e9f, 1e9f, 1e9f}}};
  const auto* in = reinterpret_cast<const ushort*>(image->data);
  parallelRows(h, [&](int first, int last) {
    for (int y = first; y < last; y++)
      for (int x = 0; x < w; x++) {
        const ushort* px = in + (static_cast<std::size_t>(y) * w + x) * colors;
        float v[3];
        for (int c = 0; c < 3; c++) v[c] = px[colors >= 3 ? c : 0] / 65535.0f;
        writer.put(x, y, v);
      }
  });
  auto photo = std::make_shared<Photo>();
  photo->raw = true;
  photo->width = level.width * times;
  photo->height = level.height * times;
  photo->buildLevels(std::move(level));
  return photo;
}

}  // namespace

RawInfo readRawInfo(const std::string& path) {
  auto raw = std::make_unique<Decoder>(path);
  const auto& d = raw->imgdata;
  RawInfo info;
  info.turn = turnOf(d.sizes.flip);
  int w = d.sizes.width, h = d.sizes.height;
  if (!d.idata.filters || d.sizes.pixel_aspect != 1) {  // sizes LibRaw settles while processing
    raw->adjust_sizes_info_only();
    w = d.sizes.iwidth;
    h = d.sizes.iheight;
    if (info.turn % 2) std::swap(w, h);
  }
  info.width = info.turn % 2 ? h : w;
  info.height = info.turn % 2 ? w : h;
  info.make = d.idata.make;
  info.model = d.idata.model;
  info.lens = d.lens.Lens[0] ? d.lens.Lens : d.lens.makernotes.Lens;
  info.iso = d.other.iso_speed;
  info.shutter = d.other.shutter;
  info.aperture = d.other.aperture;
  info.focal = d.other.focal_len;
  info.timestamp = d.other.timestamp;
  info.bits = d.color.raw_bps;
  return info;
}

RawPreview readRawPreview(const std::string& path) {
  auto raw = std::make_unique<Decoder>(path);
  RawPreview preview;
  preview.turn = turnOf(raw->imgdata.sizes.flip);
  if (raw->unpack_thumb() != LIBRAW_SUCCESS) return preview;
  const auto& t = raw->imgdata.thumbnail;
  if (!t.thumb || !t.tlength) return preview;
  const auto* bytes = reinterpret_cast<const std::uint8_t*>(t.thumb);
  if (t.tformat == LIBRAW_THUMBNAIL_BITMAP && t.tcolors == 3) {
    preview.width = t.twidth;
    preview.height = t.theight;
  } else if (t.tformat != LIBRAW_THUMBNAIL_JPEG) {
    return preview;
  }
  preview.data.assign(bytes, bytes + t.tlength);
  return preview;
}

PhotoPtr readRaw(const std::string& path, bool quick) {
  auto raw = std::make_unique<Decoder>(path, true);
  raw->decodeSensor();
  raw->forgetFile();
  const auto& d = raw->imgdata;
  const bool mosaic = d.rawdata.raw_image && (d.idata.filters > 1000 || d.idata.filters == LIBRAW_XTRANS) && d.idata.colors == 3 &&
                      d.sizes.pixel_aspect == 1 && !raw->is_fuji_rotated();
  return mosaic ? developMosaic(*raw, quick) : developOther(*raw, quick);
}

}  // namespace flux
