$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path "backend\.env")) {
    Copy-Item "backend\.env.example" "backend\.env"
    Write-Host "Created backend\.env from example. Running in local SQLite mode with no keys; Google/Mongo/Gemini are optional upgrades you can fill in later."
}

$venvPython = "backend\venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "Creating backend venv and installing requirements..."
    python -m venv backend\venv
    & $venvPython -m pip install --upgrade pip
    & $venvPython -m pip install -r backend\requirements.txt
}

if (-not (Test-Path "frontend\node_modules")) {
    Write-Host "Installing frontend packages..."
    Push-Location frontend
    npm install
    Pop-Location
}

Write-Host "Starting backend on http://127.0.0.1:8000 and website on http://127.0.0.1:5173"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$PSScriptRoot'; & '$venvPython' -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000"
Start-Sleep -Seconds 3
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$PSScriptRoot\frontend'; npm run dev -- --host 127.0.0.1 --port 5173"
Start-Sleep -Seconds 4
Start-Process "http://127.0.0.1:5173"
Write-Host "Now load/reload the chrome_extension folder at chrome://extensions, join Google Meet, and start recording from the extension."
