using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Security.Cryptography;

namespace Shiyu {
  // Both the WebView host and the short-lived MCP writer use this commit path.
  // Nothing about the lock, revision or audit trail is part of the v1 backup.
  internal sealed class PlanFiles {
    internal const int MaxChars=20*1024*1024;
    internal static readonly Encoding Utf8=new UTF8Encoding(false,true);
    internal static string ProductionFolder {
      get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ShiyuPlanner"); }
    }
    internal static string TestFolder(string id) {
      return Path.Combine(Path.GetTempPath(),"ShiyuPlanner-build-1218","verify-"+Guid.ParseExact(id,"N").ToString("N"));
    }
    readonly string folder, file;
    internal PlanFiles(string root) {
      folder=root;
      file=Path.Combine(root,"plan.json");
    }
    internal string Read() {
      try {
        using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
        using(var reader=new StreamReader(stream,Utf8)) {
          if(stream.Length>MaxChars*4L)throw new InvalidDataException();
          string value=reader.ReadToEnd();
          if(value.Length==0||value.Length>MaxChars)throw new InvalidDataException();
          return value;
        }
      }catch(FileNotFoundException){return "";}
    }
    internal static string Revision(string text) {
      using(var sha=SHA256.Create())
        return BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(text))).Replace("-","").ToLowerInvariant();
    }
    FileStream Lock() {
      for(int attempt=0;;attempt++) {
        try {
          return new FileStream(Path.Combine(folder,"plan.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
        }catch(IOException) {
          if(attempt>=80)throw;
          Thread.Sleep(15);
        }
      }
    }
    internal bool Commit(string expected,string text,string operation,out bool logged) {
      logged=false;
      if(String.IsNullOrEmpty(text)||text.Length>MaxChars)throw new InvalidDataException();
      using(Lock()) {
        string before=Read();
        if((operation==null?before:Revision(before))!=expected)return false;
        if(before==text)return true;
        string tmp=file+".writing";
        using(var stream=new FileStream(tmp,FileMode.Create,FileAccess.Write,FileShare.None)) {
          byte[] bytes=Utf8.GetBytes(text);
          stream.Write(bytes,0,bytes.Length);
          stream.Flush(true);
        }
        if(before.Length==0)File.Move(tmp,file);
        else File.Replace(tmp,file,Path.Combine(folder,"plan.previous.json"));
        if(operation!=null) {
          // Record only committed actions, never titles or notes. A failed log
          // append must not lead a client to retry an already completed create.
          try {
            string record=DateTime.UtcNow.ToString("o")+"\t"+operation+"\t"+expected+"\t"+Revision(text)+"\n";
            File.AppendAllText(Path.Combine(folder,"mcp-history.log"),record,Utf8);
            logged=true;
          }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        return true;
      }
    }
  }
}
