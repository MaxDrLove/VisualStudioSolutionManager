var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.MapGet("/", () => "Showcase");
app.MapGet("/add/{left:int}/{right:int}", (int left, int right) => Results.Ok(new { sum = (long)left + right }));
app.MapPost("/echo", (Message message) => message with { Text = message.Text.ToUpperInvariant() });

app.Run();

record Message(string Text);
