@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%~dp0runtime\node.exe" (
  echo Bundled Node.js is missing. Extract the complete candidate ZIP and retry. 1>&2
  exit /b 2
)
"%~dp0runtime\node.exe" "%~dp0tests\verify-windows-candidate.mjs"
exit /b %ERRORLEVEL%
