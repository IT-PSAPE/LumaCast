// Runs work off the JavaScript thread, the most urgent first. One thread takes
// nothing but interactive work, so a slider never waits for a running export.
#pragma once
#include <functional>

namespace flux {

enum class Priority { Background = 0, Visible = 1, Interactive = 2 };
void schedule(Priority priority, std::function<void()> work);

}  // namespace flux
