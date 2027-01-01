#include <engine.h>

#include <array>
#include <cstdio>

int main()
{
    constexpr std::array<float, 7> a{1, 2, 3, 4, 5, 6, 7};
    constexpr std::array<float, 7> b{7, 6, 5, 4, 3, 2, 1};
    const auto name = showcase::name();
    const auto dot = showcase::dot(a, b);
    std::printf("%.*s %d\n", static_cast<int>(name.size()), name.data(), showcase::version());
    std::printf("dot = %g\n", dot);
    std::printf("experimental = %s\n", showcase::experimental() ? "yes" : "no");
    return dot == 84.0f ? 0 : 1;
}
