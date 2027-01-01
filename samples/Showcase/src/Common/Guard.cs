using System.Runtime.CompilerServices;

namespace Contoso.Showcase.Common;

// Shared project: compiled into each project that imports Common.projitems (App), not into an assembly of its own.
internal static class Guard
{
    public static T NotNull<T>(T? value, [CallerArgumentExpression(nameof(value))] string? expression = null) where T : class =>
        value ?? throw new ArgumentNullException(expression);
}
