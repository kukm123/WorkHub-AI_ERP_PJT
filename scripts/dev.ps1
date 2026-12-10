# 로컬 기동 (Windows PowerShell): .\scripts\dev.ps1 [-Reset] [-Test]
# 구현 시점: Phase 0
param([switch]$Reset, [switch]$Test, [int]$Port = 8000)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not (Test-Path .env)) { Copy-Item .env.example .env; Write-Host ".env 를 .env.example 에서 만들었습니다." }
if ($Reset -and (Test-Path data\dev.json)) { Remove-Item data\dev.json; Write-Host "개발 데이터를 지웠습니다(시드로 다시 시작)." }
Set-Location backend
if ($Test) { python -m pytest -q; exit $LASTEXITCODE }
Write-Host "http://localhost:$Port"
python -m uvicorn app.main:create_app --factory --reload --port $Port
