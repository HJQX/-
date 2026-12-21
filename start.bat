@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 ExamFlow 期末复习工作台...
python server.py
pause
