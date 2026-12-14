# Nolo CLI installer for Windows x64 (no Node.js or npm required).
# Usage:
#   irm https://nolo.chat/install-nolo.ps1 | iex
#   $env:NOLO_INSTALL_CHANNEL='alpha'; irm https://us.nolo.chat/install-nolo.ps1 | iex
#
# What it does:
#   1. Downloads the prebuilt Windows bundle tarball (nolo-win32-x64.tar.gz).
#   2. Extracts it into an immutable build directory under
#      %USERPROFILE%\.nolo\nolo-win32-x64.versions\build.<id>\
#   3. Ensures a pinned signed Bun runtime exists under %USERPROFILE%\.nolo\runtime\
#      (or runs legacy nolo.exe when installing older pinned versions), validates `-v`,
#      and atomically writes `nolo.cmd` and `nolo` (Git Bash) shims into
#      %USERPROFILE%\.nolo\bin (or $env:NOLO_INSTALL_DIR).
#   4. Adds that bin directory to the User PATH (idempotent) unless
#      $env:NOLO_NO_MODIFY_PATH='1'.
#
# Environment overrides:
#   NOLO_INSTALL_REPO         download base URL (default https://nolo.chat)
#   NOLO_INSTALL_MIRROR_REPO  fallback mirror base URL
#   NOLO_INSTALL_TARBALL_URL  full tarball URL override (disables fallback)
#   NOLO_INSTALL_CHANNEL      release channel: 'latest' (default) or 'alpha'
#   NOLO_CLI_VERSION          pin a specific version (e.g. 0.266.0)
#   NOLO_INSTALL_DIR          install dir for shims (default ~/.nolo/bin)
#   INSTALL_DIR               legacy alias for NOLO_INSTALL_DIR
#   NOLO_NO_MODIFY_PATH=1     skip modifying User PATH

$ErrorActionPreference = 'Stop'

# Channel default marker: scripts/release/cliBinaryPublishPlan.ts replaces
# "latest" with "alpha" when generating install-nolo-alpha.ps1. Keep this
# exact single line and do not duplicate it in this file.
$NoloInstallChannel = if ($env:NOLO_INSTALL_CHANNEL) { $env:NOLO_INSTALL_CHANNEL } else { "latest" }

if ($NoloInstallChannel -ne 'latest' -and $NoloInstallChannel -ne 'alpha') {
    Write-Error "Error: NOLO_INSTALL_CHANNEL must be 'latest' or 'alpha' (got '$NoloInstallChannel')."
    exit 1
}

$UserHome = $env:USERPROFILE
if (-not $UserHome) {
    $UserHome = $HOME
}
if (-not $UserHome) {
    Write-Error "Error: USERPROFILE/HOME is not set; cannot decide where to install nolo."
    exit 1
}

$Arch = $env:PROCESSOR_ARCHITECTURE
$Wow64Arch = $env:PROCESSOR_ARCHITEW6432
if ($Wow64Arch) { $Arch = $Wow64Arch }
switch -Regex ($Arch) {
    '^(AMD64|x64)$' {
        $TarballStem = 'nolo-win32-x64'
        $ExtractSubdir = 'nolo-win32-x64'
    }
    '^ARM64$' {
        Write-Host "Note: Windows ARM64 detected; installing x64 binary (runs via Windows x64 emulation)."
        $TarballStem = 'nolo-win32-x64'
        $ExtractSubdir = 'nolo-win32-x64'
    }
    default {
        Write-Error "This installer requires 64-bit Windows (detected '$Arch'). Use npm instead: npm install -g nolo-cli"
        exit 1
    }
}

$TarExe = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $TarExe)) {
    $TarCmd = Get-Command tar.exe -ErrorAction SilentlyContinue
    if (-not $TarCmd) {
        Write-Error "Error: tar.exe is required (built into Windows 10 1803+ and Windows 11)."
        exit 1
    }
    $TarExe = $TarCmd.Source
}

$CurlExe = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $CurlExe)) {
    $CurlCmd = Get-Command curl.exe -ErrorAction SilentlyContinue
    $CurlExe = if ($CurlCmd) { $CurlCmd.Source } else { $null }
}

$RepoBase = if ($env:NOLO_INSTALL_REPO) { $env:NOLO_INSTALL_REPO.TrimEnd('/') } else { 'https://nolo.chat' }

