using System;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Runtime.InteropServices;

namespace Shiyu {
  // stdin: action LF previous revision LF UTF-8 JSON. No caller-supplied file paths.
  internal static class PlanWriter {
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
    const uint Pipe=3;
    static int Main(string[] args) {
      try {
        bool test=args.Length>0&&args[0]=="--verify";
        int index=test?2:0;
        string folder=test?PlanFiles.TestFolder(args[1]):PlanFiles.ProductionFolder;
        if(args.Length==index+1&&args[index]=="--folder") {
          using(var writer=new StreamWriter(Console.OpenStandardOutput(),PlanFiles.Utf8))writer.Write(folder);
          return 0;
        }
        if(args.Length==index+1){
          var files=new PlanFiles(folder);
          string cmd=args[index];
          object result;
          if(cmd=="--desktop")result=files.DesktopRunning();
          else if(cmd=="--sync-snapshot"&&GetFileType(GetStdHandle(-11))==Pipe&&GetFileType(GetStdHandle(-10))==Pipe){
            // Private parent/child pipe only. Never include this payload in MCP output.
            if(Console.ReadLine()!="snapshot")return 2;
            result=files.Snapshot(true);
          }else if(cmd=="--sync-finish"){
            using(var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8))
              result=files.Finish(PlanFiles.Json().Deserialize<PlanFiles.SyncResult>(input.ReadToEnd()),true);
          }else if(test&&cmd=="--sync-test-setup"){
            using(var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8))
              result=files.Configure(true,input.ReadLine(),input.ReadLine(),false).PublicInfo();
          }else return 2;
          using(var output=new StreamWriter(Console.OpenStandardOutput(),PlanFiles.Utf8))output.Write(PlanFiles.Json().Serialize(result));
          return 0;
        }
        if(args.Length!=index)return 2;
        using(var reader=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8)) {
          string action=reader.ReadLine(),expected=reader.ReadLine();
          if(!Regex.IsMatch(action,@"^[a-z_]{1,40}$")||!Regex.IsMatch(expected,@"^[a-f0-9]{64}$"))return 2;
          string next=reader.ReadToEnd();
          if(!next.StartsWith("{")||!next.EndsWith("}"))return 2;
          if(!test&&IsOpen(@"Local\ShiyuTimePlanner-ShiyuPlanner")&&!IsOpen(@"Local\ShiyuPlanner-Sync-v1"))return 4;
          Directory.CreateDirectory(folder);
          bool logged;
          if(!new PlanFiles(folder).Commit(expected,next,action,out logged))return 3;
          return logged?0:5;
        }
      }catch(Exception ex) {
        Console.Error.WriteLine(ex.GetType().Name);
        return 1;
      }
    }
    static bool IsOpen(string name) {
      Mutex m;
      if(!Mutex.TryOpenExisting(name,out m))return false;
      m.Dispose();
      return true;
    }
  }
}
