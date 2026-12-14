@echo off
chcp 65001 >nul
cd /d "%~dp0"
title EduProof - Local Demo
if not exist node_modules (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 goto failed
)
call npm run dev
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo EduProof could not start. Please check the message above.
pause
exit /b 1
