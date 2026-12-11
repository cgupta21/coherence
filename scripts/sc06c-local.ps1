param(
  [Parameter(Mandatory)] [ValidatePattern('^[a-z0-9]+(-[a-z0-9]+)*$')] [string] $Evidence,
  [ValidatePattern('^[a-z0-9]+(-[a-z0-9]+)*$')] [string] $FromEvidence,
  [string] $PgBin = 'C:\Program Files\PostgreSQL\18\bin',
  [ValidateRange(1024,65535)] [int] $Port = 24963,
  [ValidateRange(0,200)] [int] $Rounds = 26,
  [ValidatePattern('^(2|5|10)(,(2|5|10))*$')] [string] $Counts = '2,5,10',
  [ValidateSet('paired','doc','note')] [string] $Rooms = 'paired',
  [ValidateRange(100,15000)] [int] $PaceMs = 650,
  [ValidateRange(0,120000)] [int] $IdleMs = 33000,
  [switch] $Storage,
  [switch] $Regressions,
  [ValidateSet('all','lifecycle')] [string] $RegressionSuite = 'all',
  [switch] $Pressure,
  [switch] $Packaging,
  [switch] $OpenLoop,
  [switch] $Constrained,
  [switch] $Burst,
  [switch] $Compression,
  [switch] $SingleAdmission
)
$ErrorActionPreference = 'Stop'
if (([int]$Storage.IsPresent + [int]$Regressions.IsPresent + [int]$Pressure.IsPresent + [int]$Packaging.IsPresent) -gt 1) { throw 'Select one native fixture.' }
if ($Burst -and !$OpenLoop) { throw 'Burst qualification requires fixed-rate offers.' }
if ($FromEvidence -and (!$OpenLoop -or $Storage -or $Regressions -or $Pressure -or $Packaging)) { throw 'A continuation measures open-loop editing in previously verified browser rooms.' }
$sc06cRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sc06cData = Join-Path $sc06cRoot ".cache\sc06c-pg-$Evidence"
if (Test-Path -LiteralPath $sc06cData) { throw 'Choose a fresh evidence label.' }
$sc06cDatabase = if ($Packaging) { 'coherence_sc06d2_package' } else { 'coherence_sc06c_load' }
$sc06cUri = "postgresql://sc06c@127.0.0.1:${Port}/$sc06cDatabase"
$sc06cVariables = @{
  NODE_ENV = 'test'
  DATABASE_URL = ''
  SC06C_TEST_DATABASE_URL = $sc06cUri
  TEST_DATABASE_URL = $sc06cUri
  PG_SESSION_URL = ''
  PGSSL = 'false'
  PGCONNECT_TIMEOUT = '6'
  PG_POOL_MAX = '10'
  PG_IDLE_TIMEOUT_MS = '30000'
  SC06C_EVIDENCE = $Evidence
  SC06D1_FROM_EVIDENCE = $FromEvidence
  SC06C_ROUNDS = [string]$Rounds
  SC06C_COUNTS = $Counts
  SC06C_ROOMS = $Rooms
  SC06C_PACE_MS = [string]$PaceMs
  SC06C_IDLE_MS = [string]$IdleMs
  SC06C_OPEN_LOOP = if ($OpenLoop) { '1' } else { '' }
  SC06D1_CONSTRAINED = if ($Constrained) { '1' } else { '' }
  SC06D1_BURST = if ($Burst) { '1' } else { '' }
  SC06D1_SINGLE_ADMISSION = if ($SingleAdmission) { '1' } else { '' }
  SC05B_PG_TEST_URL = ''
  SC05C_PG_TEST_URL = ''
  SC05E_PG_TEST_URL = ''
  COHERENCE_EXPERIMENTAL_AUTHORITY = '1'
}
$sc06cPrevious = @{}
$sc06cStarted = $false

