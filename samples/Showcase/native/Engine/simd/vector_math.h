#pragma once

#include <cstddef>

namespace showcase::simd {

float dot(const float* a, const float* b, std::size_t count) noexcept;

}  // namespace showcase::simd