if ($NoloInstallChannel -eq 'alpha') {
    $TarballName = "$TarballStem-alpha.tar.gz"
} else {
    $TarballName = "$TarballStem.tar.gz"
}

if ($env:NOLO_CLI_VERSION) {
    $TarballName = "$TarballStem-$($env:NOLO_CLI_VERSION).tar.gz"
    Write-Host "Pinned nolo version: $($env:NOLO_CLI_VERSION)"
}

$SourceUrls = @()
if ($env:NOLO_INSTALL_TARBALL_URL) {
    $SourceUrls += $env:NOLO_INSTALL_TARBALL_URL
} else {
    $PrimaryUrl = "$RepoBase/public/downloads/$TarballName"
    $SourceUrls += $PrimaryUrl
    if ($env:NOLO_INSTALL_MIRROR_REPO) {
        $FallbackUrl = "$($env:NOLO_INSTALL_MIRROR_REPO.TrimEnd('/'))/public/downloads/$TarballName"
    } elseif ($RepoBase -eq 'https://nolo.chat') {
        $FallbackUrl = "https://us.nolo.chat/public/downloads/$TarballName"
    } else {
        $FallbackUrl = "https://nolo.chat/public/downloads/$TarballName"
    }
    if ($FallbackUrl -ne $PrimaryUrl) {
        $SourceUrls += $FallbackUrl
    }
}

