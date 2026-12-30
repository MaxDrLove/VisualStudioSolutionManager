using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

/// <summary>
/// Translates the user-facing messages of the helper. Messages are written in English and are also the keys of the
/// extension's l10n/bundle.l10n.json; the extension passes the bundle VS Code selected for its display language in
/// the DRLOVE_L10N environment variable. Without it (English, tests), messages are returned unchanged.
/// </summary>
static class L
{
    static readonly Dictionary<string, string> Bundle = Load();

    static Dictionary<string, string> Load()
    {
        var file = Environment.GetEnvironmentVariable("DRLOVE_L10N");
        if (string.IsNullOrEmpty(file) || !File.Exists(file)) return new();
        try
        {
            var options = new JsonSerializerOptions { ReadCommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true };
            return JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(file), options) ?? new();
        }
        catch (Exception)
        {
            // A damaged bundle must never break the helper: fall back to English.
            return new();
        }
    }

    /// <summary>
    /// Translates <paramref name="message"/> (a literal English string, so that `npm run l10n` can extract it)
    /// and replaces {0}, {1}... with the arguments, which are not translated.
    /// </summary>
    public static string T(string message, params object?[] args)
    {
        var template = Bundle.TryGetValue(message, out var translated) ? translated : message;
        return Regex.Replace(template, @"\{(\d+)\}", match =>
        {
            var index = int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
            return index < args.Length && args[index] is { } value ? Convert.ToString(value, CultureInfo.InvariantCulture) ?? "" : match.Value;
        });
    }
}
