// Disposable, self-built local fixture. No Codex, networking or user files.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class ManagedJsonlFixture {
  [StructLayout(LayoutKind.Sequential)] struct Startup {
    public uint cb; public IntPtr reserved, desktop, title; public uint x, y, sx, sy, cx, cy, fill, flags;
    public ushort show, reservedSize; public IntPtr reserved2, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string app, StringBuilder args, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out ProcessInfo info);
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
  static void Write(StreamWriter stream, object data) { stream.WriteLine(Json.Serialize(data)); stream.Flush(); }
  public static int Main(string[] args) {
    using (var watchdog = new Timer(_ => Environment.Exit(83), null, 90000, Timeout.Infinite)) {
      try {
        string mode = Environment.GetEnvironmentVariable("TG_MANAGED_FIXTURE");
        if (mode == "agent" && (args.Length != 6 || args[0] != "app-server" || args[1] != "--stdio" || args[2] != "-c" || args[3] != "features.plugins=false" || args[4] != "-c" || args[5] != "features.remote_plugin=false")) return 87;
        if (mode == "orphan" && args.Length == 2) {
          string exe = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
          var start = new Startup(); start.cb = (uint)Marshal.SizeOf(start); start.flags = 0x100;
          start.stdin = GetStdHandle(-10); start.stdout = GetStdHandle(-11); start.stderr = GetStdHandle(-12); ProcessInfo leaf;
          if (!CreateProcessW(exe, new StringBuilder("\"" + exe + "\" leaf"), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, Environment.CurrentDirectory, ref start, out leaf)) return 82;
          return CloseHandle(leaf.thread) && CloseHandle(leaf.process) ? 0 : 82;
        }
        if (mode == "flood") { Console.OpenStandardOutput().Write(new byte[4194305], 0, 4194305); Thread.Sleep(85000); return 80; }
        using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
          string line; int turns = 0;
          while ((line = input.ReadLine()) != null) {
            var request = (Dictionary<string, object>)Json.DeserializeObject(line); string method = (string)request["method"];
            if (method == "initialized") continue;
            object id = request["id"];
            if (method == "initialize") Write(output, new { id = id, result = new { codexHome = Environment.CurrentDirectory, userAgent = "managed-fixture", platformFamily = "windows", platformOs = "win32" } });
            else if (method == "config/read") Write(output, new { id = id, result = new { config = new { features = new { plugins = false, remote_plugin = false } }, origins = new Dictionary<string, object>() } });
            else if (method == "skills/list") {
              var p = (Dictionary<string, object>)request["params"];
              Write(output, new { id = id, result = new { data = new[] { new { cwd = ((object[])p["cwds"])[0], skills = new object[0], errors = new object[0] } } } });
            }
            else if (method == "thread/start") Write(output, new { id = id, result = new { thread = new { id = mode == "agent" ? "fixture-game-" + Guid.NewGuid().ToString("N") : "fixture-game" }, model = "fake", modelProvider = "none" } });
            else if (method == "thread/resume") { var p = (Dictionary<string, object>)request["params"]; Write(output, new { id = id, result = new { thread = new { id = p["threadId"] }, model = "fake", modelProvider = "none" } }); }
            else if (method == "thread/unsubscribe") Write(output, new { id = id, result = new { status = "unsubscribed" } });
            else if (method == "turn/start") {
              string turn = "turn-" + (++turns).ToString();
              Write(output, new { id = id, result = new { turn = new { id = turn, status = "inProgress", items = new object[0] } } });
              if (mode != "stubborn") {
                var item = new { type = "agentMessage", id = "answer", phase = "final_answer", text = Json.Serialize(new { decision = new { kind = "public_speech", text = "合成回合" + turns } }) };
                var p = (Dictionary<string, object>)request["params"];
                Write(output, new { method = "turn/completed", @params = new { threadId = p["threadId"], turn = new { id = turn, status = "completed", items = new[] { item } } } });
              }
            } else return 86;
          }
          if (mode == "stubborn" || mode == "orphan") Thread.Sleep(85000);
        }
        return 0;
      } catch { return 82; }
    }
  }
}
