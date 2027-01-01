#include <engine.h>

// Excluded from the Release build (<ExcludedFromBuild Condition="'$(Configuration)'=='Release'"> in Engine.vcxproj):
// compiling it in Release is an error.
#ifdef NDEBUG
#error experimental.cpp must not be compiled in Release.
#endif

namespace showcase {

bool experimental() noexcept
{
    return true;
}

}  // namespace showcase
