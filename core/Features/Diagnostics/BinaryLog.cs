using System.Collections;
using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using Microsoft.Build.Framework;

namespace DrLoveDiagnostics;

// MSBuild structured log (.binlog) model: the events replayed with MSBuild's own BinaryLogReplayEventSource become a
// tree Build > Project > Target > Task > messages. Logs are parsed once and cached; pages request children by id.
sealed class LogNode
{
    public int Id;
    public int Parent = -1;
    // build, folder, project, target, task, message, command, import, skipped, error, warning, parameter, item, metadata, evaluation
    public string Kind = "message";
    public string Text = "";
    // Full message (when longer than the text) or secondary text (target file, project configuration).
    public string? Detail;
    public DateTime Start, End;
    public string? File;
    public int Line, Column;
    public List<int>? Children;
    public bool Failed;
    public string? Code;
    // Copies listed in the Errors and Warnings folders point to the original node.
    public int Link = -1;
    public int Evaluation = -1;
    public int Errors, Warnings;
}

record LogItem(string Type, string Include, KeyValuePair<string, string>[] Metadata);

sealed class LogEvaluation
{
    public int Node = -1;
    public string File = "";
    public List<KeyValuePair<string, string>> Globals = [];
    public List<KeyValuePair<string, string>> Properties = [];
    public List<LogItem> Items = [];
}

sealed class LogModel
{
    public string Path = "";
    public DateTime Stamp;
    public long Size;
    public readonly List<LogNode> Nodes = [];
    public readonly Dictionary<int, LogEvaluation> Evaluations = [];
    public readonly Dictionary<int, List<KeyValuePair<string, string>>> ProjectGlobals = [];
    // Target results (items) when the log recorded them (MSBUILDTARGETOUTPUTLOGGING, design-time builds).
    public readonly Dictionary<int, List<LogItem>> TargetOutputs = [];
    public List<KeyValuePair<string, string>> Environment = [];
    public bool? Succeeded;
    public int ErrorCount, WarningCount, ProjectCount, TargetCount, TaskCount;
    public int EvaluationFolder = -1, ErrorsFolder = -1, WarningsFolder = -1;
    public string? Problem;

    public LogNode Root => Nodes[0];

    public LogNode Add(int parent, string kind, string text)
    {
        var node = new LogNode { Id = Nodes.Count, Parent = parent, Kind = kind, Text = text };
        Nodes.Add(node);
        if (parent >= 0) (Nodes[parent].Children ??= []).Add(node.Id);
        return node;
    }

    // Ancestors from the root (excluded) to the node (included).
    public List<LogNode> PathTo(int id)
    {
        var path = new List<LogNode>();
        for (var node = Nodes[id]; node.Id != 0; node = Nodes[node.Parent]) path.Insert(0, node);
        return path;
    }
}

static class BinaryLog
{
    static readonly ConcurrentDictionary<string, Lazy<Task<LogModel>>> cache = new(StringComparer.OrdinalIgnoreCase);
    static readonly ConcurrentQueue<string> order = new();
    const int CacheSize = 4;
    const int TextLimit = 400;

    // Parsed log of `path`, from the cache when the file did not change (timestamp and size).
    public static Task<LogModel> Open(string path)
    {
        var info = new FileInfo(path);
        if (!info.Exists) throw new FileNotFoundException(L.T("The file \"{0}\" cannot be found.", path));
        var key = $"{info.FullName}|{info.LastWriteTimeUtc.Ticks}|{info.Length}";
        var entry = cache.GetOrAdd(key, _ =>
        {
            order.Enqueue(key);
            return new Lazy<Task<LogModel>>(() => Task.Run(() => Read(info.FullName, info.LastWriteTimeUtc, info.Length)));
        });
        while (order.Count > CacheSize && order.TryDequeue(out var old)) cache.TryRemove(old, out _);
        return Remove(key, entry.Value);
    }

    // Failed parses are not cached, so the log can be read again once fixed or completed.
    static async Task<LogModel> Remove(string key, Task<LogModel> task)
    {
        try { return await task; }
        catch { cache.TryRemove(key, out _); throw; }
    }

