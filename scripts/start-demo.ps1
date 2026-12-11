<#
.SYNOPSIS
One-command local demo startup for Factory Commit (backend Docker stack + desktop app).
#>
param(
    [switch]$NoBuild,
    [switch]$WebOnly,
    [switch]$SkipSeed
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker is required. Install Docker Desktop first."
}

if (-not (Test-Path ".env")) {
    Write-Host "Creating .env from .env.example with local demo defaults..."
    $envText = Get-Content ".env.example" -Raw
    $jwt = -join ((48..57 + 97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
    $envText = $envText -replace 'JWT_SECRET=change-me-long-random', "JWT_SECRET=$jwt"
    $envText = $envText -replace 'change-me', 'demo-factory-local'
    Set-Content -Path ".env" -Value $envText -Encoding UTF8
}

if (-not (Test-Path "desktop\.env")) {
    Write-Host "Creating desktop\.env..."
    @"
VITE_API_BASE_URL=http://localhost:8000
VITE_WS_URL=ws://localhost:8000/ws
VITE_USE_MOCKS=false
"@ | Set-Content -Path "desktop\.env" -Encoding UTF8
}

if (-not $NoBuild) {
    Write-Host "Building backend image..."
    docker compose build api
}

Write-Host "Starting Postgres, RabbitMQ, and GreenMail..."
docker compose up -d postgres rabbitmq greenmail

Write-Host "Running Alembic migrations..."
docker compose --profile tools run --rm migrate

if (-not $SkipSeed) {
    Write-Host "Seeding demo data (skips cleanly if already seeded)..."
    docker compose --profile tools run --rm seed 2>$null
}

Write-Host "Starting API, orchestrator, and all domain agents..."
docker compose up -d api orchestrator agent-order agent-material agent-planning agent-monitoring agent-maintenance

Write-Host "Starting desktop application..."
Set-Location (Join-Path $Root "desktop")
if (-not (Test-Path "node_modules")) {
    npm.cmd ci
}
if ($WebOnly) {
    npm.cmd run dev:web
} else {
    npm.cmd run dev
}
