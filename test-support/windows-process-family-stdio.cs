// Only compiled with the synthetic family probe, not a product launcher.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static partial class WindowsProcessFamilyProbe {
  [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public uint size; public IntPtr descriptor; public bool inherit; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SecurityAttributes security, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr handle, byte[] data, uint size, out uint count, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr handle, byte[] data, uint size, out uint count, IntPtr overlapped);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  static bool IsStdioMode(string mode) { return mode == "stdio-eof" || mode == "stdio-orphan" || mode == "stdio-cancel"; }
  static bool IsStdioWorker(string mode) { return (mode.StartsWith("root-", StringComparison.Ordinal) && IsStdioMode(mode.Substring(5))) || (mode.StartsWith("leaf-", StringComparison.Ordinal) && IsStdioMode(mode.Substring(5))); }
  static uint Remaining(Stopwatch clock) { return (uint)Math.Max(0, 2000 - clock.Elapsed.TotalMilliseconds); }

  sealed class IoHarness {
    readonly int maxInput, maxOutput;
    public IoHarness(int maxInput = 1024, int maxOutput = 4096) { this.maxInput = maxInput; this.maxOutput = maxOutput; }
    IntPtr inputRead, inputWrite, outputRead, outputWrite, errorRead, errorWrite;
    readonly List<string> errors = new List<string>();
    Thread inputThread, outputThread, errorThread;
    bool inputEof, outputEof, errorEof, joined, closed = true;
    int inputBytes, outputBytes, errorBytes;
    void CloseOne(ref IntPtr handle) { if (handle != IntPtr.Zero) { closed &= CloseHandle(handle); handle = IntPtr.Zero; } }
    public void Prepare(ref StartupInfo startup) {
      var security = new SecurityAttributes(); security.size = (uint)Marshal.SizeOf(security); security.inherit = true;
      Require(CreatePipe(out inputRead, out inputWrite, ref security, 0), "stdin_pipe_failed");
      Require(CreatePipe(out outputRead, out outputWrite, ref security, 0), "stdout_pipe_failed");
      Require(CreatePipe(out errorRead, out errorWrite, ref security, 0), "stderr_pipe_failed");
      // Only the three child ends may be inherited. Parent ends must not prevent EOF.
      foreach (var handle in new[] { inputWrite, outputRead, errorRead }) Require(SetHandleInformation(handle, 1, 0), "pipe_inheritance_failed");
      startup.flags = 0x100; startup.stdin = inputRead; startup.stdout = outputWrite; startup.stderr = errorWrite;
    }
    public void CloseChildEnds() { CloseOne(ref inputRead); CloseOne(ref outputWrite); CloseOne(ref errorWrite); Require(closed, "child_pipe_close_failed"); }
    Thread Pump(string label, Action action) {
      var thread = new Thread(() => { try { action(); } catch (Exception e) { lock (errors) errors.Add(label + ":" + e.Message); } });
      thread.IsBackground = true; thread.Start(); return thread;
    }
    public void Start() {
      outputThread = Pump("stdout", () => CopyOutput(outputRead, Console.OpenStandardOutput(), ref outputEof, ref outputBytes));
      errorThread = Pump("stderr", () => CopyOutput(errorRead, Console.OpenStandardError(), ref errorEof, ref errorBytes));
      inputThread = Pump("stdin", () => {
        try {
          var source = Console.OpenStandardInput(); var buffer = new byte[1024]; int count;
          while ((count = source.Read(buffer, 0, buffer.Length)) > 0) {
            inputBytes += count; Require(inputBytes <= maxInput, "input_overflow"); uint written;
            Require(WriteFile(inputWrite, buffer, (uint)count, out written, IntPtr.Zero) && written == count, "input_write_failed");
          }
          inputEof = true;
        } finally { CloseOne(ref inputWrite); }
      });
    }
    void CopyOutput(IntPtr source, Stream destination, ref bool eof, ref int total) {
      byte[] buffer = new byte[4096]; uint count;
      for (;;) {
        bool ok = ReadFile(source, buffer, (uint)buffer.Length, out count, IntPtr.Zero);
        if (!ok) { Require(Marshal.GetLastWin32Error() == 109, "pipe_read_failed"); eof = true; break; }
        if (count == 0) { eof = true; break; }
        total += checked((int)count); Require(total <= maxOutput, "output_overflow");
        destination.Write(buffer, 0, (int)count); destination.Flush();
      }
    }
    public void Finish(Stopwatch clock) {
      joined = true;
      foreach (var thread in new[] { inputThread, outputThread, errorThread }) joined &= thread != null && thread.Join((int)Remaining(clock));
      Require(joined && Valid, "stdio_cleanup_unconfirmed");
    }
    public bool Close() {
      CloseOne(ref inputRead); CloseOne(ref outputWrite); CloseOne(ref errorWrite);
      // On a failed join, process exit closes remaining handles; never fake confirmation.
      if (inputThread == null || !inputThread.IsAlive) CloseOne(ref inputWrite); else closed = false;
      if (outputThread == null || !outputThread.IsAlive) CloseOne(ref outputRead); else closed = false;
      if (errorThread == null || !errorThread.IsAlive) CloseOne(ref errorRead); else closed = false;
      return closed;
    }
    public bool Valid { get { lock (errors) return joined && inputEof && outputEof && errorEof && errors.Count == 0 && closed; } }
    public bool InputCompleted { get { return inputThread != null && inputThread.Join(0); } }
    public object Snapshot() { lock (errors) return new { input_eof = inputEof, stdout_eof = outputEof, stderr_eof = errorEof, pumps_joined = joined, errors = errors.ToArray(), input_bytes = inputBytes, stdout_bytes = outputBytes, stderr_bytes = errorBytes }; }
  }

  static int StdioWorker(string mode, string prefix) {
    Require(prefix.StartsWith("Local\\TokenGoldFamily-", StringComparison.Ordinal) && prefix.Length < 96, "worker_prefix_invalid");
    using (var watchdog = new Timer(_ => Environment.Exit(83), null, 8000, Timeout.Infinite))
    using (var ready = EventWaitHandle.OpenExisting(prefix + "-ready"))
    using (var exit = EventWaitHandle.OpenExisting(prefix + "-exit"))
    using (var inputRead = EventWaitHandle.OpenExisting(prefix + "-input-read"))
    using (var release = EventWaitHandle.OpenExisting(prefix + "-release"))
    using (var postWrite = EventWaitHandle.OpenExisting(prefix + "-post-write")) {
      if (mode.StartsWith("root-", StringComparison.Ordinal)) {
        string executable = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
        var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); startup.flags = 0x100;
        startup.stdin = GetStdHandle(-10); startup.stdout = GetStdHandle(-11); startup.stderr = GetStdHandle(-12);
        ProcessInfo leaf;
        Require(CreateProcessW(executable, new StringBuilder("\"" + executable + "\" leaf-" + mode.Substring(5) + " " + prefix), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, Path.GetDirectoryName(executable), ref startup, out leaf), "leaf_create_failed");
        bool closed = CloseHandle(leaf.thread); closed &= CloseHandle(leaf.process); Require(closed, "leaf_handles_close_failed");
        return exit.WaitOne(7000) ? 0 : 81;
      }
      using (var identity = MemoryMappedFile.OpenExisting(prefix + "-identity"))
      using (var view = identity.CreateViewAccessor()) { view.Write(0, Process.GetCurrentProcess().Id); view.Flush(); }
      ready.Set();
      using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
      using (var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
      using (var stderr = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false))) {
        string challenge = reader.ReadLine(); Require(challenge != null && challenge.Length <= 256, "challenge_invalid");
        stdout.Write("OUT:" + challenge + "\n"); stdout.Flush(); stderr.Write("ERR:" + challenge + "\n"); stderr.Flush();
        Require(reader.ReadLine() == null, "expected_input_eof"); inputRead.Set();
        Require(release.WaitOne(7000), "release_timeout");
        string label = mode == "leaf-stdio-eof" ? "EOF:" : "POST:";
        stdout.Write(label + challenge + "\n"); stdout.Flush(); stderr.Write(label + challenge + "\n"); stderr.Flush();
        postWrite.Set();
        if (mode == "leaf-stdio-eof") return 0;
        Thread.Sleep(7000); return 80;
      }
    }
  }
}
