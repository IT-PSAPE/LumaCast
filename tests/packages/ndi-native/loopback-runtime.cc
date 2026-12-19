#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <mutex>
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
struct Receiver {
  std::vector<uint8_t> video;
  std::vector<float> audio;
};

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
void* NDIlib_send_create(const void*) { return &video; }
void NDIlib_send_destroy(void*) {}
void* NDIlib_recv_create_v3(const void*) { return new Receiver; }
void NDIlib_recv_destroy(void* receiver) { delete static_cast<Receiver*>(receiver); }

void NDIlib_send_send_video_v2(void*, const Video* frame) {
  std::lock_guard<std::mutex> lock(mutex);
  video = *frame;
  videoBytes.assign(frame->data, frame->data + frame->stride * frame->height);
  hasVideo = true;
  ready.notify_all();
}

void NDIlib_send_send_audio_v2(void*, const AudioV2* frame) {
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
