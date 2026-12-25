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

// For work done under a lock that urgent work may wait for: while one of these
// exists, this thread gives way to nobody.
struct Hurry {
  const int was = renderPriority;
  Hurry() { renderPriority = 2; }
  ~Hurry() { renderPriority = was; }
};

}  // namespace flux
