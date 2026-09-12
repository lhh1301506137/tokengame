// Fixed synthetic JSONL host only. Compiled with the two family probe sources.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class WindowsRpcProgram {
  public static int Main(string[] args) { return WindowsProcessFamilyProbe.RpcMain(args); }
}

public static partial class WindowsProcessFamilyProbe {
  static readonly JavaScriptSerializer RpcJson = new JavaScriptSerializer();
  static bool ManagedMode(string mode) { return mode == "managed" || mode == "managed-orphan"; }
  static bool OrphanMode(string mode) { return mode == "orphan" || mode == "managed-orphan"; }
  static bool RpcMode(string mode) { return mode == "eof" || mode == "orphan" || mode == "cancel" || mode == "force" || ManagedMode(mode); }
  static string StopName(string id) { Guid parsed; Require(Guid.TryParseExact(id, "D", out parsed), "stop_id_invalid"); return "Local\\TokenGoldRpcStop-" + parsed.ToString("N"); }
  public static int RpcMain(string[] args) {
    if (args.Length == 2 && args[0] == "signal-stop") {
      try {
        // This entry creates no event, job or worker, and can only signal the
        // fixed namespace. Delivery alone is never the group's cleanup proof.
        string name = StopName(args[1]); var deadline = Stopwatch.StartNew();
        // A close during startup can arrive before the event exists. Wait for
        // creation only; once opened, Set is attempted exactly once.
        for (;;) {
          try {
            using (var stop = EventWaitHandle.OpenExisting(name, System.Security.AccessControl.EventWaitHandleRights.Modify)) return stop.Set() ? 0 : 65;
          } catch (WaitHandleCannotBeOpenedException) {
            if (deadline.ElapsedMilliseconds >= 250) return 65;
            Thread.Sleep(5);
          }
        }
      } catch { return 65; }
    }
    if (args.Length == 3 && (args[0] == "rpc-root" || args[0] == "rpc-leaf") && RpcMode(args[1])) {
      try { return RpcWorker(args[0], args[1], args[2]); } catch { return 82; }
    }
    if (args.Length == 2 && ManagedMode(args[0])) {
      try { return RunRpc(args[0], StopName(args[1])); } catch { return 66; }
    }
    if (args.Length != 1 || !RpcMode(args[0]) || ManagedMode(args[0])) return 64;
    return RunRpc(args[0], null);
  }
  static void RpcWrite(StreamWriter output, object message) { output.Write(RpcJson.Serialize(message) + "\n"); output.Flush(); }
  static int RpcWorker(string role, string mode, string prefix) {
    Require(prefix.StartsWith("Local\\TokenGoldFamily-", StringComparison.Ordinal) && prefix.Length < 96, "worker_prefix_invalid");
    using (var watchdog = new Timer(_ => Environment.Exit(83), null, 10000, Timeout.Infinite))
    using (var ready = EventWaitHandle.OpenExisting(prefix + "-ready"))
    using (var release = EventWaitHandle.OpenExisting(prefix + "-release"))
    using (var exit = EventWaitHandle.OpenExisting(prefix + "-exit"))
    using (var eof = EventWaitHandle.OpenExisting(prefix + "-eof")) {
      if (role == "rpc-root") {
        string exe = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
        var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); startup.flags = 0x100;
        startup.stdin = GetStdHandle(-10); startup.stdout = GetStdHandle(-11); startup.stderr = GetStdHandle(-12);
        ProcessInfo leaf;
        Require(CreateProcessW(exe, new StringBuilder("\"" + exe + "\" rpc-leaf " + mode + " " + prefix), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, Path.GetDirectoryName(exe), ref startup, out leaf), "rpc_leaf_create_failed");
        bool closed = CloseHandle(leaf.thread); closed &= CloseHandle(leaf.process); Require(closed, "rpc_leaf_handle_close_failed");
        return exit.WaitOne(9000) ? 0 : 81;
      }
      using (var identity = MemoryMappedFile.OpenExisting(prefix + "-identity"))
      using (var view = identity.CreateViewAccessor()) { view.Write(0, Process.GetCurrentProcess().Id); view.Flush(); }
      ready.Set(); Require(release.WaitOne(5000), "rpc_release_timeout");
      using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
      using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
      using (var error = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false))) {
        string line; int lines = 0; bool initialized = false, thread = false, turn = false;
        while ((line = input.ReadLine()) != null) {
          Require(++lines <= 12 && line.Length <= 8192, "rpc_input_limit");
          var request = RpcJson.DeserializeObject(line) as Dictionary<string, object>;
          Require(request != null && request.ContainsKey("method"), "rpc_request_invalid");
          string method = request["method"] as string;
          error.Write(method + "\n"); error.Flush(); // fixed method names, no prompt or credentials
          if (method == "initialized") { Require(initialized, "rpc_order_invalid"); continue; }
          Require(request.ContainsKey("id"), "rpc_id_missing"); object id = request["id"];
          var param = request["params"] as Dictionary<string, object>; Require(param != null, "rpc_params_invalid");
          if (method == "initialize") {
            Require(!initialized, "rpc_duplicate_initialize"); initialized = true;
            RpcWrite(output, new { id = id, result = new { codexHome = Environment.CurrentDirectory, platformFamily = "windows", platformOs = "win32", userAgent = "synthetic-only" } });
          } else if (method == "thread/start") {
            Require(initialized && !thread, "rpc_thread_order_invalid"); thread = true;
            Require((string)param["approvalPolicy"] == "never" && (string)param["sandbox"] == "read-only", "rpc_thread_restrictions_missing");
            RpcWrite(output, new { id = id, result = new { thread = new { id = "synthetic-game" }, model = "fake", modelProvider = "none", reasoningEffort = "unknown" } });
          } else if (method == "turn/start") {
            Require(thread && !turn && (string)param["threadId"] == "synthetic-game", "rpc_turn_order_invalid"); turn = true;
            var inputs = param["input"] as object[]; Require(inputs != null && inputs.Length == 1, "rpc_prompt_missing");
            string prompt = (string)((Dictionary<string, object>)inputs[0])["text"];
            Require(prompt.StartsWith("fixture-", StringComparison.Ordinal) && prompt.Length <= 100, "rpc_prompt_invalid");
            RpcWrite(output, new { id = id, result = new { turn = new { id = "synthetic-turn", status = "inProgress", items = new object[0] } } });
            if (mode != "cancel" && mode != "force" && !ManagedMode(mode)) {
              var item = new { type = "agentMessage", id = "answer", phase = "final_answer", text = RpcJson.Serialize(new { decision = new { kind = "public_speech", text = prompt + "：准备好了🂡" } }) };
              RpcWrite(output, new { method = "turn/completed", @params = new { threadId = "synthetic-game", turn = new { id = "synthetic-turn", status = "completed", items = new[] { item } } } });
            }
          } else if (method == "turn/interrupt") {
            Require(mode == "cancel" && turn && (string)param["threadId"] == "synthetic-game" && (string)param["turnId"] == "synthetic-turn", "rpc_interrupt_invalid");
            RpcWrite(output, new { id = id, result = new { } });
            RpcWrite(output, new { method = "turn/completed", @params = new { threadId = "synthetic-game", turn = new { id = "synthetic-turn", status = "interrupted", items = new object[0] } } });
          } else throw new InvalidOperationException("rpc_method_not_allowed");
        }
        // Negative control: force-closing the supervisor must not manufacture
        // a receipt. This owned worker remains bounded by its watchdog/job.
        if (mode == "force" || ManagedMode(mode)) { Thread.Sleep(9000); return 80; }
        eof.Set();
        if (mode == "orphan") { Thread.Sleep(9000); return 80; }
        return 0;
      }
    }
  }
  static int RunRpc(string mode, string stopName) {
    IntPtr job = IntPtr.Zero; var root = new ProcessInfo(); var io = new IoHarness(16384, 16384);
    var handles = new Dictionary<int, IntPtr>(); var exited = new List<int>();
    int leaf = 0; int[] before = null, after = null, final = null; uint rootCode = 259, leafCode = 259;
    bool assigned = false, resumed = false, rootExited = false, empty = false, closed = true, terminated = false;
    string error = null; Stopwatch cleanup = null;
    bool stopReceived = false, leafAliveAtStop = false, rootAliveAtStop = false, stopCreated;
    string prefix = "Local\\TokenGoldFamily-" + Guid.NewGuid().ToString("N");
    using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, stopName, out stopCreated))
    using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-ready"))
    using (var release = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-release"))
    using (var exit = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-exit"))
    using (var eof = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + "-eof"))
    using (var identity = MemoryMappedFile.CreateNew(prefix + "-identity", sizeof(int))) {
      try {
        Require(stopCreated, "stop_event_already_exists");
        job = CreateJobObjectW(IntPtr.Zero, null); Require(job != IntPtr.Zero, "rpc_job_create_failed");
        var limits = new ExtendedLimits(); limits.basic.flags = 0x2000;
        Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)), "rpc_job_limits_failed");
        string exe = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
        var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); io.Prepare(ref startup);
        Require(CreateProcessW(exe, new StringBuilder("\"" + exe + "\" rpc-root " + mode + " " + prefix), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, Path.GetDirectoryName(exe), ref startup, out root), "rpc_root_create_failed"); Mark("created_suspended");
        io.CloseChildEnds(); io.Start();
        assigned = AssignProcessToJobObject(job, root.process); Require(assigned, "rpc_assignment_failed"); Mark("assigned");
        Require(ResumeThread(root.thread) == 1, "rpc_resume_failed"); resumed = true; Mark("resumed");
        Require(ready.WaitOne(5000), "rpc_ready_timeout");
        using (var view = identity.CreateViewAccessor()) leaf = view.ReadInt32(0);
        before = Members(job); Require(leaf > 0 && leaf != root.pid && Array.IndexOf(before, leaf) >= 0 && Array.IndexOf(before, (int)root.pid) >= 0, "rpc_members_missing");
        foreach (int pid in before) {
          IntPtr handle = OpenProcess(0x00101000, false, (uint)pid); Require(handle != IntPtr.Zero, "rpc_member_open_failed"); handles.Add(pid, handle);
          bool member; Require(IsProcessInJob(handle, job, out member) && member, "rpc_member_identity_unknown");
        }
        Mark("member_handles_retained");
        if (OrphanMode(mode)) {
          exit.Set(); Require(WaitForSingleObject(root.process, 1000) == 0 && GetExitCodeProcess(root.process, out rootCode) && rootCode == 0, "rpc_root_exit_failed"); rootExited = true; Mark("root_exit_confirmed");
          after = WaitForMembers(job, ids => Array.IndexOf(ids, leaf) >= 0 && Array.IndexOf(ids, (int)root.pid) < 0, Stopwatch.StartNew(), 1000);
        }
        release.Set(); Mark("protocol_released");
        int cause = WaitHandle.WaitAny(new WaitHandle[] { stop, eof }, 7000);
        Require(cause != WaitHandle.WaitTimeout, "rpc_stop_or_eof_timeout"); cleanup = Stopwatch.StartNew(); Mark("cleanup_begin");
        stopReceived = cause == 0;
        if (ManagedMode(mode)) {
          Require(stopReceived, "rpc_managed_stop_missing");
          rootAliveAtStop = WaitForSingleObject(root.process, 0) == 258;
          leafAliveAtStop = WaitForSingleObject(handles[leaf], 0) == 258;
          Require(leafAliveAtStop && (mode == "managed" ? rootAliveAtStop : rootExited && !rootAliveAtStop), "rpc_stop_targets_not_alive");
          Mark("managed_stop_received");
        } else if (!OrphanMode(mode)) {
          exit.Set(); Require(WaitForSingleObject(root.process, Remaining(cleanup)) == 0 && GetExitCodeProcess(root.process, out rootCode) && rootCode == 0, "rpc_root_eof_failed"); rootExited = true;
          Require(WaitForSingleObject(handles[leaf], Remaining(cleanup)) == 0 && GetExitCodeProcess(handles[leaf], out leafCode) && leafCode == 0, "rpc_leaf_eof_failed");
        }
      } catch (Exception e) { error = e.Message; }
      finally {
        if (cleanup == null) { cleanup = Stopwatch.StartNew(); Mark("cleanup_begin"); }
        try {
          if (assigned) { terminated = TerminateJobObject(job, 73); Require(terminated, "rpc_terminate_failed"); }
          else if (root.process != IntPtr.Zero) Require(TerminateProcess(root.process, 72), "rpc_rollback_failed");
          if (!rootExited && root.process != IntPtr.Zero) rootExited = WaitForSingleObject(root.process, Remaining(cleanup)) == 0 && GetExitCodeProcess(root.process, out rootCode);
          foreach (var entry in handles) { Require(WaitForSingleObject(entry.Value, Remaining(cleanup)) == 0, "rpc_member_exit_unknown"); exited.Add(entry.Key); }
          if (ManagedMode(mode) && handles.ContainsKey(leaf)) Require(GetExitCodeProcess(handles[leaf], out leafCode) && leafCode == 73, "rpc_leaf_stop_unconfirmed");
          if (job != IntPtr.Zero) { final = WaitForMembers(job, ids => ids.Length == 0, cleanup, 2000); empty = true; }
        } catch (Exception e) { if (error == null) error = e.Message; }
        try { io.Finish(cleanup); } catch (Exception e) { if (error == null) error = e.Message; }
        closed &= io.Close();
        foreach (var entry in handles) closed &= CloseHandle(entry.Value);
        if (root.thread != IntPtr.Zero) closed &= CloseHandle(root.thread);
        if (root.process != IntPtr.Zero) closed &= CloseHandle(root.process);
        if (job != IntPtr.Zero) closed &= CloseHandle(job);
      }
    }
    double cleanupMs = cleanup.Elapsed.TotalMilliseconds;
    bool passed = error == null && assigned && resumed && rootExited && rootCode == (mode == "managed" ? 73u : 0u) && empty && closed && io.Valid && terminated && cleanupMs < 2000;
    exited.Sort();
    var result = new { schema = "tokengold.synthetic-rpc-family.v1", mode = mode, error = error, passed = passed,
      root_pid = root.pid, leaf_pid = leaf, assignment_succeeded = assigned, resumed = resumed,
      root_exit_confirmed = rootExited, root_exit_code = rootCode, leaf_exit_code = leafCode,
      before_pids = before, after_root_exit_pids = after, final_pids = final, exited_member_pids = exited,
      group_empty_confirmed = empty, handles_closed = closed, termination_requested = terminated,
      stop_received = stopReceived, leaf_alive_at_stop = leafAliveAtStop, root_alive_at_stop = rootAliveAtStop,
      cleanup_ms = cleanupMs, elapsed_ms = Clock.Elapsed.TotalMilliseconds, stdio = io.Snapshot(), events = Events };
    using (var report = new StreamWriter(new FileStream("rpc-receipt.json", FileMode.CreateNew), new UTF8Encoding(false))) report.Write(RpcJson.Serialize(result));
    return passed ? 0 : 1;
  }
}
