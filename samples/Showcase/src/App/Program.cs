using Contoso.Showcase;
using Contoso.Showcase.Common;
using Contoso.Showcase.Données;
using Contoso.Showcase.FSharp;
using Contoso.Showcase.VisualBasic;

// One program using a multi-targeted C# library, a Visual Basic library, an F# library and a shared project.
var name = Guard.NotNull(args.Length > 0 ? args[0] : Environment.GetEnvironmentVariable("SHOWCASE_NAME") ?? "Showcase");
Console.WriteLine(Calculator.Greeting(name));
Console.WriteLine($"Add: {Calculator.Add(2, 3)}");
Console.WriteLine($"Clamp: {Ranges.Clamp(42, 0, 10)}");
Console.WriteLine($"Grade: {Formatting.Grade(93)} ({Formatting.Percent(0.875)})");
Console.WriteLine($"Median: {Statistics.medianOrNaN([3.0, 1.0, 2.0])}");
Console.WriteLine($"Area: {Statistics.area(Shape.NewRectangle(2.0, 3.0))}");

var model = new Modèle("Seven", 7);
Console.WriteLine($"Record: {model.Nom} = {model.Valeur}, equal: {model == new Modèle("Seven", 7)}");

var settings = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
Console.WriteLine($"Settings: {(File.Exists(settings) ? "copied" : "missing")}");
Console.WriteLine($"Environment: {Environment.GetEnvironmentVariable("DOTNET_ENVIRONMENT") ?? "Production"}");
