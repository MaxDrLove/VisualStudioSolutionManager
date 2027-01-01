#pragma once

#include <span>
#include <string_view>

namespace showcase {

// SHOWCASE_VERSION is a preprocessor definition of the property sheet native\Native.props.
constexpr int version() noexcept { return SHOWCASE_VERSION; }

// Dot product of the common length of two vectors (SSE on x86 and x64, NEON on ARM64).
float dot(std::span<const float> a, std::span<const float> b) noexcept;

// true in Debug only: experimental.cpp is excluded from the Release build (ExcludedFromBuild).
bool experimental() noexcept;

std::string_view name() noexcept;

}  // namespace showcase
