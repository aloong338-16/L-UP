using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

internal static class WindowsJobLauncher
{
    // Use the same name across install paths and sessions. Never join an existing job.
    private const string JobName = @"Global\L-UP.C.Wasm.Worker";
    private const uint LimitsClass = 9;
    private const uint LimitFlags = 0x8 | 0x200 | 0x2000; // Active processes, job commit, kill on close.
    private const uint ProcessLimit = 2; // This launcher and one WASM worker.
    private const uint CommitLimit = 768 * 1024 * 1024;
    private const int MaxMilliseconds = 12000;
    private const int AlreadyExists = 183;
    private const int Busy = 75;
    private const int Fault = 78;
    private const int Timeout = 124;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, uint type, ref ExtendedLimits info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, uint type, out ExtendedLimits info, uint length, IntPtr unused);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static int Main(string[] args)
    {
        int milliseconds;
        if (IntPtr.Size != 8 || args.Length < 3 ||
            !int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out milliseconds) ||
            milliseconds < 1 || milliseconds > MaxMilliseconds ||
            !Path.IsPathRooted(args[1]) || !String.Equals(Path.GetFileName(args[1]), "node.exe", StringComparison.OrdinalIgnoreCase))
            return Fault;

        IntPtr job = CreateJobObject(IntPtr.Zero, JobName);
        int createError = Marshal.GetLastWin32Error();
        if (job == IntPtr.Zero) return Fault;

        bool joined = false;
        try
        {
            if (createError == AlreadyExists) return Busy;
            var limits = new ExtendedLimits();
            limits.Basic.Flags = LimitFlags;
            limits.Basic.ActiveProcesses = ProcessLimit;
            limits.JobMemory = new UIntPtr(CommitLimit);
            uint length = (uint)Marshal.SizeOf(typeof(ExtendedLimits));
            ExtendedLimits actual;
            if (!SetInformationJobObject(job, LimitsClass, ref limits, length) ||
                !QueryInformationJobObject(job, LimitsClass, out actual, length, IntPtr.Zero) ||
                actual.Basic.Flags != LimitFlags || actual.Basic.ActiveProcesses != ProcessLimit ||
                actual.JobMemory != limits.JobMemory || !AssignProcessToJobObject(job, GetCurrentProcess()))
                return Fault;
            joined = true;
            return RunWorker(args, job, milliseconds);
        }
        catch (Exception)
        {
            return Fault;
        }
        finally
        {
            // Once joined, only process exit closes the non-inheritable job handle.
            if (!joined) CloseHandle(job);
        }
    }

    private static int RunWorker(string[] args, IntPtr job, int milliseconds)
    {
        var start = new ProcessStartInfo(args[1]);
        var command = new StringBuilder();
        for (int i = 2; i < args.Length; i++) AppendArgument(command, args[i]);
        start.Arguments = command.ToString();
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardInput = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        start.EnvironmentVariables.Clear();
        start.EnvironmentVariables["SystemRoot"] = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        var clock = Stopwatch.StartNew();
        using (var worker = Process.Start(start))
        {
            bool member;
            if (!IsProcessInJob(worker.Handle, job, out member) || !member) return Fault;
            // Forward request bytes only after confirming the worker inherited this job.
            CopyInput(worker.StandardInput.BaseStream);
            var stdout = worker.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
            var stderr = worker.StandardError.BaseStream.CopyToAsync(Stream.Null);
            if (!worker.WaitForExit(Remaining(clock, milliseconds)))
            {
                try { worker.Kill(); }
                catch (InvalidOperationException) { } // The deadline and process exit can race.
                return worker.WaitForExit(1000) ? Timeout : Fault;
            }
            if (!Task.WaitAll(new[] { stdout, stderr }, Remaining(clock, milliseconds))) return Timeout;
            return worker.ExitCode == 0 ? 0 : Fault;
        }
    }

    private static int Remaining(Stopwatch clock, int milliseconds)
    {
        return (int)Math.Max(0, milliseconds - clock.ElapsedMilliseconds);
    }

    private static async void CopyInput(Stream target)
    {
        try
        {
            using (target) await Console.OpenStandardInput().CopyToAsync(target).ConfigureAwait(false);
        }
        catch (IOException) { } // The receiving process can exit before consuming the request.
        catch (ObjectDisposedException) { }
    }

    private static void AppendArgument(StringBuilder command, string value)
    {
        // .NET Framework accepts one Windows command line, not an argv array.
        if (command.Length != 0) command.Append(' ');
        command.Append('"');
        int slashes = 0;
        foreach (char ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            command.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
            command.Append(ch);
            slashes = 0;
        }
        command.Append('\\', slashes * 2).Append('"');
    }
}
