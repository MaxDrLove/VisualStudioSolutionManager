// Found through the include folder of the property sheet (native\Native.props), not a relative path.
#include <engine.h>

#include "simd/vector_math.h"

namespace showcase {

float dot(std::span<const float> a, std::span<const float> b) noexcept
{
    return simd::dot(a.data(), b.data(), a.size() < b.size() ? a.size() : b.size());
}

std::string_view name() noexcept
{
    return "Showcase Engine";
}

#ifdef NDEBUG
// Release: experimental.cpp, which defines it in Debug, is excluded from the build.
bool experimental() noexcept
{
    return false;
}
#endif

}  // namespace showcase
