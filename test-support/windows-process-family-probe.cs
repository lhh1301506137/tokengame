// Synthetic ownership experiment only. Never accepts an external executable.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static partial class WindowsProcessFamilyProbe {
  [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
    public uint cb; public IntPtr reserved, desktop, title;
    public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
    public ushort show, reservedSize; public IntPtr reserved2, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr process, thread; public uint pid, tid;
  }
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
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits limits, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint size, out uint returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);

  static readonly Stopwatch Clock = Stopwatch.StartNew();
  static readonly List<object> Events = new List<object>();
  static void Mark(string name) { Events.Add(new { name = name, at_ms = Clock.Elapsed.TotalMilliseconds }); }
  static void Require(bool condition, string message) { if (!condition) throw new InvalidOperationException(message); }
  static int[] Members(IntPtr job, int capacity = 4) {
    // Query only this owned job. A truncated snapshot is never an empty group.
    Require(capacity >= 1 && capacity <= 64, "job_capacity_invalid");
    int size = 8 + capacity * IntPtr.Size;
    IntPtr memory = Marshal.AllocHGlobal(size);
    try {
      uint returned;
      Require(QueryInformationJobObject(job, 3, memory, (uint)size, out returned), "job_query_failed");
      int assigned = Marshal.ReadInt32(memory, 0), count = Marshal.ReadInt32(memory, 4);
      Require(count >= 0 && count <= capacity && count == assigned, "job_inventory_truncated");
      int[] ids = new int[count];
      for (int i = 0; i < count; ++i) ids[i] = checked((int)Marshal.ReadIntPtr(memory, 8 + i * IntPtr.Size).ToInt64());
      Array.Sort(ids); return ids;
    } finally { Marshal.FreeHGlobal(memory); }
  }
  static int[] WaitForMembers(IntPtr job, Func<int[], bool> predicate, Stopwatch deadline, double limit, int capacity = 4) {
    while (deadline.Elapsed.TotalMilliseconds < limit) {
      int[] ids = Members(job, capacity);
      if (predicate(ids) && deadline.Elapsed.TotalMilliseconds < limit) return ids;
      Thread.Sleep(5);
    }
    throw new InvalidOperationException("job_count_timeout");
  }
  static int Worker(string mode, string prefix) {
    Require(prefix.StartsWith("Local\\TokenGoldFamily-", StringComparison.Ordinal) && prefix.Length < 96, "worker_prefix_invalid");
    using (var ready = EventWaitHandle.OpenExisting(prefix + "-ready"))
    using (var exit = EventWaitHandle.OpenExisting(prefix + "-exit")) {
      if (mode == "leaf") {
        using (var identity = MemoryMappedFile.OpenExisting(prefix + "-identity"))
        using (var view = identity.CreateViewAccessor()) { view.Write(0, Process.GetCurrentProcess().Id); view.Flush(); }
        ready.Set();
        // No network, files, tools or user data; watchdog bounds even a broken experiment.
        Thread.Sleep(8000); return 80;
      }
      var start = new ProcessStartInfo(Environment.GetCommandLineArgs()[0], "leaf " + prefix);
      start.UseShellExecute = false; start.CreateNoWindow = true;
      using (var leaf = Process.Start(start)) return exit.WaitOne(7000) ? 0 : 81;
    }
  }
  public static int Main(string[] args) {
    if (args.Length == 2 && IsStdioWorker(args[0])) {
      try { return StdioWorker(args[0], args[1]); } catch { return 82; }
    }
    if (args.Length == 2 && (args[0] == "root" || args[0] == "leaf")) {
      try { return Worker(args[0], args[1]); } catch { return 82; }
    }
    if (args.Length != 1 || (args[0] != "family" && args[0] != "rollback" && !IsStdioMode(args[0]))) return 64;
    return Run(args[0]);
  }
  static int Run(string mode) {
    IntPtr job = IntPtr.Zero; ProcessInfo process = new ProcessInfo();
    bool assigned = false, resumed = false, rootExited = false, empty = false, terminated = false;
    bool closed = true; string error = null; int assignError = 0;
    int[] before = null, afterRoot = null, final = null; uint rootCode = 259; int leafPid = 0;
    var initialMembers = new List<object>();
    var memberHandles = new Dictionary<int, IntPtr>();
    var exitedMembers = new List<int>();
    double cleanupMs = 0;
    Stopwatch cleanupClock = null;
    IoHarness io = IsStdioMode(mode) ? new IoHarness() : null;
    bool aliveAtCancel = false; uint leafCode = 259;
    string prefix = "Local\\TokenGoldFamily-" + Guid.NewGuid().ToString("N");
    using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-ready"))
    using (var exit = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-exit"))
    using (var inputRead = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-input-read"))
    using (var release = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-release"))
    using (var postWrite = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-post-write"))
    using (var identity = MemoryMappedFile.CreateNew(prefix + "-identity", sizeof(int))) {
      try {
        job = CreateJobObjectW(IntPtr.Zero, null); Require(job != IntPtr.Zero, "job_create_failed");
        var limits = new ExtendedLimits();
        limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE, no breakaway permission.
        Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)), "job_limits_failed");
        string executable = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
        var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup);
        if (io != null) io.Prepare(ref startup);
        string workerMode = io == null ? "root" : "root-" + mode;
        Require(CreateProcessW(executable, new StringBuilder("\"" + executable + "\" " + workerMode + " " + prefix),
          IntPtr.Zero, IntPtr.Zero, io != null, 0x08000004, IntPtr.Zero, Path.GetDirectoryName(executable), ref startup, out process), "root_create_failed");
        Mark("created_suspended");
        if (io != null) { io.CloseChildEnds(); io.Start(); }
        // Deliberate failure case: invalid job handle; NEVER resume on assignment failure.
        assigned = AssignProcessToJobObject(mode == "rollback" ? IntPtr.Zero : job, process.process);
        assignError = assigned ? 0 : Marshal.GetLastWin32Error();
        Mark(assigned ? "assigned" : "assignment_rejected");
        if (mode == "rollback") {
          Require(!assigned && assignError == 6, "expected_assignment_error_missing");
          Require(!ready.WaitOne(0), "unassigned_worker_ran");
        } else {
          Require(assigned, "job_assignment_failed");
          Require(ResumeThread(process.thread) == 1, "resume_failed"); resumed = true; Mark("resumed");
          Require(ready.WaitOne(5000), "leaf_ready_timeout");
          using (var view = identity.CreateViewAccessor()) leafPid = view.ReadInt32(0);
          Require(leafPid > 0 && leafPid != process.pid, "leaf_identity_invalid");
          foreach (int id in Members(job)) {
            string name = null;
            try { using (var member = Process.GetProcessById(id)) name = member.ProcessName; } catch { }
            initialMembers.Add(new { pid = id, name = name });
          }
          before = WaitForMembers(job, ids => Array.IndexOf(ids, leafPid) >= 0 && Array.IndexOf(ids, checked((int)process.pid)) >= 0, Stopwatch.StartNew(), 1000);
          Mark("known_members_observed");
          Require(Array.IndexOf(before, checked((int)process.pid)) >= 0, "root_not_in_job");
          foreach (int id in before) {
            // Retain identity across exit/PID reuse; never terminate by a sampled PID.
            IntPtr handle = OpenProcess(0x00101000, false, checked((uint)id)); // SYNCHRONIZE | QUERY_LIMITED_INFORMATION
            Require(handle != IntPtr.Zero, "member_open_failed");
            memberHandles.Add(id, handle);
            bool member;
            Require(IsProcessInJob(handle, job, out member) && member, "member_identity_unconfirmed");
          }
          Mark("member_handles_retained");
          if (io != null) {
            Require(inputRead.WaitOne(5000), "input_not_consumed");
            cleanupClock = Stopwatch.StartNew(); Mark("cleanup_begin");
          }
          if (mode == "stdio-cancel") {
            aliveAtCancel = WaitForSingleObject(process.process, 0) == 258 && WaitForSingleObject(memberHandles[leafPid], 0) == 258;
            Require(aliveAtCancel, "cancel_target_not_alive"); Mark("cancel_requested");
          } else {
            if (mode == "stdio-eof") release.Set();
            exit.Set(); Require(WaitForSingleObject(process.process, 1000) == 0, "root_exit_timeout");
            Require(GetExitCodeProcess(process.process, out rootCode) && rootCode == 0, "root_exit_failed");
            rootExited = true; Mark("root_exit_confirmed");
            if (mode == "stdio-eof") {
              Require(WaitForSingleObject(memberHandles[leafPid], Remaining(cleanupClock)) == 0 && GetExitCodeProcess(memberHandles[leafPid], out leafCode) && leafCode == 0, "leaf_eof_exit_failed");
              afterRoot = WaitForMembers(job, ids => Array.IndexOf(ids, leafPid) < 0 && Array.IndexOf(ids, checked((int)process.pid)) < 0, cleanupClock, 2000);
            } else afterRoot = WaitForMembers(job, ids => Array.IndexOf(ids, leafPid) >= 0 && Array.IndexOf(ids, checked((int)process.pid)) < 0, cleanupClock ?? Stopwatch.StartNew(), io == null ? 1000 : 2000);
            Mark(mode == "stdio-eof" ? "eof_members_observed" : "orphan_member_observed");
            foreach (int id in afterRoot) Require(Array.IndexOf(before, id) >= 0, "remaining_member_mismatch");
            if (mode == "stdio-orphan") {
              release.Set(); Require(postWrite.WaitOne((int)Remaining(cleanupClock)), "post_exit_write_missing"); Mark("post_exit_write_confirmed");
            }
          }
        }
      } catch (Exception e) { error = e.Message; }
      finally {
        // Only the anonymous job and process handles created above may be terminated.
        var cleanup = cleanupClock ?? Stopwatch.StartNew(); if (cleanupClock == null) Mark("cleanup_begin");
        try {
          if (assigned) { terminated = TerminateJobObject(job, 73); Require(terminated, "job_terminate_failed"); }
          else if (process.process != IntPtr.Zero) { terminated = TerminateProcess(process.process, 72); Require(terminated, "suspended_rollback_failed"); }
          if (process.process != IntPtr.Zero && !rootExited) {
            uint remaining = (uint)Math.Max(0, 2000 - cleanup.Elapsed.TotalMilliseconds);
            rootExited = WaitForSingleObject(process.process, remaining) == 0;
            Require(rootExited && GetExitCodeProcess(process.process, out rootCode), "root_cleanup_unknown");
          }
          foreach (var member in memberHandles) {
            uint remaining = (uint)Math.Max(0, 2000 - cleanup.Elapsed.TotalMilliseconds);
            Require(WaitForSingleObject(member.Value, remaining) == 0, "member_exit_unconfirmed");
            exitedMembers.Add(member.Key);
          }
          if (assigned && before != null) Require(exitedMembers.Count == before.Length, "member_handles_incomplete");
          if (job != IntPtr.Zero) { final = WaitForMembers(job, ids => ids.Length == 0, cleanup, 2000); empty = true; Mark("job_empty_confirmed"); }
          Require(cleanup.Elapsed.TotalMilliseconds < 2000, "cleanup_deadline_exceeded");
        } catch (Exception e) { if (error == null) error = e.Message; }
        if (io != null) {
          try { io.Finish(cleanup); } catch (Exception e) { if (error == null) error = e.Message; }
          closed &= io.Close();
        }
        foreach (var member in memberHandles) closed &= CloseHandle(member.Value);
        if (process.thread != IntPtr.Zero) closed &= CloseHandle(process.thread);
        if (process.process != IntPtr.Zero) closed &= CloseHandle(process.process);
        // Closing the last job handle is a fallback; it cannot rewrite failed evidence.
        if (job != IntPtr.Zero) closed &= CloseHandle(job);
        cleanupMs = cleanup.Elapsed.TotalMilliseconds;
        if (cleanupMs >= 2000 && error == null) error = "cleanup_deadline_exceeded";
      }
    }
    bool passed = error == null && rootExited && empty && closed && terminated && cleanupMs < 2000;
    if (mode == "rollback") passed &= !assigned && !resumed && rootCode == 72;
    else passed &= assigned && resumed && rootCode == (mode == "stdio-cancel" ? 73u : 0u) && before != null && before.Length >= 2 && exitedMembers.Count == before.Length
      && (mode == "stdio-cancel" ? aliveAtCancel : afterRoot != null && (mode == "stdio-eof" || afterRoot.Length >= 1));
    if (io != null) passed &= io.Valid;
    exitedMembers.Sort();
    string json = new JavaScriptSerializer().Serialize(new {
      schema = "tokengold.synthetic-process-family.v1", mode = mode, error = error, passed = passed,
      root_pid = process.pid, leaf_pid = leafPid, assignment_succeeded = assigned, assignment_error = assignError, resumed = resumed,
      root_exit_confirmed = rootExited, root_exit_code = rootCode, before_pids = before, after_root_exit_pids = afterRoot,
      final_pids = final, exited_member_pids = exitedMembers, group_empty_confirmed = empty, termination_requested = terminated, handles_closed = closed,
      cleanup_ms = cleanupMs, elapsed_ms = Clock.Elapsed.TotalMilliseconds, initial_members = initialMembers, events = Events,
      stdio = io == null ? null : io.Snapshot(), alive_at_cancel = aliveAtCancel, leaf_exit_code = leafCode
    });
    if (io == null) Console.WriteLine(json);
    else using (var report = new StreamWriter(new FileStream("stdio-receipt.json", FileMode.CreateNew), new UTF8Encoding(false))) report.Write(json);
    return passed ? 0 : 1;
  }
}
