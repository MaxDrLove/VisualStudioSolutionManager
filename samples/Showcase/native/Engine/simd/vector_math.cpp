#include "vector_math.h"

#if defined(_M_X64) || defined(_M_IX86)
#include <immintrin.h>
#elif defined(_M_ARM64)
#include <arm_neon.h>
#endif

namespace showcase::simd {

// Four lanes at a time with the instructions of the platform (x86, x64 or ARM64), then the remaining elements.
float dot(const float* a, const float* b, std::size_t count) noexcept
{
    std::size_t i = 0;
    float sum = 0.0f;
#if defined(_M_X64) || defined(_M_IX86)
    __m128 lanes = _mm_setzero_ps();
    for (; i + 4 <= count; i += 4)
        lanes = _mm_add_ps(lanes, _mm_mul_ps(_mm_loadu_ps(a + i), _mm_loadu_ps(b + i)));
    alignas(16) float partial[4];
    _mm_store_ps(partial, lanes);
    sum = partial[0] + partial[1] + partial[2] + partial[3];
#elif defined(_M_ARM64)
    float32x4_t lanes = vdupq_n_f32(0.0f);
    for (; i + 4 <= count; i += 4)
        lanes = vmlaq_f32(lanes, vld1q_f32(a + i), vld1q_f32(b + i));
    sum = vaddvq_f32(lanes);
#endif
    for (; i < count; ++i)
        sum += a[i] * b[i];
    return sum;
}

}  // namespace showcase::simd
