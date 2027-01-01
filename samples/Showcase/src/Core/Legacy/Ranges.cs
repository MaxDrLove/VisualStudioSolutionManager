namespace Contoso.Showcase;

// Compiled for netstandard2.0 only (conditional item of Core.csproj): the same API as Modern\Ranges.cs.
public static class Ranges
{
    public static int Clamp(int value, int min, int max) => value < min ? min : value > max ? max : value;
}
