// A small fixed set of threads shared by every render. Rows are handed out in
// bands so that a busy core does not hold up the rest.
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <exception>
#include <mutex>
#include <thread>

#include "image.h"
#include "parallel.h"

namespace flux {
namespace {

constexpr int kInteractive = 2;
std::mutex urgentMutex;
std::condition_variable& urgentDone = *new std::condition_variable;  // never destroyed, like the pool below
std::atomic<int> urgentCount{0};

// Lets urgent work have the core for a moment. Never waits for long, so work
// that holds something the urgent one needs still gets there.
void giveWay(int priority) {
  if (priority >= kInteractive || urgentCount.load() == 0) return;
  std::unique_lock<std::mutex> lock(urgentMutex);
  urgentDone.wait_for(lock, std::chrono::milliseconds(30), [] { return urgentCount.load() == 0; });
}

struct Batch {
  const std::function<void(int, int)>* fn = nullptr;
  int rows = 0;
  int band = 1;
  std::atomic<int> next{0};
  int priority = 0;
  int active = 0;            // workers inside this batch, under the pool's lock
  std::exception_ptr error;  // the first one thrown, handed to the caller
};

class Pool {
 public:
  Pool() {
    const int count = std::max(1, static_cast<int>(std::thread::hardware_concurrency())) - 1;
    for (int i = 0; i < count; i++) std::thread([this] { work(); }).detach();
    size_ = count + 1;
  }

  void run(int rows, const std::function<void(int, int)>& fn) {
    if (rows <= 0) return;
    Batch batch;
    batch.fn = &fn;
    batch.rows = rows;
    batch.priority = renderPriority;
    batch.band = std::max(1, rows / (size_ * 6));
    if (size_ == 1 || rows == 1) {
      fn(0, rows);
      return;
    }
    {
      std::lock_guard<std::mutex> lock(mutex_);
      batches_.push_back(&batch);
      if (batch.priority > urgent_) urgent_ = batch.priority;
    }
    wake_.notify_all();
    drain(batch, false);
    std::unique_lock<std::mutex> lock(mutex_);
    batches_.erase(std::find(batches_.begin(), batches_.end(), &batch));
    done_.wait(lock, [&] { return batch.active == 0; });
    if (batch.error) std::rethrow_exception(batch.error);
  }

 private:
  // `helping` workers go back for more urgent work after each band.
  void drain(Batch& batch, bool helping) {
    for (;;) {
      const int first = batch.next.fetch_add(batch.band);
      if (first >= batch.rows) return;
      try {
        (*batch.fn)(first, std::min(batch.rows, first + batch.band));
      } catch (...) {
        batch.next = batch.rows;
        std::lock_guard<std::mutex> lock(mutex_);
        if (!batch.error) batch.error = std::current_exception();
        return;
      }
      if (helping && urgent_.load() > batch.priority) return;
      giveWay(batch.priority);
    }
  }

  Batch* mostUrgent() {
    Batch* best = nullptr;
    for (Batch* b : batches_)
      if (b->next.load() < b->rows && (!best || b->priority > best->priority)) best = b;
    urgent_ = best ? best->priority : 0;
    return best;
  }

  void work() {
    std::unique_lock<std::mutex> lock(mutex_);
    for (;;) {
      Batch* batch = nullptr;
      wake_.wait(lock, [&] { return (batch = mostUrgent()) != nullptr; });
      batch->active++;
      lock.unlock();
      drain(*batch, true);
      lock.lock();
      if (--batch->active == 0) done_.notify_all();
    }
  }

  std::mutex mutex_;
  std::condition_variable wake_, done_;
  std::vector<Batch*> batches_;
  std::atomic<int> urgent_{0};
  int size_ = 1;
};

}  // namespace

thread_local int renderPriority = 0;

UrgentWork::UrgentWork() { urgentCount++; }
UrgentWork::~UrgentWork() {
  {
    std::lock_guard<std::mutex> lock(urgentMutex);
    urgentCount--;
  }
  urgentDone.notify_all();
}

void parallelRows(int rows, const std::function<void(int, int)>& fn) {
  // Never destroyed: threads may still wait on it while the process exits.
  static Pool* pool = new Pool();
  pool->run(rows, fn);
}

}  // namespace flux
