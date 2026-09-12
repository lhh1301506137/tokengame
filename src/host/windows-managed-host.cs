// Product transport candidate. No model, credentials, shell or process-name scans.
// Build explicitly; merely importing the JS transport never compiles or starts it.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class WindowsManagedHost {
  const int FrameLimit = 1024 * 1024, OutputLimit = 4 * 1024 * 1024, LeaseMs = 10000, CleanupMs = 1500;
  [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
    public uint cb; public IntPtr reserved, desktop, title;
    public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
    public ushort show, reservedSize; public IntPtr reserved2, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long processTime, jobTime; public uint flags;
    public UIntPtr minWorkingSet, maxWorkingSet; public uint activeLimit;
    public UIntPtr affinity; public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits basic;
    public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
    public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)] struct Security { public uint size; public IntPtr descriptor; public bool inherit; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr data, uint size, out uint returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string app, StringBuilder command, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string cwd, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref Security security, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(IntPtr handle, byte[] data, uint size, out uint count, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr handle, byte[] data, uint size, out uint count, IntPtr overlapped);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  static readonly Stopwatch Clock = Stopwatch.StartNew();
  static void Require(bool condition) { if (!condition) throw new InvalidOperationException(); }
  static uint Remaining(Stopwatch clock) { return (uint)Math.Max(0, CleanupMs - clock.Elapsed.TotalMilliseconds); }
  static string Quote(string value) {
    Require(value != null && value.Length <= 4096 && value.IndexOf('\0') < 0);
    var text = new StringBuilder("\""); int slashes = 0;
    foreach (char ch in value) {
      if (ch == '\\') { ++slashes; continue; }
      text.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes); text.Append(ch); slashes = 0;
    }
    return text.Append('\\', slashes * 2).Append('"').ToString();
  }
  static bool LocalPath(string value) {
    return value != null && value.Length >= 3 && char.IsLetter(value[0]) && value[1] == ':' && (value[2] == '\\' || value[2] == '/');
  }
  static int[] Members(IntPtr job) {
    int size = 8 + 64 * IntPtr.Size; IntPtr buffer = Marshal.AllocHGlobal(size);
    try {
      uint returned; Require(QueryInformationJobObject(job, 3, buffer, (uint)size, out returned));
      int assigned = Marshal.ReadInt32(buffer), count = Marshal.ReadInt32(buffer, 4);
      Require(count >= 0 && count <= 64 && assigned == count);
      var ids = new int[count];
      for (int i = 0; i < count; ++i) { ids[i] = checked((int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64()); Require(ids[i] > 0); }
      Array.Sort(ids); return ids;
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  sealed class Pipes {
    IntPtr inputRead, inputWrite, outputRead, outputWrite, errorRead, errorWrite;
    Thread inputThread, outputThread, errorThread;
    public volatile bool inputEof, failed, stop, end;
    // Output EOF is consumed only after Thread.Join, not as a live-loop signal.
    public bool stdoutEof, stderrEof;
    public bool joined, closed = true;
    public long lastLease = Clock.ElapsedMilliseconds, heartbeats, inputBytes, stdoutBytes, stderrBytes, outputBytes;
    void CloseOne(ref IntPtr handle) { if (handle != IntPtr.Zero) { closed &= CloseHandle(handle); handle = IntPtr.Zero; } }
    public void Prepare(ref StartupInfo startup) {
      // Descendants inherit their RPC pipes, never the supervisor control channel.
      foreach (int kind in new[] { -10, -11, -12 }) Require(SetHandleInformation(GetStdHandle(kind), 1, 0));
      var security = new Security(); security.size = (uint)Marshal.SizeOf(security); security.inherit = true;
      Require(CreatePipe(out inputRead, out inputWrite, ref security, 0));
      Require(CreatePipe(out outputRead, out outputWrite, ref security, 0));
      Require(CreatePipe(out errorRead, out errorWrite, ref security, 0));
      foreach (IntPtr handle in new[] { inputWrite, outputRead, errorRead }) Require(SetHandleInformation(handle, 1, 0));
      startup.flags = 0x100; startup.stdin = inputRead; startup.stdout = outputWrite; startup.stderr = errorWrite;
    }
    public void CloseChildEnds() { CloseOne(ref inputRead); CloseOne(ref outputWrite); CloseOne(ref errorWrite); Require(closed); }
    Thread Pump(Action action) {
      var thread = new Thread(() => { try { action(); } catch { failed = true; } });
      thread.IsBackground = true; thread.Start(); return thread;
    }
    public void Start() {
      outputThread = Pump(() => Output(outputRead, Console.OpenStandardOutput(), ref stdoutEof, ref stdoutBytes));
      errorThread = Pump(() => Output(errorRead, Console.OpenStandardError(), ref stderrEof, ref stderrBytes));
      inputThread = Pump(Input);
    }
    static bool ReadExact(Stream source, byte[] buffer, int size, bool allowEof) {
      int have = 0;
      while (have < size) {
        int count = source.Read(buffer, have, size - have);
        if (count == 0) { Require(allowEof && have == 0); return false; }
        have += count;
      }
      return true;
    }
    void Input() {
      try {
        var source = Console.OpenStandardInput(); var header = new byte[5];
        while (ReadExact(source, header, 5, true)) {
          uint length = BitConverter.ToUInt32(header, 1); byte kind = header[0];
          Require(!stop && (!end || kind == 4));
          Require(kind >= 1 && kind <= 4 && length <= FrameLimit && (kind == 2 ? length > 0 : length == 0));
          if (kind == 1) { Interlocked.Exchange(ref lastLease, Clock.ElapsedMilliseconds); Interlocked.Increment(ref heartbeats); }
          else if (kind == 2) {
            var data = new byte[length]; ReadExact(source, data, (int)length, false); uint written;
            Require(WriteFile(inputWrite, data, length, out written, IntPtr.Zero) && written == length);
            inputBytes = checked(inputBytes + length); Require(inputBytes <= 9007199254740991L);
          } else { CloseOne(ref inputWrite); if (kind == 3) end = true; else stop = true; }
        }
        inputEof = true;
      } finally { CloseOne(ref inputWrite); }
    }
    void Output(IntPtr source, Stream destination, ref bool eof, ref long bytes) {
      var data = new byte[4096]; uint count;
      for (;;) {
        bool ok = ReadFile(source, data, (uint)data.Length, out count, IntPtr.Zero);
        if (!ok) { Require(Marshal.GetLastWin32Error() == 109); eof = true; return; }
        if (count == 0) { eof = true; return; }
        Require(Interlocked.Add(ref outputBytes, count) <= OutputLimit);
        destination.Write(data, 0, (int)count); destination.Flush(); bytes += count;
      }
    }
    public void Finish(Stopwatch clock) {
      joined = true;
      foreach (Thread thread in new[] { inputThread, outputThread, errorThread }) joined &= thread != null && thread.Join((int)Remaining(clock));
    }
    public bool Close() {
      CloseOne(ref inputRead); CloseOne(ref outputWrite); CloseOne(ref errorWrite);
      if (inputThread == null || !inputThread.IsAlive) CloseOne(ref inputWrite); else closed = false;
      if (outputThread == null || !outputThread.IsAlive) CloseOne(ref outputRead); else closed = false;
      if (errorThread == null || !errorThread.IsAlive) CloseOne(ref errorRead); else closed = false;
      return closed;
    }
    public bool Valid { get { return joined && closed && inputEof && stdoutEof && stderrEof && !failed; } }
  }

  public static int Main(string[] args) {
    try {
      Guid run;
      Require(args.Length >= 4 && args.Length <= 20 && args[0] == "run" && Guid.TryParseExact(args[1], "D", out run));
      string exe = args[2], cwd = args[3];
      Require(LocalPath(exe) && File.Exists(exe) && LocalPath(cwd) && Directory.Exists(cwd));
      Require(!File.Exists("managed-receipt.json"));
      var command = new StringBuilder(Quote(exe));
      for (int i = 4; i < args.Length; ++i) command.Append(" ").Append(Quote(args[i]));
      Require(command.Length < 30000);
      return Run(args[1], exe, cwd, command);
    } catch { return 64; }
  }
  static int Run(string run, string exe, string cwd, StringBuilder command) {
    var io = new Pipes(); var root = new ProcessInfo(); IntPtr job = IntPtr.Zero;
    bool assigned = false, member = false, resumed = false, exited = false, empty = false, closed = true, terminated = false;
    uint rootCode = 259; int[] before = null, final = null; string reason = "startup_failed"; bool validRun = false;
    Stopwatch cleanup = null; var events = new List<object>();
    Action<string> mark = name => events.Add(new { name = name, at_ms = Clock.Elapsed.TotalMilliseconds });
    try {
      job = CreateJobObjectW(IntPtr.Zero, null); Require(job != IntPtr.Zero);
      var limits = new ExtendedLimits(); limits.basic.flags = 0x2000;
      Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)));
      var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); io.Prepare(ref startup);
      Require(CreateProcessW(exe, command, IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, cwd, ref startup, out root)); mark("created_suspended");
      io.CloseChildEnds();
      assigned = AssignProcessToJobObject(job, root.process); Require(assigned); mark("assigned");
      Require(IsProcessInJob(root.process, job, out member) && member);
      io.Start(); Require(ResumeThread(root.thread) == 1); resumed = true; mark("resumed");
      for (;;) {
        if (io.failed) { reason = "io_error"; break; }
        if (io.stop) { reason = "stop"; validRun = true; break; }
        if (io.end) { reason = "input_end"; validRun = true; break; }
        if (io.inputEof) { reason = "owner_eof"; validRun = true; break; }
        if (Clock.ElapsedMilliseconds - Interlocked.Read(ref io.lastLease) >= LeaseMs) { reason = "lease_expired"; break; }
        Thread.Sleep(5);
      }
      cleanup = Stopwatch.StartNew(); mark("cleanup_begin"); before = Members(job);
      while (reason == "input_end" && !io.failed && !io.stop && WaitForSingleObject(root.process, 0) == 258 && cleanup.ElapsedMilliseconds < 250) Thread.Sleep(5);
    } catch { validRun = false; }
    finally {
      if (cleanup == null) { cleanup = Stopwatch.StartNew(); mark("cleanup_begin"); }
      try {
        if (assigned) { terminated = TerminateJobObject(job, 73); Require(terminated); }
        else if (root.process != IntPtr.Zero) Require(TerminateProcess(root.process, 72));
        if (root.process != IntPtr.Zero) exited = WaitForSingleObject(root.process, Remaining(cleanup)) == 0 && GetExitCodeProcess(root.process, out rootCode);
        if (job != IntPtr.Zero) {
          do { final = Members(job); empty = final.Length == 0; if (!empty) Thread.Sleep(5); } while (!empty && Remaining(cleanup) > 0);
        }
      } catch { validRun = false; }
      io.Finish(cleanup); closed &= io.Close();
      if (root.thread != IntPtr.Zero) closed &= CloseHandle(root.thread);
      if (root.process != IntPtr.Zero) closed &= CloseHandle(root.process);
      if (job != IntPtr.Zero) closed &= CloseHandle(job);
    }
    double cleanupMs = cleanup.Elapsed.TotalMilliseconds;
    if (io.stop && validRun) reason = "stop";
    bool passed = validRun && assigned && member && resumed && exited && empty && closed && terminated && io.Valid && cleanupMs < CleanupMs;
    var receipt = new { schema = "tokengold.managed-host.v1", run_id = run,
      limits = new { lease_ms = LeaseMs, frame_bytes = FrameLimit, output_bytes = OutputLimit, cleanup_ms = CleanupMs },
      passed = passed, reason = reason, root_pid = root.pid, assignment_succeeded = assigned, root_membership_confirmed = member,
      resumed = resumed, root_exit_confirmed = exited, root_exit_code = rootCode, members_at_cleanup = before, final_pids = final,
      group_empty_confirmed = empty, handles_closed = closed, termination_requested = terminated, cleanup_ms = cleanupMs,
      elapsed_ms = Clock.Elapsed.TotalMilliseconds, heartbeats = io.heartbeats, events = events,
      stdio = new { input_eof = io.inputEof, stdout_eof = io.stdoutEof, stderr_eof = io.stderrEof, pumps_joined = io.joined,
        failed = io.failed, input_bytes = io.inputBytes, stdout_bytes = io.stdoutBytes, stderr_bytes = io.stderrBytes } };
    using (var file = new StreamWriter(new FileStream("managed-receipt.json", FileMode.CreateNew), new UTF8Encoding(false))) file.Write(new JavaScriptSerializer().Serialize(receipt));
    return passed ? 0 : 1;
  }
}