$BinDir = if ($env:NOLO_INSTALL_DIR) {
    $env:NOLO_INSTALL_DIR.TrimEnd('\', '/')
} elseif ($env:INSTALL_DIR) {
    $env:INSTALL_DIR.TrimEnd('\', '/')
} else {
    Join-Path (Join-Path $UserHome '.nolo') 'bin'
}
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$NoloRoot = Join-Path $UserHome '.nolo'
$VersionsDir = Join-Path $NoloRoot "$ExtractSubdir.versions"
New-Item -ItemType Directory -Force -Path $VersionsDir | Out-Null

$BuildId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$ExtractDir = Join-Path $VersionsDir "build.$BuildId"
New-Item -ItemType Directory -Force -Path $ExtractDir | Out-Null

$CacheRoot = if ($env:NOLO_CACHE_DIR) { $env:NOLO_CACHE_DIR } else { Join-Path $NoloRoot 'cache' }
$DownloadsDir = Join-Path $CacheRoot 'downloads'
New-Item -ItemType Directory -Force -Path $DownloadsDir | Out-Null
$TarballPath = Join-Path $DownloadsDir "$TarballStem-$BuildId.tar.gz"

$Downloaded = $false
for ($i = 0; $i -lt $SourceUrls.Count; $i++) {
    $Url = $SourceUrls[$i]
    Write-Host "Downloading nolo from $Url..."
    try {
        if ($CurlExe) {
            & $CurlExe -fL --progress-bar --connect-timeout 20 --max-time 600 --speed-limit 1024 --speed-time 30 $Url -o $TarballPath
            if ($LASTEXITCODE -ne 0) {
                throw "curl exited with code $LASTEXITCODE"
            }
        } else {
            Invoke-WebRequest -Uri $Url -OutFile $TarballPath -UseBasicParsing
        }
        & $TarExe -tzf $TarballPath *> $null
        if ($LASTEXITCODE -ne 0) {
            throw "archive verification failed"
        }
        $Downloaded = $true
        break
    } catch {
        Remove-Item -Force -ErrorAction SilentlyContinue $TarballPath
        if ($i -lt ($SourceUrls.Count - 1)) {
            Write-Host "Source unavailable ($($_.Exception.Message)), trying the next mirror..."
        } else {
            Write-Error "Error: download failed from $Url ($($_.Exception.Message))"
            exit 1
        }
    }
}

if (-not $Downloaded) {
    Write-Error "Error: failed to download nolo."
    exit 1
}

& $TarExe -xzf $TarballPath -C $ExtractDir
if ($LASTEXITCODE -ne 0) {
    Write-Error "Error: failed to extract $TarballPath"
    exit 1
}
Remove-Item -Force -ErrorAction SilentlyContinue $TarballPath

$EntryJs = Join-Path $ExtractDir 'index.js'
$BinaryPath = Join-Path $ExtractDir 'nolo.exe'
$IsSplitJs = Test-Path $EntryJs

if (-not $IsSplitJs -and -not (Test-Path $BinaryPath)) {
    Write-Error "Error: extracted index.js or nolo.exe not found in $ExtractDir"
    exit 1
}

$BunExe = $null
if ($IsSplitJs) {
    $BunVersion = '1.4.4'
    $PkgJsonPath = Join-Path $ExtractDir 'package.json'
    if (Test-Path $PkgJsonPath) {
        try {
            $PkgData = Get-Content -Raw $PkgJsonPath | ConvertFrom-Json
            if ($PkgData.bunVersion -and ($PkgData.bunVersion -match '^\d+\.\d+\.\d+')) {
                $BunVersion = $PkgData.bunVersion
            }
        } catch {
            # Fall back to default pinned Bun version.
        }
    }
    $RuntimeDir = Join-Path $NoloRoot 'runtime'
    $LegacyBunExe = Join-Path $RuntimeDir 'bun.exe'
    $VersionedBunExe = Join-Path (Join-Path $RuntimeDir "bun-$BunVersion") 'bun.exe'
    $BunExe = if ($env:NOLO_BUN_EXE) { $env:NOLO_BUN_EXE } else { $VersionedBunExe }

    $BunReady = $false
    $ProbeCandidates = if ($env:NOLO_BUN_EXE) { @($BunExe) } else { @($VersionedBunExe, $LegacyBunExe) }
    foreach ($Candidate in $ProbeCandidates) {
        if (-not (Test-Path $Candidate)) { continue }
        try {
            $DetectedVer = (& $Candidate --version 2>$null | Select-Object -First 1).ToString().Trim()
            if ($LASTEXITCODE -eq 0 -and ($env:NOLO_BUN_EXE -or $DetectedVer -eq $BunVersion)) {
                $BunExe = $Candidate
                $BunReady = $true
                break
            }
        } catch {
            # Probe next candidate.
        }
    }

    if (-not $BunReady) {
        $BunParentDir = Split-Path -Parent $BunExe
        New-Item -ItemType Directory -Force -Path $BunParentDir | Out-Null
        $BunUrls = @(
            "$RepoBase/public/downloads/bun-windows-x64.zip",
            "https://github.com/oven-sh/bun/releases/download/bun-v$BunVersion/bun-windows-x64.zip"
        )
        $BunZip = Join-Path $DownloadsDir "bun-windows-x64-$BuildId.zip"
        $BunStage = Join-Path $RuntimeDir "stage.$BuildId"
        try {
            $BunDownloaded = $false
            foreach ($BunUrl in $BunUrls) {
                Write-Host "Downloading signed Bun runtime from $BunUrl..."
                try {
                    if ($CurlExe) {
                        & $CurlExe -fL --progress-bar --connect-timeout 20 --max-time 600 --speed-limit 1024 --speed-time 30 $BunUrl -o $BunZip
                        if ($LASTEXITCODE -ne 0) { throw "curl exited with code $LASTEXITCODE" }
                    } else {
                        Invoke-WebRequest -Uri $BunUrl -OutFile $BunZip -UseBasicParsing
                    }
                    $BunDownloaded = $true
                    break
                } catch {
                    Remove-Item -Force -ErrorAction SilentlyContinue $BunZip
                }
            }
            if (-not $BunDownloaded) {
                Write-Error "Error: failed to download Bun runtime (v$BunVersion)"
                exit 1
            }
            New-Item -ItemType Directory -Force -Path $BunStage | Out-Null
            & $TarExe -xf $BunZip -C $BunStage
            if ($LASTEXITCODE -ne 0) {
                Write-Error "Error: failed to extract Bun runtime archive"
                exit 1
            }
            $ExtractedBun = Get-ChildItem -Path $BunStage -Filter 'bun.exe' -Recurse -File | Select-Object -First 1
            if (-not $ExtractedBun) {
                Write-Error "Error: bun.exe not found inside runtime archive"
                exit 1
            }
            & $ExtractedBun.FullName --version *> $null
            if ($LASTEXITCODE -ne 0) {
                Write-Error "Error: downloaded bun.exe failed verification"
                exit 1
            }
            Move-Item -Force -Path $ExtractedBun.FullName -Destination $BunExe
        } finally {
            Remove-Item -Force -ErrorAction SilentlyContinue $BunZip
            Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $BunStage
        }
    }
    $VersionText = (& $BunExe $EntryJs -v 2>&1 | Select-Object -First 1).ToString().Trim()
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Error: staged nolo bundle failed version check"
        exit 1
    }
} else {
    $VersionText = (& $BinaryPath -v 2>&1 | Select-Object -First 1).ToString().Trim()
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Error: staged nolo.exe failed version check"
        exit 1
    }
}
$Version = $VersionText -replace '^nolo-cli(?:-[^\s]+)?\s+', ''
if ($Version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
    Write-Error "Error: invalid staged CLI version: $VersionText"
    exit 1
}

