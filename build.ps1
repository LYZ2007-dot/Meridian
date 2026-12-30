param([switch]$Verify, [switch]$WriterOnly)
$ErrorActionPreference = 'Stop'
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe=Join-Path $PSScriptRoot 'Meridian.exe'
$writer=Join-Path $PSScriptRoot 'mcp\PlanWriter.exe'

function Assert-OutputAvailable([string]$FilePath) {
  $processName=[IO.Path]::GetFileNameWithoutExtension($FilePath)
  foreach($process in (Get-Process -Name $processName -ErrorAction SilentlyContinue)){
    if($process.Path -eq $FilePath){
      throw "无法覆盖 $FilePath（PID $($process.Id)）。请先关闭该窗口或等待进程退出后再编译。"
    }
  }
}

function Build-PlanWriter {
  & $compiler /nologo /optimize+ /codepage:65001 /target:exe /platform:x64 /reference:System.Net.Http.dll /reference:System.Security.dll /reference:System.Web.Extensions.dll "/out:$writer" "$PSScriptRoot\src\PlanFiles.cs" "$PSScriptRoot\mcp\PlanWriter.cs"
  if($LASTEXITCODE){throw 'MCP writer compilation failed'}
}

if($WriterOnly -and $Verify){throw 'Choose either -WriterOnly or -Verify'}
if(!$Verify -and !$WriterOnly){Assert-OutputAvailable $exe}
Assert-OutputAvailable $writer
if($WriterOnly){Build-PlanWriter; return}

$cache=Join-Path ([IO.Path]::GetTempPath()) 'ShiyuPlanner-build-1218'
$version='1.0.3537.50'
$zip=Join-Path $cache "webview-$version.zip"
$sdk=Join-Path $cache 'sdk'
$null=New-Item -Path $cache -ItemType Directory -Force
if(!(Test-Path -LiteralPath $zip)){
  Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $zip
}
if((Get-FileHash -LiteralPath $zip).Hash -ne '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA'){throw 'Unexpected WebView2 SDK package digest'}
Expand-Archive -LiteralPath $zip -DestinationPath $sdk -Force
$lib=Join-Path $sdk 'lib\net462'
$core=Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'
$forms=Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'
$loader=Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'
Push-Location -LiteralPath $PSScriptRoot
try{
  node build.js
  if($LASTEXITCODE){throw 'Build failed'}
  $name='Meridian'
  $files=@("src\Windows.cs","src\AiHost.cs","src\PlanFiles.cs","src\CloudAccount.cs","src\CloudSocket.cs")
  if($Verify){
    $exe=Join-Path $cache 'verify.exe'
    $files=@('/define:VERIFY','src\Windows.cs','src\AiHost.cs','tests\AiHostTests.cs','src\PlanFiles.cs','src\CloudAccount.cs','src\CloudSocket.cs','tests\SmokeTests.cs','tests\SyncTests.cs')
  }
  $options=@('/nologo','/optimize+','/codepage:65001','/target:winexe','/platform:x64',"/out:$exe",'/win32icon:src\Shiyu.ico','/win32manifest:src\Windows.manifest',
    '/reference:System.Net.Http.dll','/reference:System.Security.dll','/reference:System.Web.Extensions.dll',
    '/reference:System.dll','/reference:System.Core.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',"/reference:$core","/reference:$forms",
    "/resource:$core,Microsoft.Web.WebView2.Core.dll","/resource:$forms,Microsoft.Web.WebView2.WinForms.dll","/resource:$loader,WebView2Loader.dll",
    "/resource:$name.html,planner.html",'/resource:src\LICENSE-WebView2.txt,LICENSE-WebView2.txt',
    '/resource:src\icons\sundial.ico,icon-sundial.ico','/resource:src\icons\sunbeam.ico,icon-sunbeam.ico',
    '/resource:src\icons\linen.ico,icon-linen.ico','/resource:src\icons\washi.ico,icon-washi.ico')
  & $compiler @options @files
  if($LASTEXITCODE){throw 'C# compilation failed'}
  Build-PlanWriter
  if($Verify){
    $report=Join-Path $cache 'verify.txt'
    $runId=[Guid]::NewGuid().ToString('N')
    foreach($phase in @('setup','restart')){
      'Pending' | Set-Content -LiteralPath $report
      $proc=Start-Process -FilePath $exe -WindowStyle Hidden -ArgumentList @($runId,$phase) -PassThru
      if(!$proc.WaitForExit(25000)){ $proc.Kill(); throw 'Program test timeout' }
      $status=Get-Content -Raw -LiteralPath $report
      if(!$status.StartsWith('PASS')){throw $status}
      Write-Output $status
    }
  }
  Write-Output $exe
}finally{
  Pop-Location
}
