using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using MsDiagnostics;

// .NET helper actions of the "diagnostics" feature area (src/features/diagnostics.ts). See core/Features.cs.
// Project Load Diagnostics, MSBuild Structured Log Viewer, Design-Time Build Inspector and Project Compatibility Checker.
class DiagnosticsFeatures : Feature
{
    static readonly HashSet<string> Log = ["binlogOpen", "binlogChildren", "binlogNode", "binlogSearch"];

    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>(
    [
        "loadDiagnostics", "diagnosticEnvironment", "designTimeEvaluate", "designTimeBuild", "compatibilityFacts", "compatibilityFix",
        "projectTargets", "writeDump", .. Log
    ]);

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>(
    [
        "loadDiagnostics", "diagnosticEnvironment", "designTimeEvaluate", "designTimeBuild", "compatibilityFacts", "projectTargets", "writeDump", .. Log
    ]);

    // Binary logs are standalone files: they are read without the solution. Dumps of native processes too.
    public override IReadOnlySet<string> Global { get; } = new HashSet<string>([.. Log, "writeDump"]);

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        if (Log.Contains(request.Action)) return await Binlog(request);
        if (request.Action == "writeDump") return WriteDump(request);
        if (solution == null) throw new InvalidOperationException(request.Action);
        return request.Action switch
        {
            "loadDiagnostics" => await LoadDiagnostics.Project(solution, request),
            "diagnosticEnvironment" => await LoadDiagnostics.Environment(solution),
            // Qualified: the analysis area's global DesignTime class (compiler command lines) hides the imported one.
            "designTimeEvaluate" => await MsDiagnostics.DesignTime.Evaluate(solution, request),
            "designTimeBuild" => await MsDiagnostics.DesignTime.Build(solution, request),
            "compatibilityFacts" => await Compatibility.Facts(solution, request),
            "compatibilityFix" => await Compatibility.Fix(solution, request),
            "projectTargets" => await ProjectTargets(solution, request),
            _ => throw new NotSupportedException(request.Action)
        };
    }

    // Targets of a project in the active configuration and, for multi-targeted projects, the framework "framework".
    static async Task<object> ProjectTargets(Solution solution, Request request)
    {
        var entry = solution.Project(request.Project);
        var file = solution.FullPath(entry);
        if (!File.Exists(file) || !Solution.Supported(file) || global::Evaluation.LanguageOf(file) == "shared")
            throw new InvalidDataException(L.T("The project \"{0}\" is not an MSBuild project.", file));
        var framework = request.OptionalText("framework") is { Length: > 0 } selected ? selected : null;
        return await Inspector.TargetNames(file, global::Evaluation.Globals(solution, entry, framework));
    }

    static async Task<object> Binlog(Request request)
    {
        var path = Path.GetFullPath(request.Text("file"));
        var model = await BinaryLog.Open(path);
        int Number(string name, int fallback) => request.Data?[name] is { } node && node.GetValueKind() == System.Text.Json.JsonValueKind.Number
            ? node.GetValue<int>() : fallback;
        return request.Action switch
        {
            "binlogOpen" => new { summary = BinaryLog.Summary(model), root = BinaryLog.Children(model, 0, 0, Number("take", 500), null) },
            "binlogChildren" => BinaryLog.Children(model, Number("id", 0), Number("skip", 0), Number("take", 500),
                request.Data?["until"] is { } until && until.GetValueKind() == System.Text.Json.JsonValueKind.Number ? until.GetValue<int>() : null),
            "binlogNode" => BinaryLog.Node(model, Number("id", 0)),
            "binlogSearch" => BinaryLog.Search(model, request.OptionalText("text") ?? "", Number("limit", 500)),
            _ => throw new NotSupportedException(request.Action)
        };
    }

    // Dump of any process (Windows; Create Dump File for native processes): MiniDumpWriteDump with the MINIDUMP_TYPE
    // flags chosen by the extension (src/core/Minidump.ts nativeDumpFlags). A failed dump leaves no file.
    static object WriteDump(Request request)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException(L.T("Dumps of native processes can be written on Windows only."));
        var pid = request.Field<int>("pid");
        var file = Path.GetFullPath(request.Text("file"));
        var flags = request.Field<uint>("flags");
        // PROCESS_QUERY_INFORMATION | PROCESS_VM_READ | PROCESS_DUP_HANDLE (handle data).
        using var process = OpenProcess(0x0400 | 0x0010 | 0x0040, false, (uint)pid);
        if (process.IsInvalid) throw new InvalidOperationException(L.T("Process {0} cannot be opened: {1}", pid, new Win32Exception(Marshal.GetLastWin32Error()).Message));
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var error = 0;
        using (var stream = new FileStream(file, FileMode.Create, FileAccess.ReadWrite, FileShare.None))
        {
            if (!MiniDumpWriteDump(process, (uint)pid, stream.SafeFileHandle, flags, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero))
                error = Marshal.GetLastWin32Error();
        }
        if (error != 0)
        {
            File.Delete(file);
            throw new InvalidOperationException(L.T("The dump of process {0} could not be written: {1}", pid, new Win32Exception(error).Message));
        }
        return new { file, size = new FileInfo(file).Length };
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("dbghelp.dll", SetLastError = true)]
    static extern bool MiniDumpWriteDump(SafeProcessHandle process, uint processId, SafeFileHandle file, uint type, IntPtr exception, IntPtr userStream, IntPtr callback);
}
