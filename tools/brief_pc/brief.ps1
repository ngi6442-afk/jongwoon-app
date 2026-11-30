# JW morning brief launcher (check 38 D2) - runs from Task Scheduler (JW-Brief) on logon / unlock.
# ASCII only on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI.
# Opens https://jongwoon-app.netlify.app/w/brief.html in a dedicated Chrome profile (C:\jw-brief\profile) as a small app window.
# One line per run in C:\jw-brief\brief.log (rotated to brief.log.old above 200KB). Results: REOPEN (an old brief window was closed first) / LAUNCH / NO_CHROME / ERROR.
$ErrorActionPreference = 'Stop'
$Root = 'C:\jw-brief'
$LogFile = Join-Path $Root 'brief.log'
$ProfDir = Join-Path $Root 'profile'
$Url = 'https://jongwoon-app.netlify.app/w/brief.html'

function Write-BriefLog([string]$msg) {
  try {
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 200KB)) { Move-Item -Force -Path $LogFile -Destination ($LogFile + '.old') }
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $msg
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
  } catch { }
}

function Find-BriefChrome {
  $cands = @()
  if ($env:ProgramFiles) { $cands += (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe') }
  if (${env:ProgramFiles(x86)}) { $cands += (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe') }
  if ($env:LOCALAPPDATA) { $cands += (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe') }
  foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}

try {
  $chrome = Find-BriefChrome
  if (-not $chrome) { Write-BriefLog 'NO_CHROME'; exit 0 }

  $open = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object {
    $_.CommandLine -and ($_.CommandLine.IndexOf($ProfDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  })
  # Window left open from an earlier unlock (maybe yesterday, or after a network failure): close it gracefully and open a fresh one,
  # so every unlock re-checks today's brief. Still one window. Double sound on the same day is blocked by the server 'played' mark.
  if ($open.Count -gt 0) {
    $closed = 0
    foreach ($o in $open) { try { $gp = Get-Process -Id $o.ProcessId -ErrorAction Stop; if ($gp.MainWindowHandle -ne [IntPtr]::Zero) { if ($gp.CloseMainWindow()) { $closed++ } } } catch { } }
    $deadline = (Get-Date).AddSeconds(8)
    do {
      Start-Sleep -Milliseconds 500
      $left = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine.IndexOf($ProfDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) })
    } while ($left.Count -gt 0 -and (Get-Date) -lt $deadline)
    if ($left.Count -gt 0) {
      foreach ($o in $left) { try { Stop-Process -Id $o.ProcessId -Force -ErrorAction Stop } catch { } }
      Write-BriefLog ('REOPEN forced closed=' + $closed + ' left=' + $left.Count)
      Start-Sleep -Milliseconds 800
    } else {
      Write-BriefLog ('REOPEN closed=' + $closed)
    }
  }

  $args2 = @(
    ('--user-data-dir="' + $ProfDir + '"'),
    ('--app="' + $Url + '"'),
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=520,620'
  )
  $p = Start-Process -FilePath $chrome -ArgumentList $args2 -PassThru
  Write-BriefLog ('LAUNCH pid=' + $p.Id + ' chrome=' + $chrome)
} catch {
  Write-BriefLog ('ERROR ' + ($_.Exception.Message -replace '\s+', ' '))
}
exit 0
