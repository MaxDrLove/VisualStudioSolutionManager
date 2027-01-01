namespace Contoso.Showcase;

// Compiled for the modern framework only (conditional item of Core.csproj): Math.Clamp is not in netstandard2.0.
public static class Ranges
{
    public static int Clamp(int value, int min, int max) => Math.Clamp(value, min, max);
}
