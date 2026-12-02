@echo off
cd /d "%~dp0"
echo ==========================================
echo   Flashlink Studio - Vercel Production
echo ==========================================
where vercel >nul 2>nul
if errorlevel 1 (
  echo Vercel CLI belum terpasang.
  echo Jalankan: npm install -g vercel
  echo Lalu: vercel login
  pause
  exit /b 1
)
echo Deploying folder ini ke Vercel production...
vercel --prod
if errorlevel 1 (
  echo.
  echo Deploy gagal. Baca pesan error di atas.
) else (
  echo.
  echo Deploy selesai. Buka URL production dari output Vercel.
)
pause
