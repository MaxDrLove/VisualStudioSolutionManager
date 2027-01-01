namespace Contoso.Showcase;

/// <summary>Arithmetic used by every application of the solution.</summary>
public static class Calculator
{
    /// <summary>Sum of two numbers; throws <see cref="OverflowException"/> when it does not fit.</summary>
    public static int Add(int left, int right) => checked(left + right);

    /// <summary>Average of the values (the sum cannot overflow).</summary>
    public static double Average(IReadOnlyList<int> values) =>
        values.Count == 0 ? throw new ArgumentException(Strings.EmptySequence, nameof(values)) : Sum(values) / (double)values.Count;

    // Internal: tested through InternalsVisibleTo (Core.Tests).
    internal static long Sum(IReadOnlyList<int> values)
    {
        long sum = 0;
        foreach (var value in values) sum += value;
        return sum;
    }

    /// <summary>Greeting read from the resources (Strings.resx).</summary>
    public static string Greeting(string name) => string.Format(Strings.Greeting, name);
}
