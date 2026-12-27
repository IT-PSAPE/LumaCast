#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

// Minimal ABI surface used by the addon. Everything stays in this process.
struct Video {
  int32_t width, height;
  uint32_t fourcc;
  int32_t rateN, rateD;
  float aspect;
  int32_t format;
  int64_t timecode;
  uint8_t* data;
  int32_t stride;
  const char* metadata;
  int64_t timestamp;
};
struct AudioV2 {
  int32_t rate, channels, samples;
  int64_t timecode;
  float* data;
  int32_t stride;
  const char* metadata;
  int64_t timestamp;
};
struct AudioV3 {
  int32_t rate, channels, samples;
  int64_t timecode;
  uint32_t fourcc;
  uint8_t* data;
  int32_t stride;
  const char* metadata;
  int64_t timestamp;
};
struct ReceiverCreate { const char* name; const char* url; int32_t colorFormat; int32_t bandwidth; };
struct Receiver {
  bool uyvy;
  bool small;
  std::vector<uint8_t> video;
  std::vector<float> audio;
};
struct Sender { std::string name; };
struct SendCreate { const char* name; const char* groups; bool clockVideo; bool clockAudio; };

std::mutex mutex;
std::condition_variable ready;
Video video{};
AudioV2 audio{};
std::vector<uint8_t> videoBytes;
std::vector<float> audioSamples;
bool hasVideo = false, hasAudio = false;

extern "C" {
// Let Node load this library first, before the addon can try its runtime fallbacks.
void* napi_register_module_v1(void*, void* exports) { return exports; }
bool NDIlib_initialize() { return true; }
void NDIlib_destroy() {}
void* NDIlib_send_create(const void* config) { return new Sender{static_cast<const SendCreate*>(config)->name}; }
void NDIlib_send_destroy(void* sender) { delete static_cast<Sender*>(sender); }
int32_t NDIlib_send_get_no_connections(void*, uint32_t) { return 1; }
void* NDIlib_recv_create_v3(const void* config) {
  const auto& create = *static_cast<const ReceiverCreate*>(config);
  return new Receiver{create.colorFormat == 1, create.bandwidth == 0, {}, {}};
}
void NDIlib_recv_destroy(void* receiver) { delete static_cast<Receiver*>(receiver); }

void NDIlib_send_send_video_v2(void* sender, const Video* frame) {
  // Optional test gate proves audio can be submitted while video is stalled.
  const char* selected = std::getenv("LUMACAST_TEST_NDI_VIDEO_SENDER");
  if (const char* entered = std::getenv("LUMACAST_TEST_NDI_VIDEO_ENTERED"); entered
      && (!selected || static_cast<Sender*>(sender)->name == selected)) {
    std::ofstream(entered).put('1');
    if (const char* ms = std::getenv("LUMACAST_TEST_NDI_VIDEO_DELAY_MS")) {
      std::this_thread::sleep_for(std::chrono::milliseconds(std::atoi(ms)));
    } else {
      const char* release = std::getenv("LUMACAST_TEST_NDI_VIDEO_RELEASE");
      const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
      while (release && !std::ifstream(release).good() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      if (release && !std::ifstream(release).good()) {
        if (const char* timeout = std::getenv("LUMACAST_TEST_NDI_VIDEO_TIMEOUT")) std::ofstream(timeout).put('1');
      }
    }
  }
  std::lock_guard<std::mutex> lock(mutex);
  video = *frame;
  videoBytes.assign(frame->data, frame->data + frame->stride * frame->height);
  constexpr uint32_t rgba = 'R' | ('G' << 8) | ('B' << 16) | ('A' << 24);
  constexpr uint32_t rgbx = 'R' | ('G' << 8) | ('B' << 16) | ('X' << 24);
  if (video.fourcc == rgba || video.fourcc == rgbx) {
    for (size_t i = 0; i < videoBytes.size(); i += 4) std::swap(videoBytes[i], videoBytes[i + 2]);
    video.fourcc = 'B' | ('G' << 8) | ('R' << 16) | ((video.fourcc == rgba ? 'A' : 'X') << 24);
  }
  hasVideo = true;
  ready.notify_all();
}

void NDIlib_send_send_audio_v2(void*, const AudioV2* frame) {
  if (const char* entered = std::getenv("LUMACAST_TEST_NDI_AUDIO_ENTERED")) std::ofstream(entered).put('1');
  std::lock_guard<std::mutex> lock(mutex);
  audio = *frame;
  audioSamples.assign(frame->data, frame->data + frame->channels * frame->samples);
  hasAudio = true;
  ready.notify_all();
}

int32_t NDIlib_recv_capture_v3(void* instance, Video* outVideo, AudioV3* outAudio,
                               void*, uint32_t timeout) {
  auto& receiver = *static_cast<Receiver*>(instance);
  std::unique_lock<std::mutex> lock(mutex);
  ready.wait_for(lock, std::chrono::milliseconds(timeout), [&] { return hasVideo || (outAudio && hasAudio); });
  if (hasVideo) {
    receiver.video = videoBytes;
    *outVideo = video;
    outVideo->data = receiver.video.data();
    if (receiver.small) outVideo->height /= 2;
    if (receiver.uyvy) {
      // The same bytes as 4:2:2, two to a pixel. One pixel short, so rows end in padding and the width is odd.
      outVideo->fourcc = 'U' | ('Y' << 8) | ('V' << 16) | ('Y' << 24);
      outVideo->width = video.width * 2 - 1;
    }
    hasVideo = false;
    return 1;
  }
  if (outAudio && hasAudio) {
    receiver.audio = audioSamples;
    *outAudio = {audio.rate, audio.channels, audio.samples, audio.timecode, 0x70544c46U,
                 reinterpret_cast<uint8_t*>(receiver.audio.data()), audio.stride, nullptr, 0};
    hasAudio = false;
    return 2;
  }
  return 0;
}

void NDIlib_recv_free_video_v2(void*, const Video*) {}
void NDIlib_recv_free_audio_v3(void*, const AudioV3*) {}
}
