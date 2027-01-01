namespace Contoso.Showcase.Tests;

[TestClass]
public sealed class CalculatorTests
{
    [TestMethod]
    [DataRow(2, 3, 5)]
    [DataRow(-4, 4, 0)]
    public void Add(int left, int right, int expected) => Assert.AreEqual(expected, Calculator.Add(left, right));

    [TestMethod]
    public void AddOverflows() => Assert.ThrowsException<OverflowException>(() => Calculator.Add(int.MaxValue, 1));

    // Calculator.Sum is internal: visible through <InternalsVisibleTo Include="Core.Tests" /> of Core.csproj.
    [TestMethod]
    public void SumDoesNotOverflow() => Assert.AreEqual(2L * int.MaxValue, Calculator.Sum([int.MaxValue, int.MaxValue]));

    [TestMethod]
    public void AverageOfNothingThrows() => Assert.ThrowsException<ArgumentException>(() => Calculator.Average([]));

    [TestMethod]
    public void Clamp() => Assert.AreEqual(10, Ranges.Clamp(42, 0, 10));

    [TestMethod]
    public void Greeting() => Assert.AreEqual("Hello, Ada!", Calculator.Greeting("Ada"));
}