    static LogModel Read(string path, DateTime stamp, long size)
    {
        if (!Locator.Ready()) throw new InvalidOperationException(L.T("Reading binary logs requires the .NET SDK (MSBuild)."));
        var model = new LogModel { Path = path, Stamp = stamp, Size = size };
        Replay(model, path);
        return model;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Replay(LogModel model, string path)
    {
        var builder = new LogBuilder(model);
        var source = new Microsoft.Build.Logging.BinaryLogReplayEventSource();
        // Newer MSBuild versions write records this reader skips instead of failing (MSBuild 17.9+).
        source.GetType().GetProperty("AllowForwardCompatibility")?.SetValue(source, true);
        source.AnyEventRaised += (_, e) => builder.Add(e);
        try { source.Replay(path, CancellationToken.None); }
        catch (Exception error) when (model.Nodes.Count > 1 && error is not OutOfMemoryException)
        {
            // Truncated logs (build still running or killed): keep what was read.
            model.Problem = error.Message;
        }
        builder.Finish();
    }

    public static string Shorten(string? text, out string? detail)
    {
        detail = null;
        if (string.IsNullOrEmpty(text)) return "";
        var line = text.IndexOfAny(['\r', '\n']);
        var first = line >= 0 ? text[..line] : text;
        if (first.Length > TextLimit) first = first[..TextLimit] + "…";
        if (first.Length != text.Length) detail = text;
        return first;
    }

    // ----- Requests of the viewer -----

    public static object Describe(LogModel model, LogNode node) => new
    {
        id = node.Id, kind = node.Kind, text = node.Text,
        detail = node.Detail is { Length: <= 300 } detail && node.Kind is "project" or "target" or "evaluation" or "task" ? detail : null,
        more = node.Detail is { Length: > 0 } && node.Kind is not ("project" or "target" or "evaluation" or "task"),
        duration = node.End > node.Start ? (node.End - node.Start).TotalMilliseconds : (double?)null,
        file = node.File, line = node.Line, column = node.Column,
        count = node.Children?.Count ?? 0, failed = node.Failed, code = node.Code, link = node.Link,
        errors = node.Errors, warnings = node.Warnings
    };

    public static object Summary(LogModel model) => new
    {
        path = model.Path, size = model.Size, succeeded = model.Succeeded, errors = model.ErrorCount, warnings = model.WarningCount,
        projects = model.ProjectCount, targets = model.TargetCount, tasks = model.TaskCount, nodes = model.Nodes.Count,
        start = model.Root.Start == default ? (DateTime?)null : model.Root.Start,
        duration = model.Root.End > model.Root.Start ? (model.Root.End - model.Root.Start).TotalMilliseconds : (double?)null,
        evaluations = model.Evaluations.Count, problem = model.Problem,
        errorsFolder = model.ErrorsFolder, warningsFolder = model.WarningsFolder, evaluationFolder = model.EvaluationFolder
    };

    // A page of the children of `id`; `until` extends the page so that this child is included (reveal in tree).
    public static object Children(LogModel model, int id, int skip, int take, int? until)
    {
        if (id < 0 || id >= model.Nodes.Count) throw new InvalidDataException(L.T("The log node {0} does not exist.", id));
        var children = model.Nodes[id].Children ?? [];
        skip = Math.Clamp(skip, 0, children.Count);
        take = Math.Clamp(take, 1, 5000);
        if (until is int wanted && children.IndexOf(wanted) is var index && index >= skip) take = Math.Max(take, index - skip + 1);
        return new
        {
            id, total = children.Count, skip,
            children = children.Skip(skip).Take(take).Select(child => Describe(model, model.Nodes[child])).ToList()
        };
    }

    static readonly ConcurrentDictionary<string, Dictionary<string, int>> targetLines = new(StringComparer.OrdinalIgnoreCase);

    // Line of <Target Name="name"> in `file`, to navigate to target definitions (the events carry the file only).
    public static int TargetLine(string? file, string name)
    {
        if (file == null || !File.Exists(file)) return 0;
        var lines = targetLines.GetOrAdd(file, path =>
        {
            var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var number = 0;
                foreach (var line in File.ReadLines(path))
                {
                    number++;
                    var at = line.IndexOf("<Target ", StringComparison.Ordinal);
                    if (at < 0) continue;
                    var nameAt = line.IndexOf("Name=\"", at, StringComparison.Ordinal);
                    if (nameAt < 0) continue;
                    var end = line.IndexOf('"', nameAt + 6);
                    if (end > nameAt) result.TryAdd(line[(nameAt + 6)..end].Trim(), number);
                }
            }
            catch (IOException) { }
            return result;
        });
        return lines.GetValueOrDefault(name);
    }

