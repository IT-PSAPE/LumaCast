// How threads share the cores between urgent and patient work.
#pragma once

namespace flux {

// How urgent the work of this thread is; rows of urgent work are done first.
extern thread_local int renderPriority;

// While one of these exists, less urgent work pauses between bands of rows.
struct UrgentWork {
  UrgentWork();
  ~UrgentWork();
};

}  // namespace flux
