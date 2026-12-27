// Self-built CLI fixture: stdin/JSON/EOF only, no network or model access.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public static class ClaudeCodeNativeFixture {
  public static int Main(string[] args) {
    try {
      if (args.Length != 16 || args[0] != "--print" || args[1] != "--input-format=stream-json"
        || args[2] != "--output-format=stream-json" || args[6] != "--tools="
        || args[5] != "--safe-mode" || !args[14].StartsWith("--session-id=")) return 82;
      string session = args[14].Substring("--session-id=".Length), mode = Environment.GetEnvironmentVariable("TG_CLAUDE_FIXTURE");
      var json = new JavaScriptSerializer();
      using (var watchdog = new Timer(_ => Environment.Exit(85), null, 10000, Timeout.Infinite))
      using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
      using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
        var message = (Dictionary<string, object>)json.DeserializeObject(input.ReadLine());
        if ((string)message["type"] != "user" || (string)message["session_id"] != session) return 83;
        File.WriteAllText("synthetic-input.txt", (string)((Dictionary<string, object>)message["message"])["content"], new UTF8Encoding(false));
        output.WriteLine(json.Serialize(new { type = "system", subtype = "init", session_id = session })); output.Flush();
        if (mode == "hang") { Thread.Sleep(9000); return 84; }
        if (mode == "flood") { output.Write(new string('x', 262145)); output.Flush(); Thread.Sleep(9000); return 84; }
        var intermediate = mode == "stream_heavy" ? new string('a', 68 * 1024) : "This intermediate text must never be published.";
        int eventCount = mode == "stream_heavy" ? 8 : 1;
        for (int i = 0; i < eventCount; i++) {
          output.WriteLine(json.Serialize(new { type = "assistant", message = new { content = intermediate } }));
        }
        output.WriteLine(json.Serialize(new { type = "result", subtype = "success", is_error = false,
          session_id = mode == "wrong_session" ? "foreign" : session, permission_denials = new object[0],
          result = mode == "oversize_result" ? new string('b', 64 * 1024) : null,
          structured_output = new { decision = new { kind = "public_speech", text = "合成回复：筹码还没动，气势已经拉满。" } } }));
        output.Flush(); input.ReadToEnd();
        if (mode == "managed_end") Thread.Sleep(1500);
        return mode == "nonzero" ? 7 : 0;
      }
    } catch { return 81; }
  }
}