    public static object Node(LogModel model, int id)
    {
        if (id < 0 || id >= model.Nodes.Count) throw new InvalidDataException(L.T("The log node {0} does not exist.", id));
        var node = model.Nodes[id];
        var original = node.Link >= 0 ? model.Nodes[node.Link] : node;
        LogEvaluation? evaluation = original.Evaluation >= 0 ? model.Evaluations.GetValueOrDefault(original.Evaluation) : null;
        var line = original.Line;
        if (original.Kind == "target" && line == 0) line = TargetLine(original.File, original.Text);
        var items = evaluation?.Items.Take(20000).GroupBy(i => i.Type, StringComparer.OrdinalIgnoreCase).OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase)
            .Select(g => new { type = g.Key, items = g.Select(i => new { include = i.Include, metadata = i.Metadata.Select(m => new[] { m.Key, m.Value }) }) });
        return new
        {
            node = Describe(model, original),
            message = original.Detail ?? original.Text,
            line,
            path = model.PathTo(original.Id).Select(n => new { id = n.Id, kind = n.Kind, text = n.Text }),
            globals = (model.ProjectGlobals.GetValueOrDefault(original.Id) ?? evaluation?.Globals)?.Select(p => new[] { p.Key, p.Value }),
            evaluationFile = evaluation?.File,
            properties = evaluation?.Properties.Select(p => new[] { p.Key, p.Value }),
            items,
            outputs = model.TargetOutputs.GetValueOrDefault(original.Id)?.Select(i => new { include = i.Include, metadata = i.Metadata.Select(m => new[] { m.Key, m.Value }) }),
            environment = original.Id == 0 ? model.Environment.Select(p => new[] { p.Key, p.Value }) : null
        };
    }

    public static object Search(LogModel model, string text, int limit)
    {
        var results = new List<object>();
        var total = 0;
        if (text.Trim().Length == 0) return new { results, total };
        var query = text.Trim();
        foreach (var node in model.Nodes)
        {
            if (node.Link >= 0 || node.Id == 0 || node.Kind == "folder") continue;
            if (!node.Text.Contains(query, StringComparison.OrdinalIgnoreCase) && node.Detail?.Contains(query, StringComparison.OrdinalIgnoreCase) != true &&
                node.Code?.Equals(query, StringComparison.OrdinalIgnoreCase) != true) continue;
            total++;
            if (results.Count >= limit) continue;
            var context = model.PathTo(node.Id).Where(n => n.Id != node.Id && n.Kind is "project" or "target" or "task" or "evaluation").Select(n => n.Text);
            results.Add(new { id = node.Id, kind = node.Kind, text = node.Text, context = string.Join(" › ", context), failed = node.Failed });
        }
        return new { results, total };
    }
}

// Builds the tree from the replayed events, in order.
sealed class LogBuilder(LogModel model)
{
    readonly Dictionary<int, int> projects = [];
    readonly Dictionary<(int, int), int> targets = [];
    readonly Dictionary<(int, int), int> tasks = [];
    readonly List<int> errors = [], warnings = [];