# Atomically write shims (no symlink privileges required on Windows).
$PidTag = "$PID.$BuildId"
$CmdTmp = Join-Path $BinDir "nolo.cmd.new.$PidTag"
$ShTmp  = Join-Path $BinDir "nolo.new.$PidTag"

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
if ($IsSplitJs) {
    [System.IO.File]::WriteAllText($CmdTmp, "@ECHO off`r`n`"$BunExe`" `"$EntryJs`" %*`r`n", $Utf8NoBom)
    $PosixBun = $BunExe.Replace('\', '/').Replace("'", "'\''")
    $PosixEntry = $EntryJs.Replace('\', '/').Replace("'", "'\''")
    [System.IO.File]::WriteAllText($ShTmp, "#!/bin/sh`nexec '$PosixBun' '$PosixEntry' `"`$@`"`n", $Utf8NoBom)
} else {
    [System.IO.File]::WriteAllText($CmdTmp, "@ECHO off`r`n`"$BinaryPath`" %*`r`n", $Utf8NoBom)
    $PosixBinary = $BinaryPath.Replace('\', '/').Replace("'", "'\''")
    [System.IO.File]::WriteAllText($ShTmp, "#!/bin/sh`nexec '$PosixBinary' `"`$@`"`n", $Utf8NoBom)
}

Move-Item -Force -Path $CmdTmp -Destination (Join-Path $BinDir 'nolo.cmd')
Move-Item -Force -Path $ShTmp  -Destination (Join-Path $BinDir 'nolo')
# Do not leave legacy nolo.ps1 or nolo.exe in $BinDir: nolo.ps1 fails under
# Windows Restricted execution policy, and a stale nolo.exe shadows nolo.cmd
# because .EXE precedes .CMD in PATHEXT.
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $BinDir 'nolo.ps1')
$StaleExe = Join-Path $BinDir 'nolo.exe'
if (Test-Path $StaleExe) {
    Move-Item -Force -ErrorAction SilentlyContinue $StaleExe (Join-Path $BinDir "nolo.exe.old.$PidTag")
}
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $BinDir 'nolo.exe.old.*')

Write-Host "nolo $Version installed to $(Join-Path $BinDir 'nolo.cmd')"

if ($env:NOLO_NO_MODIFY_PATH -eq '1') {
    Write-Host "Add $BinDir to your PATH, then open a new terminal."
} else {
    $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $Entries = @()
    if ($UserPath) {
        $Entries = $UserPath.Split(';') | Where-Object { $_ -ne '' }
    }
    $NormalizedBin = $BinDir.TrimEnd('\', '/').ToLowerInvariant()
    $AlreadyInUserPath = $false
    foreach ($Entry in $Entries) {
        if ($Entry.TrimEnd('\', '/').ToLowerInvariant() -eq $NormalizedBin) {
            $AlreadyInUserPath = $true
            break
        }
    }
    if (-not $AlreadyInUserPath) {
        $NewUserPath = if ($UserPath) { "$BinDir;$UserPath" } else { $BinDir }
        [Environment]::SetEnvironmentVariable('Path', $NewUserPath, 'User')
        Write-Host "Added $BinDir to User PATH."
        Write-Host "Open a new terminal to use 'nolo' everywhere (also added to this session)."
    } else {
        Write-Host "nolo is already on your User PATH ($BinDir)."
    }

    $SessionEntries = ($env:Path -split ';') | ForEach-Object { $_.TrimEnd('\', '/').ToLowerInvariant() }
    if ($SessionEntries -notcontains $NormalizedBin) {
        $env:Path = "$BinDir;$env:Path"
    }
}

Write-Host ""
Write-Host "Installed version:"
try {
    if ($IsSplitJs) {
        & $BunExe $EntryJs doctor 2>$null | Select-Object -First 3
    } else {
        & $BinaryPath doctor 2>$null | Select-Object -First 3
    }
} catch {
    # Ignore doctor errors in minimal environments
}
