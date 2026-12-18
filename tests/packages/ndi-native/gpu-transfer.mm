#include "../../../packages/ndi-native/src/gpu-texture.h"

#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>

#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include <spawn.h>
#include <stdexcept>
#include <string>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

namespace {
void Require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

void SendLine(int fd, const std::string& line) {
  const std::string message = line + "\n";
  size_t offset = 0;
  while (offset < message.size()) {
    const ssize_t count = write(fd, message.data() + offset, message.size() - offset);
    if (count < 0 && errno == EINTR) continue;
    Require(count > 0, "Could not write test pipe");
    offset += static_cast<size_t>(count);
  }
}

std::string ReadLine(int fd) {
  std::string line;
  while (line.size() < 256) {
    char byte = 0;
    const ssize_t count = read(fd, &byte, 1);
    if (count < 0 && errno == EINTR) continue;
    Require(count == 1, "Test pipe closed before a complete message");
    if (byte == '\n') return line;
    line.push_back(byte);
  }
  throw std::runtime_error("Test pipe message is too long");
}

template <typename Operation>
void ExpectRejection(Operation operation, const char* message) {
  try {
    operation();
  } catch (const std::runtime_error&) {
    return;
  }
  throw std::runtime_error(message);
}

void ReceiveAndConvert() {
  SendLine(STDOUT_FILENO, ndi_gpu::ReceiverEndpoint());

  ndi_gpu::Handle handle;
  handle.token = ReadLine(STDIN_FILENO);
  ExpectRejection([&] { ndi_gpu::Lookup(handle, 4, 2, "bgra"); },
                  "Mismatched surface dimensions were accepted");

  handle.token = ReadLine(STDIN_FILENO);
  auto surface = ndi_gpu::Lookup(handle, 2, 2, "bgra");
  Require(surface != nullptr, "Transferred IOSurface was not imported");
  if (!ndi_gpu::Supported()) {
    std::fprintf(stderr, "Metal conversion skipped because this host has no Metal device\n");
    return;
  }

  auto alpha = ndi_gpu::CreateConverter(2, 2, true);
  const auto first = alpha->Convert(*surface, 0);
  Require(first.size == 12 && first.stride == 4 && first.fourCC == 0x41565955U,
          "Unexpected UYVA layout");
  // The second pixel is premultiplied red at half opacity. Both colors
  // should become full red before conversion, while alpha remains distinct.
  const int expected[] = {102, 63, 240, 63};
  for (int row = 0; row < 2; ++row) {
    for (int col = 0; col < 4; ++col) {
      Require(std::abs(int(first.data[row * 4 + col]) - expected[col]) <= 1,
              "Unexpected UYVY conversion");
    }
  }
  Require(first.data[8] == 255 && first.data[9] == 128
          && first.data[10] == 255 && first.data[11] == 128,
          "Unexpected UYVA alpha plane");
  const auto second = alpha->Convert(*surface, 1);
  Require(first.data != second.data && alpha->Convert(*surface, 0).data == first.data,
          "Conversion buffers did not alternate");

  auto opaque = ndi_gpu::CreateConverter(2, 2, false);
  const auto output = opaque->Convert(*surface, 0);
  Require(output.size == 8 && output.fourCC == 0x59565955U && output.data[3] < output.data[1],
          "Unexpected opaque UYVY output");
}

void ExportToChild(char* executable) {
  int requests[2], responses[2];
  Require(pipe(requests) == 0 && pipe(responses) == 0, "Could not create test pipes");
  posix_spawn_file_actions_t actions;
  Require(posix_spawn_file_actions_init(&actions) == 0, "Could not initialize child actions");
  Require(posix_spawn_file_actions_adddup2(&actions, requests[0], STDIN_FILENO) == 0
          && posix_spawn_file_actions_adddup2(&actions, responses[1], STDOUT_FILENO) == 0,
          "Could not redirect child pipes");
  for (int fd : {requests[0], requests[1], responses[0], responses[1]}) {
    Require(posix_spawn_file_actions_addclose(&actions, fd) == 0, "Could not close child pipe");
  }
  char receiverArgument[] = "--receive";
  char* arguments[] = {executable, receiverArgument, nullptr};
  pid_t child = 0;
  const int spawnStatus = posix_spawn(&child, executable, &actions, nullptr, arguments, environ);
  posix_spawn_file_actions_destroy(&actions);
  Require(spawnStatus == 0, "Could not start receiver process");
  close(requests[0]);
  close(responses[1]);
  const auto endpoint = ReadLine(responses[0]);
  close(responses[0]);

  const size_t stride = IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, 8);
  const size_t allocation = IOSurfaceAlignProperty(kIOSurfaceAllocSize, stride * 2);
  NSDictionary* properties = @{
    (id)kIOSurfaceWidth: @2, (id)kIOSurfaceHeight: @2,
    (id)kIOSurfaceBytesPerElement: @4, (id)kIOSurfaceBytesPerRow: @(stride),
    (id)kIOSurfaceAllocSize: @(allocation), (id)kIOSurfacePixelFormat: @(0x42475241U),
  };
  IOSurfaceRef surface = IOSurfaceCreate((CFDictionaryRef)properties);
  Require(surface != nullptr, "Could not create IOSurface");
  Require(IOSurfaceLock(surface, 0, nullptr) == 0, "Could not lock IOSurface");
  auto* pixels = static_cast<uint8_t*>(IOSurfaceGetBaseAddress(surface));
  Require(pixels != nullptr, "Could not map IOSurface");
  const uint8_t row[] = {0, 0, 255, 255, 0, 0, 128, 128};
  const size_t actualStride = IOSurfaceGetBytesPerRow(surface);
  std::memcpy(pixels, row, sizeof(row));
  std::memcpy(pixels + actualStride, row, sizeof(row));
  Require(IOSurfaceUnlock(surface, 0, nullptr) == 0, "Could not unlock IOSurface");

  uint8_t handle[sizeof(surface)];
  std::memcpy(handle, &surface, sizeof(surface));
  Require(ndi_gpu::SurfaceId(handle, sizeof(handle)) == IOSurfaceGetID(surface),
          "Incorrect IOSurface ID");
  ExpectRejection([&] { ndi_gpu::SurfaceId(handle, sizeof(handle) - 1); },
                  "Short IOSurface pointer buffer was accepted");
  for (int i = 0; i < 2; ++i) {
    const auto exported = ndi_gpu::Export(handle, sizeof(handle), child, endpoint, {}, 0);
    Require(exported.token.size() == 32, "Invalid handoff token");
    SendLine(requests[1], exported.token);
  }
  close(requests[1]);
  int status = 0;
  Require(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0,
          "Receiver process failed");
  CFRelease(surface);
}
}  // namespace

int main(int argc, char** argv) {
  // Bound both processes if a Metal command or Mach handoff stalls.
  alarm(30);
  @autoreleasepool {
    try {
      if (argc == 2 && std::strcmp(argv[1], "--receive") == 0) ReceiveAndConvert();
      else ExportToChild(argv[0]);
    } catch (const std::exception& error) {
      std::fprintf(stderr, "GPU transfer test: %s\n", error.what());
      return 1;
    }
  }
  return 0;
}
