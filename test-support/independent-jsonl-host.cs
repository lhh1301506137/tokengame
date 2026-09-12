// Own disposable executable. It has no supervisor-specific events or PID maps.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class IndependentJsonlHost {
  [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
    public uint cb; public IntPtr reserved, desktop, title;
    public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
    public ushort show, reservedSize; public IntPtr reserved2, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfo startup, out ProcessInfo process);
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
  static void Write(StreamWriter output, object value) { output.WriteLine(Json.Serialize(value)); output.Flush(); }
  static void Child(string role) {
    string exe = Path.GetFullPath(Environment.GetCommandLineArgs()[0]);
    var startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); startup.flags = 0x100;
    startup.stdin = GetStdHandle(-10); startup.stdout = GetStdHandle(-11); startup.stderr = GetStdHandle(-12);
    ProcessInfo child;
    if (!CreateProcessW(exe, new StringBuilder("\"" + exe + "\" " + role), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, Environment.CurrentDirectory, ref startup, out child)) throw new Exception("fake_child_failed");
    bool closed = CloseHandle(child.thread); closed &= CloseHandle(child.process);
    if (!closed) throw new Exception("fake_child_handles_failed");
  }
  public static int Main(string[] args) {
    using (var watchdog = new Timer(_ => Environment.Exit(83), null, 22000, Timeout.Infinite)) {
      try {
        string mode = Environment.GetEnvironmentVariable("TG_SYNTHETIC_MODE"), role = args.Length == 1 ? args[0] : "root";
        if (role == "holder") { Thread.Sleep(11000); return 80; }
        if (mode == "quoted") {
          using (var quoted = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) Write(quoted, args);
          Console.Error.WriteLine("quoted");
          return Console.ReadLine() == null ? 0 : 81;
        }
        if (role == "root") {
          if (args.Length != (mode == "envelope" ? 3 : 2) || args[0] != "app-server" || args[1] != "--stdio" || (mode == "envelope" && args[2] != "--strict-config")) return 64;
          if (mode == "orphan") { Child("leaf"); return 0; }
          if (mode == "fanout") for (int i = 0; i < 5; ++i) Child("holder");
        }
        using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
          string line; int lines = 0;
          while ((line = input.ReadLine()) != null) {
            if (++lines > 12 || line.Length > (mode == "envelope" ? 65536 : 8192)) return 84;
            var r = (Dictionary<string, object>)Json.DeserializeObject(line); string method = (string)r["method"];
            Console.Error.WriteLine(method);
            if (method == "initialized") continue;
            object id = r["id"];
            if (method == "initialize") {
              if (mode == "envelope") Thread.Sleep(3500);
              if (mode == "early") { Thread.Sleep(11000); return 80; }
              Write(output, new { id = id, result = new { codexHome = Environment.CurrentDirectory, userAgent = "independent-fake", platformFamily = "windows", platformOs = "win32" } });
            } else if (method == "thread/start") {
              if (mode == "envelope") {
                var p = (Dictionary<string, object>)r["params"];
                if (((string)p["developerInstructions"]).Length != 16384) return 87;
                Thread.Sleep(3500);
                Write(output, new { method = "synthetic/padding", @params = new { padding = new string('x', 32768) } });
              }
              Write(output, new { id = id, result = new { thread = new { id = "synthetic-game" }, model = "fake", modelProvider = "none" } });
            } else if (method == "turn/start") {
              if (mode == "envelope") Thread.Sleep(4000);
              var p = (Dictionary<string, object>)r["params"];
              string prompt = (string)((Dictionary<string, object>)((object[])p["input"])[0])["text"];
              if (!prompt.StartsWith("fixture-", StringComparison.Ordinal) || prompt.Length > 100) return 85;
              Write(output, new { id = id, result = new { turn = new { id = "synthetic-turn", status = "inProgress", items = new object[0] } } });
              if (mode != "stubborn") {
                var item = new { type = "agentMessage", id = "answer", phase = "final_answer", text = Json.Serialize(new { decision = new { kind = "public_speech", text = prompt + "：准备好了🂡" } }) };
                Write(output, new { method = "turn/completed", @params = new { threadId = "synthetic-game", turn = new { id = "synthetic-turn", status = "completed", items = new[] { item } } } });
              }
            } else return 86;
          }
          if (mode == "stubborn" || role == "leaf") { Thread.Sleep(11000); return 80; }
          return 0;
        }
      } catch { return 82; }
    }
  }
}
