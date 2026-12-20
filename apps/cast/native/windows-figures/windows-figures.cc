#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#include <tlhelp32.h>
#include <napi.h>
#include <cstdint>
#include <set>
#include <vector>

namespace {
// PROCESS_MEMORY_COUNTERS_EX2 ABI, including when building with an older SDK.
// PrivateUsage alone measures commit, which also includes nonresident pages.
struct MemoryCounters {
  PROCESS_MEMORY_COUNTERS_EX base;
  SIZE_T privateWorkingSet;
  ULONG64 sharedCommit;
};

uint64_t Ticks(FILETIME t) {
  return (static_cast<uint64_t>(t.dwHighDateTime) << 32) | t.dwLowDateTime;
}

struct Sample {
  DWORD pid;
  double creationTime;
  double cpuSeconds;
  double memoryBytes;
};

class SampleWorker : public Napi::AsyncWorker {
 public:
  explicit SampleWorker(Napi::Array pids)
      : Napi::AsyncWorker(pids.Env()), deferred_(Napi::Promise::Deferred::New(pids.Env())) {
    for (uint32_t i = 0; i < pids.Length(); ++i) {
      pids_.insert(pids.Get(i).As<Napi::Number>().Uint32Value());
    }
  }

  Napi::Promise Promise() const { return deferred_.Promise(); }

  void Execute() override {
    // Electron reports its own utility processes, but not the external encoder
    // or audio capture helper. Exclude unrelated apps opened via the shell.
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot != INVALID_HANDLE_VALUE) {
      PROCESSENTRY32W entry{};
      entry.dwSize = sizeof(entry);
      if (Process32FirstW(snapshot, &entry)) {
        do {
          if (pids_.count(entry.th32ParentProcessID) &&
              (!_wcsicmp(entry.szExeFile, L"ffmpeg.exe") || !_wcsicmp(entry.szExeFile, L"AudioLoopback.exe"))) {
            pids_.insert(entry.th32ProcessID);
          }
        } while (Process32NextW(snapshot, &entry));
      }
      CloseHandle(snapshot);
    }
    for (const DWORD pid : pids_) {
      HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
      if (!process) continue;
      FILETIME created{}, exited{}, kernel{}, user{};
      MemoryCounters memory{};
      memory.base.cb = sizeof(memory);
      memory.privateWorkingSet = SIZE_MAX;
      bool ok = GetProcessTimes(process, &created, &exited, &kernel, &user) &&
                GetProcessMemoryInfo(process, reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&memory), sizeof(memory));
      CloseHandle(process);
      if (!ok || memory.privateWorkingSet > memory.base.WorkingSetSize) continue;
      samples_.push_back({pid, static_cast<double>(Ticks(created)), (Ticks(user) + Ticks(kernel)) / 1e7,
                          static_cast<double>(memory.privateWorkingSet)});
    }
  }

  void OnOK() override {
    auto array = Napi::Array::New(Env(), samples_.size());
    uint32_t i = 0;
    for (const auto& sample : samples_) {
      auto row = Napi::Object::New(Env());
      row.Set("pid", sample.pid);
      row.Set("creationTime", sample.creationTime);
      row.Set("cpuSeconds", sample.cpuSeconds);
      row.Set("privateWorkingSetBytes", sample.memoryBytes);
      array.Set(i++, row);
    }
    deferred_.Resolve(array);
  }

  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

 private:
  Napi::Promise::Deferred deferred_;
  std::set<DWORD> pids_;
  std::vector<Sample> samples_;
};

Napi::Value Read(const Napi::CallbackInfo& info) {
  auto* worker = new SampleWorker(info[0].As<Napi::Array>());
  auto result = worker->Promise();
  worker->Queue();
  return result;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("read", Napi::Function::New(env, Read));
  return exports;
}
}  // namespace

NODE_API_MODULE(windows_figures, Init)
