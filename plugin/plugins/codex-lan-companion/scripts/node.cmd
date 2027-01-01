@echo off
setlocal
if defined CODEX_LAN_NODE (
  set "NODE_COMMAND=%CODEX_LAN_NODE%"
) else (
  set "NODE_COMMAND=node"
)
if /I "%NODE_COMMAND%"=="node" (
  where node >nul 2>&1
  if errorlevel 1 (
    echo codex-lan-companion: Node.js was not found in PATH. 1>&2
    exit /b 127
  )
)
"%NODE_COMMAND%" %*
exit /b %ERRORLEVEL%