function Invoke-Sc06cPostgres {
  param([string] $Action, [string[]] $Arguments)
  $sc06cCtlOutput = Join-Path $sc06cData "$Action.stdout"
  $sc06cCtlError = Join-Path $sc06cData "$Action.stderr"
  $sc06cCtl = Start-Process -FilePath (Join-Path $PgBin 'pg_ctl.exe') -ArgumentList $Arguments -WindowStyle Hidden `
    -PassThru -RedirectStandardOutput $sc06cCtlOutput -RedirectStandardError $sc06cCtlError
  if (!$sc06cCtl.WaitForExit(20000) -or $sc06cCtl.ExitCode -ne 0) {
    Get-Content -LiteralPath $sc06cCtlError
    throw "Could not $Action the SC-06C PostgreSQL test cluster."
  }
}

try {
  foreach ($sc06cName in $sc06cVariables.Keys) {
    $sc06cPrevious[$sc06cName] = [Environment]::GetEnvironmentVariable($sc06cName, 'Process')
    [Environment]::SetEnvironmentVariable($sc06cName, $sc06cVariables[$sc06cName], 'Process')
  }
  if ($FromEvidence) {
    $sc06cSource = Join-Path $sc06cRoot ".cache\sc06c-pg-$FromEvidence"
    $sc06cState = & (Join-Path $PgBin 'pg_controldata.exe') $sc06cSource
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $sc06cRoot ".cache\sc06c-$FromEvidence.json")) -or
        (Test-Path -LiteralPath (Join-Path $sc06cSource 'postmaster.pid')) -or
        !($sc06cState -match '^Database cluster state:\s+shut down\s*$')) { throw 'The source must be a stopped local benchmark cluster with a saved report.' }
    Copy-Item -LiteralPath $sc06cSource -Destination $sc06cData -Recurse
  } else {
    & (Join-Path $PgBin 'initdb.exe') --pgdata=$sc06cData --username=sc06c --auth=trust --no-locale --encoding=UTF8 --no-sync
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the disposable PostgreSQL cluster.' }
  }
  $sc06cQuotedData = '"{0}"' -f $sc06cData
  $sc06cQuotedLog = '"{0}"' -f (Join-Path $sc06cData 'server.log')
  $sc06cServerOptions = '"-h 127.0.0.1 -p {0} -c max_connections=30 -c shared_buffers=32MB"' -f $Port
  Invoke-Sc06cPostgres -Action 'start' -Arguments @('-D',$sc06cQuotedData,'-l',$sc06cQuotedLog,'-o',$sc06cServerOptions,'-w','-t','15','start')
  $sc06cStarted = $true
  if (!$FromEvidence) {
    & (Join-Path $PgBin 'createdb.exe') -w -h 127.0.0.1 -p $Port -U sc06c $sc06cDatabase
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the disposable PostgreSQL database.' }
  }
  Push-Location -LiteralPath (Join-Path $sc06cRoot 'server')
  try {
    if ($Constrained) {
      bun --no-env-file scripts/build-authority.ts
      if ($LASTEXITCODE -ne 0) { throw 'Could not verify the packaged authority compiler.' }
    }
    if ($Packaging) { bun --no-env-file test/sc06d2-packaging.ts }
    elseif ($Storage) { bun --no-env-file test/sc06c-storage.ts }
    elseif ($Regressions) {
      $env:TEST_DATABASE_URL = ''
      $sc06cFixtures = @(
        @{ Variable = 'SC05B_PG_TEST_URL'; File = 'test/command-realtime.test.ts'; Database = 'coherence_sc05b_realtime' },
        @{ Variable = 'SC05C_PG_TEST_URL'; File = 'test/command-offline.test.ts'; Database = 'coherence_sc05b_offline' },
        @{ Variable = 'SC05E_PG_TEST_URL'; File = 'test/history-lifecycle.test.ts'; Database = 'coherence_sc05b_lifecycle' }
      )
      foreach ($fixture in $sc06cFixtures) {
        if ($RegressionSuite -eq 'lifecycle' -and $fixture.Variable -ne 'SC05E_PG_TEST_URL') { continue }
        & (Join-Path $PgBin 'createdb.exe') -w -h 127.0.0.1 -p $Port -U sc06c $fixture.Database
        if ($LASTEXITCODE -ne 0) { throw 'Could not create a native regression database.' }
        [Environment]::SetEnvironmentVariable($fixture.Variable, "postgresql://sc06c@127.0.0.1:${Port}/$($fixture.Database)", 'Process')
        bun --no-env-file test --test-name-pattern "native PostgreSQL" $fixture.File
        if ($LASTEXITCODE -ne 0) { throw "Native regression failed in $($fixture.File)." }
      }
    }
    elseif (!$FromEvidence) {
      bun --no-env-file test/sc06c-seed.ts
      if ($LASTEXITCODE -eq 0 -and $Pressure) { bun --no-env-file test/sc06d1-pressure.ts }
    }
    if ($LASTEXITCODE -ne 0) { throw 'SC-06C backend fixture failed.' }
  }
  finally { Pop-Location }
  if (!$Storage -and !$Regressions -and !$Pressure -and !$Packaging) {
    Push-Location -LiteralPath (Join-Path $sc06cRoot 'client')
    try {
      node node_modules/tsx/dist/cli.mjs test/anchored-load-browser.ts
      if ($LASTEXITCODE -ne 0) { throw 'SC-06C browser qualification failed.' }
    }
    finally { Pop-Location }
    if ($Compression) {
      Push-Location -LiteralPath (Join-Path $sc06cRoot 'server')
      try {
        bun --no-env-file test/sc06c-storage.ts
        if ($LASTEXITCODE -ne 0) { throw 'SC-06C compression and storage probe failed.' }
      }
      finally { Pop-Location }
    }
  }
}
finally {
  try {
    if ($sc06cStarted) {
      Invoke-Sc06cPostgres -Action 'stop' -Arguments @('-D',$sc06cQuotedData,'-m','fast','-w','-t','15','stop')
    }
  }
  finally {
    foreach ($sc06cName in $sc06cPrevious.Keys) {
      [Environment]::SetEnvironmentVariable($sc06cName, $sc06cPrevious[$sc06cName], 'Process')
    }
  }
}
