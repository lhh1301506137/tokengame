// Explicit test-support candidate. No product entrypoint uses this supervisor.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class WindowsSupervisedProgram {
  public static int Main(string[] args) { return WindowsProcessFamilyProbe.SupervisedMain(args); }
}

public static partial class WindowsProcessFamilyProbe {
  // Windows CRT / .NET argument quoting, without a command shell.
  public static string QuoteArgument(string value) {
    Require(value != null && value.IndexOf('\0') < 0 && value.Length <= 4096, "argument_invalid");
    var result = new StringBuilder("\""); int slashes = 0;
    foreach (char ch in value) {
      if (ch == '\\') { ++slashes; continue; }
      result.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
      result.Append(ch); slashes = 0;
    }
    result.Append('\\', slashes * 2); return result.Append('"').ToString();
  }
  public static int SupervisedMain(string[] args) {
    if (args.Length == 2 && args[0] == "signal-stop") return RpcMain(args);
    try {
      Require(args.Length >= 5 && args.Length <= 21 && args[0] == "run", "supervised_arguments_invalid");
      string stopName = StopName(args[1]), profile = args[2], exe = args[3], cwd = args[4];
      Require(profile == "synthetic" || profile == "isolation", "supervised_profile_invalid");
      Require(Path.IsPathRooted(exe) && File.Exists(exe) && Path.IsPathRooted(cwd) && Directory.Exists(cwd), "supervised_path_invalid");
      var command = new StringBuilder(QuoteArgument(exe));
      for (int i = 5; i < args.Length; ++i) command.Append(" ").Append(QuoteArgument(args[i]));
      Require(command.Length < 30000, "supervised_command_too_long");
      return RunSupervised(args[1], stopName, profile, exe, cwd, command);
    } catch { return 64; }
  }
  static int RunSupervised(string runId, string stopName, string profile, string exe, string cwd, StringBuilder command) {
    int inputLimit = profile == "isolation" ? 65536 : 16384;
    int outputLimit = profile == "isolation" ? 4 * 1024 * 1024 : 16384;
    int lifetimeLimit = profile == "isolation" ? 20000 : 10000;
    IntPtr job = IntPtr.Zero; var root = new ProcessInfo(); var io = new IoHarness(inputLimit, outputLimit);
    bool assigned = false, member = false, resumed = false, exited = false, empty = false, closed = true, terminated = false;
    bool stopReceived = false, rootAlive = false, stopCreated; uint rootCode = 259;
    string error = null, reason = "unknown"; int[] before = null, final = null; Stopwatch cleanup = null;
    using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, stopName, out stopCreated)) {
      try {
        Require(stopCreated, "stop_event_already_exists");
        job = CreateJobObjectW(IntPtr.Zero, null); Require(job != IntPtr.Zero, "supervised_job_create_failed");
        var limits = new ExtendedLimits(); limits.basic.flags = 0x2000;
        Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)), "supervised_job_limits_failed");
        var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); io.Prepare(ref startup);
        Require(CreateProcessW(exe, command, IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, cwd, ref startup, out root), "supervised_create_failed"); Mark("created_suspended");
        io.CloseChildEnds(); io.Start();
        assigned = AssignProcessToJobObject(job, root.process); Require(assigned, "supervised_assignment_failed"); Mark("assigned");
        Require(IsProcessInJob(root.process, job, out member) && member, "supervised_membership_unknown");
        Require(ResumeThread(root.thread) == 1, "supervised_resume_failed"); resumed = true; Mark("resumed");
        // No readiness events, identity maps, process-name scans or known leaf.
        // Root exit alone is not a reason to close a descendant's active RPC.
        var running = Stopwatch.StartNew();
        for (;;) {
          if (stop.WaitOne(0)) { stopReceived = true; reason = "stop"; break; }
          if (io.InputCompleted) { reason = "input_completed"; break; }
          Require(running.ElapsedMilliseconds < lifetimeLimit, "supervised_lifetime_limit");
          Thread.Sleep(5);
        }
        cleanup = Stopwatch.StartNew(); Mark("cleanup_begin");
        before = Members(job, 64);
        rootAlive = WaitForSingleObject(root.process, 0) == 258;
        // A short EOF grace is inside the same cleanup budget. It cannot
        // postpone an explicit stop, including a stop arriving during grace.
        while (!stopReceived && reason == "input_completed" && rootAlive && cleanup.ElapsedMilliseconds < 250) {
          if (stop.WaitOne(5)) { stopReceived = true; reason = "stop"; break; }
          rootAlive = WaitForSingleObject(root.process, 0) == 258;
        }
      } catch (Exception e) { error = e.Message; }
      finally {
        if (cleanup == null) { cleanup = Stopwatch.StartNew(); Mark("cleanup_begin"); }
        try {
          if (assigned) { terminated = TerminateJobObject(job, 73); Require(terminated, "supervised_terminate_failed"); }
          else if (root.process != IntPtr.Zero) Require(TerminateProcess(root.process, 72), "supervised_rollback_failed");
          if (root.process != IntPtr.Zero) exited = WaitForSingleObject(root.process, Remaining(cleanup)) == 0 && GetExitCodeProcess(root.process, out rootCode);
          if (job != IntPtr.Zero) { final = WaitForMembers(job, ids => ids.Length == 0, cleanup, 2000, 64); empty = true; }
        } catch (Exception e) { if (error == null) error = e.Message; }
        try { io.Finish(cleanup); } catch (Exception e) { if (error == null) error = e.Message; }
        closed &= io.Close();
        if (root.thread != IntPtr.Zero) closed &= CloseHandle(root.thread);
        if (root.process != IntPtr.Zero) closed &= CloseHandle(root.process);
        if (job != IntPtr.Zero) closed &= CloseHandle(job);
      }
    }
    double cleanupMs = cleanup.Elapsed.TotalMilliseconds;
    bool passed = error == null && assigned && member && resumed && exited && empty && closed && terminated && io.Valid && cleanupMs < 2000;
    var result = new { schema = "tokengold.supervised-host.v2", run_id = runId, profile = profile,
      limits = new { input_bytes = inputLimit, output_bytes = outputLimit, lifetime_ms = lifetimeLimit }, passed = passed, error = error,
      root_pid = root.pid, assignment_succeeded = assigned, root_membership_confirmed = member, resumed = resumed,
      root_exit_confirmed = exited, root_exit_code = rootCode, members_at_cleanup = before, final_pids = final,
      group_empty_confirmed = empty, handles_closed = closed, termination_requested = terminated,
      stop_received = stopReceived, reason = reason, cleanup_ms = cleanupMs, stdio = io.Snapshot(), events = Events };
    using (var report = new StreamWriter(new FileStream("supervised-receipt.json", FileMode.CreateNew), new UTF8Encoding(false))) report.Write(RpcJson.Serialize(result));
    return passed ? 0 : 1;
  }
}
