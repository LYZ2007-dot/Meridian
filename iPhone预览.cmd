@echo off
setlocal
node.exe "%~dp0preview-ios.js" --lan
if errorlevel 1 pause
              endlocal
