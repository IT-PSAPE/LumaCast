#include "scheduler.h"

#include <algorithm>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <thread>

#include "parallel.h"

namespace flux {
namespace {

class Scheduler {
 public:
  Scheduler() {
    const int shared = std::clamp(static_cast<int>(std::thread::hardware_concurrency()) - 1, 2, 4);
    for (int i = 0; i < shared; i++) std::thread([this] { work(false); }).detach();
    std::thread([this] { work(true); }).detach();
  }
  void add(Priority priority, std::function<void()> job) {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      queues_[static_cast<int>(priority)].push_back(std::move(job));
    }
    wake_.notify_all();
  }

 private:
  void work(bool interactiveOnly) {
    std::unique_lock<std::mutex> lock(mutex_);
    for (;;) {
      int level = -1;
      wake_.wait(lock, [&] {
        for (level = 2; level >= (interactiveOnly ? 2 : 0); level--)
          if (!queues_[level].empty()) return true;
        return false;
      });
      auto job = std::move(queues_[level].front());
      queues_[level].pop_front();
      lock.unlock();
      renderPriority = level;
      {
        const auto urgent = level == static_cast<int>(Priority::Interactive) ? std::make_unique<UrgentWork>() : nullptr;
        job();
        job = nullptr;
      }
      lock.lock();
    }
  }
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<std::function<void()>> queues_[3];
};

}  // namespace

void schedule(Priority priority, std::function<void()> work) {
  // Never destroyed: its threads run until the process ends.
  static Scheduler* scheduler = new Scheduler();
  scheduler->add(priority, std::move(work));
}

}  // namespace flux
