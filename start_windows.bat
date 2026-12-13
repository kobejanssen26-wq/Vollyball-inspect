@echo off
REM Eerste keer: maakt een virtuele omgeving en installeert alles. Daarna start het meteen.
cd /d %~dp0
if not exist .venv (
  py -3 -m venv .venv || (echo Python 3.10+ is nodig: https://www.python.org/downloads/ & pause & exit /b 1)
  call .venv\Scripts\activate.bat
  python -m pip install --upgrade pip
  pip install -r requirements.txt
) else (
  call .venv\Scripts\activate.bat
)
python run.py
pause
