param([string]$BuildContext, [ValidatePattern('^\d+\.\d+\.\d+\.\d+$')][string]$CliVersion)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

function Invoke-Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker failed with exit code $LASTEXITCODE." }
}

$stack = @('compose', '-p', 'agentic-platformin',
    '-f', 'compose.yaml', '-f', 'compose.codex.yaml', '-f', 'compose.sso.yaml',
    '-f', 'compose.fastkore-cli-worker.yaml', '-f', 'compose.minio.yaml', '-f', 'compose.library.yaml', '-f', 'compose.freecad.yaml')
$cli = @('compose', '-p', 'fastkore-cli', '-f', 'deploy/compose.fastkore-cli-pilot.yaml')
$gpuDictation = $env:BRIDGE_DICTATION_URL -eq 'http://dictation:8000/transcriptions' -or
    (!$env:BRIDGE_DICTATION_URL -and (Test-Path -LiteralPath '.env') -and
     (Select-String -LiteralPath '.env' -Pattern '^\s*BRIDGE_DICTATION_URL\s*=\s*http://dictation:8000/transcriptions\s*$' -Quiet))
if ($gpuDictation) { $stack += @('-f', 'compose.dictation-gpu.yaml') }
$fridaEnabled = $env:FRIDA_MODEL_DIR -or ((Test-Path -LiteralPath '.env') -and (Select-String -LiteralPath '.env' -Pattern '^\s*FRIDA_MODEL_DIR\s*=\s*[^\s#]+' -Quiet))
if ($fridaEnabled) {
    $stack += @('-f', 'compose.frida.yaml')
    $device = $env:FRIDA_DEVICE
    if (!$device -and (Test-Path -LiteralPath '.env')) {
        $setting = Select-String -LiteralPath '.env' -Pattern '^\s*FRIDA_DEVICE\s*=\s*(cpu|cuda)\s*(?:#.*)?$' | Select-Object -Last 1
        if ($setting) { $device = $setting.Matches[0].Groups[1].Value }
    }
    if ($device -eq 'cpu') { $stack += @('-f', 'compose.frida-cpu.yaml') }
}
$buildStack = $stack
if ($BuildContext) {
    $contextPath = (Resolve-Path -LiteralPath $BuildContext).Path
    if (!(Test-Path -LiteralPath (Join-Path $contextPath 'Dockerfile') -PathType Leaf)) { throw 'Build context has no Dockerfile.' }
    $overridePath = Join-Path (Get-Location) 'work/deploy-build-context.json'
    @{ services = @{ app = @{ build = @{ context = $contextPath } }; codex = @{ build = @{ context = $contextPath } }; freecad = @{ build = @{ context = (Join-Path $contextPath "deploy/freecad") } } } } |
        ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $overridePath -Encoding utf8
    $buildStack = $stack + @('-f', $overridePath)
}
$previousCliVersion = $env:BRIDGE_FASTKORE_CLI_PACKAGE_VERSION
$appStopped = $false
try {
    Invoke-Docker info --format '{{.ServerVersion}}'
    if ($CliVersion) {
        if (!(Test-Path -LiteralPath "private/fastkore-cli-pilot/$CliVersion-sso/.agent-platform-import.json")) {
            throw 'Import the selected CLI package with Import-FastkoreCli.ps1 first.'
        }
        $env:BRIDGE_FASTKORE_CLI_PACKAGE_VERSION = $CliVersion
    } elseif (!$previousCliVersion) {
        $runningCli = Invoke-Docker ps --filter 'label=com.docker.compose.project=fastkore-cli' --filter 'label=com.docker.compose.service=cli' --format '{{.Image}}'
        if ($runningCli -match '^fastkore-cli:(\d+\.\d+\.\d+\.\d+)-sso$') {
            $env:BRIDGE_FASTKORE_CLI_PACKAGE_VERSION = $Matches[1]
        }
    }
    Invoke-Docker @stack config --quiet
    Invoke-Docker @cli config --quiet
    Invoke-Docker @buildStack build app codex freecad
    if ($gpuDictation) {
        Invoke-Docker @stack build dictation
        Invoke-Docker @stack up -d --no-deps --no-build --wait --wait-timeout 120 dictation
    }
    if ($fridaEnabled) {
        Invoke-Docker @stack build frida
        Invoke-Docker @stack up -d --no-deps --no-build frida
    }
    Invoke-Docker @cli build cli

    $activeJobs = @'
const {DatabaseSync} = require('node:sqlite');
const db = new DatabaseSync('/data/state.sqlite', {readOnly:true});
const jobs = db.prepare('SELECT payload FROM runs').all().map(r=>JSON.parse(r.payload));
console.log(jobs.filter(r=>r.status==='running'||r.status==='queued').length);
db.close();
'@
    $active = Invoke-Docker @stack exec -T app node -e $activeJobs
    if ([string]$active -ne '0') {
        throw "There are active or queued jobs ($active). Run this update again after they finish."
    }

    Invoke-Docker volume create fastkore_cli_ticket_socket
    Invoke-Docker @stack stop --timeout 30 app
    $appStopped = $true
    Invoke-Docker @cli up -d --no-build --wait --wait-timeout 90 cli
    Invoke-Docker @stack up -d --no-build --wait --wait-timeout 120 app codex freecad
    $appStopped = $false

    $verify = @'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FastkoreCli } from './dist/server/fastkore-cli.js';
const source = readFileSync('./dist/server/fastkore.js','utf8');
assert.match(source,/ticketRoles/);
assert.match(source,/maxTicketResponseBytes\s*=\s*64\s*\*\s*1024/);
const cli = new FastkoreCli(process.env.BRIDGE_FASTKORE_CLI_SOCKET);
const catalog = await cli.describe();
assert.equal(catalog.ok,true);
console.log(JSON.stringify({rolesSupported:true,ssoLimitBytes:65536,cliReady:true}));
'@
    Invoke-Docker @stack exec -T app node --input-type=module -e $verify
    Invoke-Docker @stack ps
    Invoke-Docker @cli ps
} finally {
    if ($appStopped) {
        Write-Warning 'Update failed after stopping the app. Attempting to start it again.'
        & docker @stack up -d --no-build app
    }
    $env:BRIDGE_FASTKORE_CLI_PACKAGE_VERSION = $previousCliVersion
}
