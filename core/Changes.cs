// File-system transaction: edits are staged first, then applied in order by Commit, which undoes the applied steps
// in reverse order if any step or the validation fails.
// Contents are checked before each replacement, including during rollback, so that a file changed by someone else
// in the meantime is never overwritten.
class Changes
{
    // Each step applies its change and returns the action that undoes it.
    readonly List<Func<Action>> steps = [];
    // Paths created by this transaction, to reject two steps creating the same target.
    readonly HashSet<string> targets = new(Solution.Paths);

    // Replaces the content of `file` (temporary file + File.Replace), provided it still holds `expected`. The file keeps its
    // attributes and identity; readers can find its name missing for an instant (the helper's reads try again).
    static void Write(string file, byte[] expected, byte[] replacement)
    {
        var temp = Path.Combine(Path.GetDirectoryName(file)!, Path.GetRandomFileName());
        var stream = new FileStream(temp, FileMode.CreateNew);
        try
        {
            using (stream) stream.Write(replacement);
            // Another process (the helper's own read requests, an antivirus, an indexer, a sync client) may hold the file
            // for a moment: sharing or lock violation (32, 33), or ERROR_UNABLE_TO_REMOVE_REPLACED (1175) when it gets in
            // the way while the original is removed. Both files then keep their names, so the replacement is retried;
            // the content is checked before every attempt so that a retry never overwrites a change made in the meantime.
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    if (new FileInfo(file).LinkTarget != null || !File.ReadAllBytes(file).SequenceEqual(expected))
                        throw new IOException(L.T("The file \"{0}\" is a link or was modified after it was read.", file));
                    File.Replace(temp, file, null);
                    break;
                }
                catch (IOException error) when (attempt < 30 && (error.HResult & 0xFFFF) is 32 or 33 or 1175)
                {
                    Thread.Sleep(100);
                }
            }
        }
        finally { File.Delete(temp); }
    }

    // New paths are checked when the step is staged so that a conflict fails before anything is written.
    void Reserve(string target)
    {
        if (Path.Exists(target) || !targets.Add(target)) throw new IOException(L.T("The destination \"{0}\" already exists.", target));
    }

    public bool Empty => steps.Count == 0;

    public void Replace(string file, byte[] before, byte[] after)
    {
        if (before.AsSpan().SequenceEqual(after)) return;
        steps.Add(() =>
        {
            Write(file, before, after);
            return () => Write(file, after, before);
        });
    }

    public void Create(string file, byte[] content)
    {
        Reserve(file);
        steps.Add(() =>
        {
            using (var stream = new FileStream(file, FileMode.CreateNew)) stream.Write(content);
            return () =>
            {
                if (!File.ReadAllBytes(file).SequenceEqual(content)) throw new IOException(L.T("The file \"{0}\" was modified after it was created.", file));
                File.Delete(file);
            };
        });
    }

    public void CreateDirectory(string directory)
    {
        if (Directory.Exists(directory)) return;
        Reserve(directory);
        steps.Add(() =>
        {
            Directory.CreateDirectory(directory);
            return () => Directory.Delete(directory);
        });
    }

    public void Copy(string from, string to)
    {
        Reserve(to);
        steps.Add(() =>
        {
            File.Copy(from, to);
            return () => File.Delete(to);
        });
    }

    public void Move(string from, string to)
    {
        Reserve(to);
        var directory = Directory.Exists(from);
        steps.Add(() =>
        {
            if (directory) Directory.Move(from, to);
            else File.Move(from, to);
            return () =>
            {
                if (directory) Directory.Move(to, from);
                else File.Move(to, from);
            };
        });
    }

    // Applies every step, then runs `validate` (typically an MSBuild re-evaluation). On failure, undoes the applied
    // steps and rethrows; undo failures are reported together with the original error.
    public async Task Commit(Func<Task>? validate = null)
    {
        var undo = new Stack<Action>();
        try
        {
            foreach (var step in steps) undo.Push(step());
            // The in-process MSBuild cache must reload the files written above.
            InProc.Invalidate();
            if (validate != null) await validate();
        }
        catch (Exception failure)
        {
            var errors = new List<Exception> { failure };
            foreach (var restore in undo)
            {
                try { restore(); }
                catch (IOException error) { errors.Add(error); }
                catch (UnauthorizedAccessException error) { errors.Add(error); }
            }
            InProc.Invalidate();
            if (errors.Count > 1) throw new AggregateException(L.T("The rollback was incomplete; some changes could not be undone."), errors);
            throw;
        }
    }
}