    public void Add(BuildEventArgs e)
    {
        if (model.Nodes.Count == 0) model.Add(-1, "build", "Build");
        switch (e)
        {
            case BuildStartedEventArgs started:
                model.Root.Start = started.Timestamp;
                if (started.BuildEnvironment != null) model.Environment = started.BuildEnvironment.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase).ToList();
                Message(0, "message", started.Message);
                break;
            case BuildFinishedEventArgs finished:
                model.Root.End = finished.Timestamp;
                model.Succeeded = finished.Succeeded;
                model.Root.Failed = !finished.Succeeded;
                Message(0, "message", finished.Message);
                break;
            case ProjectEvaluationStartedEventArgs evaluationStarted:
            {
                var id = evaluationStarted.BuildEventContext?.EvaluationId ?? BuildEventContext.InvalidEvaluationId;
                if (model.EvaluationFolder < 0) model.EvaluationFolder = model.Add(-1, "folder", L.T("Evaluation")).Id;
                var node = model.Add(model.EvaluationFolder, "evaluation", Path.GetFileName(evaluationStarted.ProjectFile ?? ""));
                node.Start = evaluationStarted.Timestamp;
                node.File = evaluationStarted.ProjectFile;
                node.Evaluation = id;
                model.Evaluations[id] = new LogEvaluation { Node = node.Id, File = evaluationStarted.ProjectFile ?? "" };
                break;
            }
            case ProjectEvaluationFinishedEventArgs evaluationFinished:
                Evaluated(evaluationFinished);
                break;
            case ProjectStartedEventArgs projectStarted:
                ProjectStarted(projectStarted);
                break;
            case ProjectFinishedEventArgs projectFinished:
                if (projectFinished.BuildEventContext is { } finishedContext && projects.TryGetValue(finishedContext.ProjectContextId, out var finishedId))
                {
                    model.Nodes[finishedId].End = projectFinished.Timestamp;
                    model.Nodes[finishedId].Failed = !projectFinished.Succeeded;
                }
                break;
            case TargetStartedEventArgs targetStarted:
            {
                var context = targetStarted.BuildEventContext;
                var parent = context != null && projects.TryGetValue(context.ProjectContextId, out var owner) ? owner : 0;
                var node = model.Add(parent, "target", targetStarted.TargetName ?? "");
                node.Start = targetStarted.Timestamp;
                node.File = targetStarted.TargetFile;
                node.Detail = targetStarted.TargetFile == null ? null : Path.GetFileName(targetStarted.TargetFile);
                if (context != null) targets[(context.ProjectContextId, context.TargetId)] = node.Id;
                model.TargetCount++;
                break;
            }
            case TargetFinishedEventArgs targetFinished:
            {
                var context = targetFinished.BuildEventContext;
                if (context != null && targets.TryGetValue((context.ProjectContextId, context.TargetId), out var id))
                {
                    var node = model.Nodes[id];
                    node.End = targetFinished.Timestamp;
                    node.Failed = !targetFinished.Succeeded;
                    if (targetFinished.TargetOutputs is IEnumerable outputs) model.TargetOutputs[id] = Items(null, outputs, 2000);
                }
                break;
            }
            case TaskStartedEventArgs taskStarted:
            {
                var context = taskStarted.BuildEventContext;
                var parent = context != null && targets.TryGetValue((context.ProjectContextId, context.TargetId), out var owner) ? owner
                    : context != null && projects.TryGetValue(context.ProjectContextId, out var project) ? project : 0;
                var node = model.Add(parent, "task", taskStarted.TaskName ?? "");
                node.Start = taskStarted.Timestamp;
                node.File = taskStarted.TaskFile;
                node.Line = taskStarted.LineNumber;
                node.Column = taskStarted.ColumnNumber;
                if (context != null) tasks[(context.ProjectContextId, context.TaskId)] = node.Id;
                model.TaskCount++;
                break;
            }
            case TaskFinishedEventArgs taskFinished:
            {
                var context = taskFinished.BuildEventContext;
                if (context != null && tasks.TryGetValue((context.ProjectContextId, context.TaskId), out var id))
                {
                    model.Nodes[id].End = taskFinished.Timestamp;
                    model.Nodes[id].Failed = !taskFinished.Succeeded;
                }
                break;
            }
            case BuildErrorEventArgs error:
                Problem("error", error.BuildEventContext, error.Code, error.Message, error.File, error.ProjectFile, error.LineNumber, error.ColumnNumber);
                break;
            case BuildWarningEventArgs warning:
                Problem("warning", warning.BuildEventContext, warning.Code, warning.Message, warning.File, warning.ProjectFile, warning.LineNumber, warning.ColumnNumber);
                break;
            case TaskParameterEventArgs parameter:
                Parameter(parameter);
                break;
            case TaskCommandLineEventArgs commandLine:
                Message(ContextId(commandLine.BuildEventContext), "command", commandLine.CommandLine ?? commandLine.Message);
                break;
            case ProjectImportedEventArgs imported:
            {
                var node = Message(ContextId(imported.BuildEventContext), "import", imported.Message);
                if (node != null)
                {
                    node.File = imported.ImportIgnored ? imported.ProjectFile : imported.ImportedProjectFile ?? imported.ProjectFile;
                    node.Line = imported.ImportIgnored ? imported.LineNumber : 0;
                    if (imported.ImportIgnored) node.Kind = "message";
                }
                break;
            }
            case TargetSkippedEventArgs skipped:
                Message(ContextId(skipped.BuildEventContext), "skipped", skipped.Message);
                break;
            case BuildMessageEventArgs message:
            {
                var node = Message(ContextId(message.BuildEventContext), "message", message.Message);
                if (node != null && message.File is { Length: > 0 } file && message.LineNumber > 0)
                {
                    node.File = Rooted(file, message.ProjectFile);
                    node.Line = message.LineNumber;
                    node.Column = message.ColumnNumber;
                }
                break;
            }
            default:
                if (e.Message is { Length: > 0 }) Message(ContextId(e.BuildEventContext), "message", e.Message);
                break;
        }
    }

    static string Rooted(string file, string? project)
    {
        if (Path.IsPathRooted(file) || string.IsNullOrEmpty(project)) return file;
        try { return Path.GetFullPath(Path.Combine(Path.GetDirectoryName(project)!, file)); }
        catch (Exception) { return file; }
    }

    // Deepest known node of an event context: task, target, project, evaluation or the build.
    int ContextId(BuildEventContext? context)
    {
        if (context == null) return 0;
        if (context.TaskId != BuildEventContext.InvalidTaskId && tasks.TryGetValue((context.ProjectContextId, context.TaskId), out var task)) return task;
        if (context.TargetId != BuildEventContext.InvalidTargetId && targets.TryGetValue((context.ProjectContextId, context.TargetId), out var target)) return target;
        if (context.ProjectContextId != BuildEventContext.InvalidProjectContextId && projects.TryGetValue(context.ProjectContextId, out var project)) return project;
        if (context.EvaluationId != BuildEventContext.InvalidEvaluationId && model.Evaluations.TryGetValue(context.EvaluationId, out var evaluation)) return evaluation.Node;
        return 0;
    }

    LogNode? Message(int parent, string kind, string? text)
    {
        if (string.IsNullOrEmpty(text)) return null;
        var node = model.Add(parent, kind, BinaryLog.Shorten(text, out var detail));
        node.Detail = detail;
        return node;
    }

    void Problem(string kind, BuildEventContext? context, string? code, string? message, string? file, string? project, int line, int column)
    {
        var parent = ContextId(context);
        var node = model.Add(parent, kind, BinaryLog.Shorten(string.IsNullOrEmpty(code) ? message : $"{code}: {message}", out var detail));
        node.Detail = detail;
        node.Code = code;
        node.File = string.IsNullOrEmpty(file) ? project : Rooted(file, project);
        node.Line = line;
        node.Column = column;
        node.Failed = kind == "error";
        (kind == "error" ? errors : warnings).Add(node.Id);
        if (kind == "error") model.ErrorCount++; else model.WarningCount++;
        for (var ancestor = parent; ancestor >= 0; ancestor = model.Nodes[ancestor].Parent)
        {
            if (kind == "error") model.Nodes[ancestor].Errors++; else model.Nodes[ancestor].Warnings++;
            if (ancestor == 0) break;
        }
    }

    static string Short(IDictionary<string, string>? globals, params string[] names) =>
        globals == null ? "" : string.Join(" · ", names.Select(n => globals.TryGetValue(n, out var v) ? v : null).Where(v => !string.IsNullOrEmpty(v)));

    void ProjectStarted(ProjectStartedEventArgs e)
    {
        var context = e.BuildEventContext;
        var parentContext = e.ParentProjectBuildEventContext;
        var parent = 0;
        if (parentContext != null && parentContext.ProjectContextId != BuildEventContext.InvalidProjectContextId)
        {
            if (tasks.TryGetValue((parentContext.ProjectContextId, parentContext.TaskId), out var task)) parent = task;
            else if (targets.TryGetValue((parentContext.ProjectContextId, parentContext.TargetId), out var target)) parent = target;
            else if (projects.TryGetValue(parentContext.ProjectContextId, out var project)) parent = project;
        }
        var globals = e.GlobalProperties;
        var configuration = globals != null && globals.TryGetValue("Configuration", out var c) ? c : null;
        var platform = globals != null && globals.TryGetValue("Platform", out var p) ? p : null;
        var parts = new List<string>();
        if (globals != null && globals.TryGetValue("TargetFramework", out var framework) && framework.Length > 0) parts.Add(framework);
        if (configuration != null) parts.Add(platform == null ? configuration : $"{configuration}|{platform}");
        if (e.TargetNames is { Length: > 0 } names) parts.Add(names);
        var node = model.Add(parent, "project", Path.GetFileName(e.ProjectFile ?? ""));
        node.Start = e.Timestamp;
        node.File = e.ProjectFile;
        node.Detail = string.Join(" · ", parts);
        node.Evaluation = context?.EvaluationId ?? BuildEventContext.InvalidEvaluationId;
        if (globals != null) model.ProjectGlobals[node.Id] = globals.OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase).ToList();
        if (context != null) projects[context.ProjectContextId] = node.Id;
        model.ProjectCount++;
        // Logs without evaluation events carry the properties and items on ProjectStarted.
        if (node.Evaluation == BuildEventContext.InvalidEvaluationId && e.Properties != null)
        {
            var id = -1000 - node.Id;
            var record = new LogEvaluation { Node = node.Id, File = e.ProjectFile ?? "" };
            record.Properties = Pairs(e.Properties);
            if (e.Items != null) record.Items = Items(null, e.Items, 20000);
            model.Evaluations[id] = record;
            node.Evaluation = id;
        }
    }

    void Evaluated(ProjectEvaluationFinishedEventArgs e)
    {
        var id = e.BuildEventContext?.EvaluationId ?? BuildEventContext.InvalidEvaluationId;
        if (!model.Evaluations.TryGetValue(id, out var record))
        {
            if (model.EvaluationFolder < 0) model.EvaluationFolder = model.Add(-1, "folder", L.T("Evaluation")).Id;
            var created = model.Add(model.EvaluationFolder, "evaluation", Path.GetFileName(e.ProjectFile ?? ""));
            created.Evaluation = id;
            created.File = e.ProjectFile;
            created.Start = e.Timestamp;
            model.Evaluations[id] = record = new LogEvaluation { Node = created.Id, File = e.ProjectFile ?? "" };
        }
        var node = model.Nodes[record.Node];
        node.End = e.Timestamp;
        if (e.GlobalProperties != null)
        {
            var globals = Pairs(e.GlobalProperties);
            record.Globals = globals.OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase).ToList();
            var lookup = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var (key, value) in globals) lookup[key] = value;
            node.Detail = Short(lookup, "TargetFramework", "Configuration", "Platform");
        }
        if (e.Properties != null) record.Properties = Pairs(e.Properties);
        if (e.Items != null) record.Items = Items(null, e.Items, 20000);
    }

    static List<KeyValuePair<string, string>> Pairs(IEnumerable values)
    {
        var result = new List<KeyValuePair<string, string>>();
        foreach (var entry in values)
        {
            switch (entry)
            {
                case DictionaryEntry pair: result.Add(new(pair.Key?.ToString() ?? "", pair.Value?.ToString() ?? "")); break;
                case KeyValuePair<string, string> pair: result.Add(pair); break;
                case KeyValuePair<string, object> pair: result.Add(new(pair.Key, pair.Value?.ToString() ?? "")); break;
            }
        }
        result.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Key, b.Key));
        return result;
    }

    static KeyValuePair<string, string>[] Metadata(ITaskItem item)
    {
        try
        {
            var values = item.CloneCustomMetadata();
            var result = new List<KeyValuePair<string, string>>(values.Count);
            foreach (DictionaryEntry entry in values) result.Add(new(entry.Key?.ToString() ?? "", entry.Value?.ToString() ?? ""));
            result.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Key, b.Key));
            return [.. result];
        }
        catch (Exception) { return []; }
    }

    // Items of evaluations (DictionaryEntry type => item) and of target outputs (items).
    static List<LogItem> Items(string? type, IEnumerable values, int limit)
    {
        var result = new List<LogItem>();
        foreach (var entry in values)
        {
            if (result.Count >= limit) break;
            switch (entry)
            {
                case DictionaryEntry { Value: ITaskItem item } pair: result.Add(new(pair.Key?.ToString() ?? "", item.ItemSpec, Metadata(item))); break;
                case KeyValuePair<string, ITaskItem> pair: result.Add(new(pair.Key, pair.Value.ItemSpec, Metadata(pair.Value))); break;
                case ITaskItem item: result.Add(new(type ?? "", item.ItemSpec, Metadata(item))); break;
                case string text: result.Add(new(type ?? "", text, [])); break;
            }
        }
        return result;
    }

    void Parameter(TaskParameterEventArgs e)
    {
        var parent = ContextId(e.BuildEventContext);
        var name = e.GetType().GetProperty("ParameterName")?.GetValue(e) as string;
        var label = e.Kind switch
        {
            TaskParameterMessageKind.TaskInput => L.T("Parameter {0}", name ?? e.ItemType),
            TaskParameterMessageKind.TaskOutput => L.T("Output {0}", name != null && name != e.ItemType ? name + " → " + e.ItemType : e.ItemType),
            TaskParameterMessageKind.AddItem => L.T("Add Item {0}", e.ItemType),
            TaskParameterMessageKind.RemoveItem => L.T("Remove Item {0}", e.ItemType),
            _ => null
        };
        if (label == null)
        {
            Message(parent, "message", e.Message);
            return;
        }
        var node = model.Add(parent, "parameter", label);
        if (e.Items == null) return;
        foreach (var value in e.Items)
        {
            if (value is ITaskItem item)
            {
                var child = model.Add(node.Id, "item", item.ItemSpec);
                foreach (var pair in Metadata(item)) model.Add(child.Id, "metadata", BinaryLog.Shorten($"{pair.Key} = {pair.Value}", out var detail)).Detail = detail;
            }
            else if (value != null) model.Add(node.Id, "item", BinaryLog.Shorten(value.ToString(), out var detail)).Detail = detail;
        }
    }

    // Folders: Errors and Warnings first (copies linked to the originals), the evaluations last.
    public void Finish()
    {
        if (model.Nodes.Count == 0) model.Add(-1, "build", "Build");
        var root = model.Root;
        var top = root.Children ?? [];
        var head = new List<int>();
        LogNode Folder(string text, List<int> list, string kind)
        {
            var folder = model.Add(-1, "folder", text);
            folder.Parent = 0;
            foreach (var id in list)
            {
                var original = model.Nodes[id];
                var copy = model.Add(folder.Id, kind, original.Text);
                copy.Link = id;
                copy.Code = original.Code;
                copy.File = original.File;
                copy.Line = original.Line;
                copy.Column = original.Column;
                copy.Failed = original.Failed;
                copy.Detail = original.Detail;
            }
            if (kind == "error") folder.Errors = list.Count; else folder.Warnings = list.Count;
            return folder;
        }
        if (errors.Count > 0) head.Add((model.ErrorsFolder = Folder(L.T("Errors"), errors, "error").Id));
        if (warnings.Count > 0) head.Add((model.WarningsFolder = Folder(L.T("Warnings"), warnings, "warning").Id));
        var children = new List<int>(head);
        children.AddRange(top);
        if (model.EvaluationFolder >= 0)
        {
            model.Nodes[model.EvaluationFolder].Parent = 0;
            children.Add(model.EvaluationFolder);
        }
        root.Children = children;
        if (root.End == default) root.End = model.Nodes.Where(n => n.End != default).Select(n => n.End).DefaultIfEmpty().Max();
        if (root.Start == default) root.Start = model.Nodes.Where(n => n.Start != default).Select(n => n.Start).DefaultIfEmpty().Min();
    }
}
