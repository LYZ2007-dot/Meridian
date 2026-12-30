using System;
using System.IO;
using System.Diagnostics;
using System.Collections.Generic;
using Shiyu;

// Same PlanFiles calls as Windows.PlanStore. This program has no production path.
class DiskProbe {
  static void Main(string[] args) {
    string dir=PlanFiles.TestFolder(Guid.NewGuid().ToString("N"));
    var files=new PlanFiles(dir);
    string a=File.ReadAllText(args[0]), b=File.ReadAllText(args[1]);
    var read=new List<double>();
    var write=new List<double>();
    bool logged;
    if(!files.Commit("",a,null,out logged))throw new IOException();
    for(int i=0;i<5;i++) {
      var timer=Stopwatch.StartNew();
      string current=files.ReadLocked();
      read.Add(timer.Elapsed.TotalMilliseconds);
      if(current!=(i%2==0?a:b))throw new IOException();
      timer.Restart();
      if(!files.Commit(current,i%2==0?b:a,null,out logged))throw new IOException();
      write.Add(timer.Elapsed.TotalMilliseconds);
    }
    if(files.ReadLocked()!=b||File.ReadAllText(Path.Combine(dir,"plan.previous.json"))!=a)throw new IOException();
    Console.WriteLine(PlanFiles.Json().Serialize(new {read,write}));
  }
}
