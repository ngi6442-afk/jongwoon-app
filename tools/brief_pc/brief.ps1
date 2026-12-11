# JW morning brief launcher (check 38 D2) - runs from Task Scheduler (JW-Brief) on logon / unlock.
# ASCII only on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI.
# Opens https://jongwoon-app.netlify.app/w/brief.html in a dedicated Chrome profile (C:\jw-brief\profile) as a small app window.
# 38-C377: the window is opened only while the session is UNLOCKED (the page plays the sound as soon as it loads).
#   Started while locked (a PC boot can sign in and lock by itself), the script looks again every second and opens the window
#   when the lock is released. Still locked at the end of the wait budget -> it leaves without opening anything; the unlock
#   trigger of the task starts a fresh run. "Locked" needs two of three signs to agree (WTS session flag, LogonUI.exe in this
#   session, input desktop). Fewer readable signs or any error -> treated as unlocked, i.e. the behaviour before this change.
# One line per event in C:\jw-brief\brief.log (rotated to brief.log.old above 200KB):
#   WAIT (started while locked) / UNLOCKED (lock released while waiting) / STILL_LOCKED (gave up, nothing opened) /
#   REOPEN (an old brief window was closed first) / RELOCKED (locked again before the window could be opened - waits again) /
#   LAUNCH / NO_CHROME / ERROR / LOCKCHECK_ERROR (the lock check broke - opened as before).
param([switch]$NoRun)   # -NoRun: only define the functions (tools/brief_pc/brief_test.ps1 dot-sources this file). The task passes nothing.
$ErrorActionPreference = 'Stop'
$Root = 'C:\jw-brief'
$LogFile = Join-Path $Root 'brief.log'
$ProfDir = Join-Path $Root 'profile'
$Url = 'https://jongwoon-app.netlify.app/w/brief.html'
# Wait budget in seconds, counted from the start of this powershell process. The task is killed at 120 s (ExecutionTimeLimit PT2M),
# so this leaves room for closing an old window (up to 9 s) and the launch itself.
$WaitBudgetSec = 95
$PollMs = 1000
$ConfirmMs = 1000

$BriefSw = [System.Diagnostics.Stopwatch]::StartNew()
$BriefPreSec = 0
try { $BriefPreSec = ((Get-Date) - [System.Diagnostics.Process]::GetCurrentProcess().StartTime).TotalSeconds } catch { $BriefPreSec = 0 }
if ($BriefPreSec -lt 0) { $BriefPreSec = 0 }
if ($BriefPreSec -gt 120) { $BriefPreSec = 120 }
$BriefApi = $null
$BriefApiTried = $false
$BriefLockNote = 'none'

function Write-BriefLog([string]$msg) {
  try {
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 200KB)) { Move-Item -Force -Path $LogFile -Destination ($LogFile + '.old') }
  } catch { }
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $msg
  # Something else may be reading the file at this very moment (a log reader): try a few times instead of losing the line.
  for ($k = 0; $k -lt 4; $k++) {
    try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 100 }
  }
}

function Find-BriefChrome {
  $cands = @()
  if ($env:ProgramFiles) { $cands += (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe') }
  if (${env:ProgramFiles(x86)}) { $cands += (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe') }
  if ($env:LOCALAPPDATA) { $cands += (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe') }
  foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}

# Seconds since this powershell process started (monotonic after script start - a clock correction at boot does not stretch the wait).
function Get-BriefElapsedSec { return ($script:BriefPreSec + $script:BriefSw.Elapsed.TotalSeconds) }
function Start-BriefSleep([int]$ms) { Start-Sleep -Milliseconds $ms }

# Native calls without compiling anything (no csc.exe, no temp files): wtsapi32 / user32 through a dynamic P/Invoke type.
function Get-BriefApi {
  if ($script:BriefApiTried) { return $script:BriefApi }
  $script:BriefApiTried = $true
  $an = New-Object System.Reflection.AssemblyName('JwBriefNative')
  $ab = [AppDomain]::CurrentDomain.DefineDynamicAssembly($an, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  $mb = $ab.DefineDynamicModule('JwBriefNative')
  $tb = $mb.DefineType('JwBriefNative.Api', [System.Reflection.TypeAttributes]'Public, Class')
  $ma = [System.Reflection.MethodAttributes]'Public, Static, PinvokeImpl'
  $cc = [System.Reflection.CallingConventions]::Standard
  $nc = [System.Runtime.InteropServices.CallingConvention]::Winapi
  $cs = [System.Runtime.InteropServices.CharSet]::Unicode
  $ps = [System.Reflection.MethodImplAttributes]::PreserveSig
  $m = $tb.DefinePInvokeMethod('WTSQuerySessionInformationW', 'wtsapi32.dll', $ma, $cc, [int], [Type[]]@([IntPtr], [int], [int], [IntPtr].MakeByRefType(), [int].MakeByRefType()), $nc, $cs); $m.SetImplementationFlags($ps)
  $m = $tb.DefinePInvokeMethod('WTSFreeMemory', 'wtsapi32.dll', $ma, $cc, [void], [Type[]]@([IntPtr]), $nc, $cs); $m.SetImplementationFlags($ps)
  $m = $tb.DefinePInvokeMethod('OpenInputDesktop', 'user32.dll', $ma, $cc, [IntPtr], [Type[]]@([int], [int], [int]), $nc, $cs); $m.SetImplementationFlags($ps)
  $m = $tb.DefinePInvokeMethod('GetUserObjectInformationW', 'user32.dll', $ma, $cc, [int], [Type[]]@([IntPtr], [int], [IntPtr], [int], [int].MakeByRefType()), $nc, $cs); $m.SetImplementationFlags($ps)
  $m = $tb.DefinePInvokeMethod('CloseDesktop', 'user32.dll', $ma, $cc, [int], [Type[]]@([IntPtr]), $nc, $cs); $m.SetImplementationFlags($ps)
  $script:BriefApi = $tb.CreateType()
  return $script:BriefApi
}

# The three signs, each read on its own; a sign that cannot be read stays 'err' and does not vote.
#   wts : WTSQuerySessionInformation(WTSSessionInfoEx = 25) -> SessionFlags at offset 16 of the buffer: 0 = locked, 1 = unlocked
#   ui  : LogonUI.exe (the lock screen) running in this session: 1 = yes, 0 = no
#   dsk : name of the desktop that has the keyboard and mouse: 'Default' = the user's desktop, 'NOOPEN' = a secure desktop (lock screen)
function Get-BriefLockSigns {
  $s = @{ wts = 'err'; ui = 'err'; dsk = 'err' }
  $api = $null
  try { $api = Get-BriefApi } catch { $api = $null }
  if ($api) {
    try {
      $buf = [IntPtr]::Zero; $len = 0
      if (($api::WTSQuerySessionInformationW([IntPtr]::Zero, -1, 25, [ref]$buf, [ref]$len) -ne 0) -and ($buf -ne [IntPtr]::Zero)) {
        try { if (($len -ge 20) -and ([System.Runtime.InteropServices.Marshal]::ReadInt32($buf, 0) -eq 1)) { $s.wts = [System.Runtime.InteropServices.Marshal]::ReadInt32($buf, 16) } }
        finally { $api::WTSFreeMemory($buf) }
      }
    } catch { }
  }
  try {
    $sid = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    $ui = @(Get-Process -Name 'LogonUI' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid })
    if ($ui.Count -gt 0) { $s.ui = 1 } else { $s.ui = 0 }
  } catch { }
  if ($api) {
    try {
      $h = $api::OpenInputDesktop(0, 0, 1)
      if ($h -eq [IntPtr]::Zero) { $s.dsk = 'NOOPEN' }
      else {
        $mem = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(512)
        try {
          $need = 0
          if ($api::GetUserObjectInformationW($h, 2, $mem, 512, [ref]$need) -ne 0) { $s.dsk = ([string][System.Runtime.InteropServices.Marshal]::PtrToStringUni($mem)) -replace '[^A-Za-z0-9_-]', '' }
        } finally { [System.Runtime.InteropServices.Marshal]::FreeHGlobal($mem); [void]$api::CloseDesktop($h) }
        if ($s.dsk -eq '') { $s.dsk = 'err' }
      }
    } catch { }
  }
  return $s
}

# Votes: L = signs that say locked, U = signs that say unlocked. Locked only when at least two of the three signs say so
# (two of three is always the majority; one sign alone never locks).
function Get-BriefLockVotes {
  $s = $null
  try { $s = Get-BriefLockSigns } catch { $s = $null }
  if (-not ($s -is [hashtable])) { $s = @{ wts = 'err'; ui = 'err'; dsk = 'err' } }
  $L = 0; $U = 0
  if ($s.wts -is [int]) { if ($s.wts -eq 0) { $L++ } elseif ($s.wts -eq 1) { $U++ } }
  if ($s.ui -is [int]) { if ($s.ui -eq 1) { $L++ } elseif ($s.ui -eq 0) { $U++ } }
  if (($s.dsk -is [string]) -and ($s.dsk -ne 'err')) { if ($s.dsk -eq 'Default') { $U++ } else { $L++ } }
  $note = ('L' + $L + '/U' + $U + ' wts=' + $s.wts + ' ui=' + $s.ui + ' dsk=' + $s.dsk)
  return @{ locked = ($L -ge 2); note = $note }
}

# True = the window may be opened now. False = still locked at the end of the wait budget (nothing is opened).
function Wait-BriefUnlock {
  $v = Get-BriefLockVotes
  if (-not $v.locked) {
    # Look once more a moment later: a boot signs in first and locks right after.
    Start-BriefSleep $ConfirmMs
    $v = Get-BriefLockVotes
    if (-not $v.locked) { $script:BriefLockNote = $v.note; return $true }
  }
  Write-BriefLog ('WAIT locked ' + $v.note)
  while ((Get-BriefElapsedSec) -lt $WaitBudgetSec) {
    Start-BriefSleep $PollMs
    $v = Get-BriefLockVotes
    if (-not $v.locked) {
      Start-BriefSleep $ConfirmMs
      $v = Get-BriefLockVotes
      if (-not $v.locked) {
        Write-BriefLog ('UNLOCKED waited=' + [int](Get-BriefElapsedSec) + 's ' + $v.note)
        $script:BriefLockNote = $v.note
        return $true
      }
    }
  }
  Write-BriefLog ('STILL_LOCKED waited=' + [int](Get-BriefElapsedSec) + 's ' + $v.note)
  # Last look right before leaving, after the log line is written, so an unlock in the final second is not missed.
  $last = Get-BriefLockVotes
  if (-not $last.locked) { Write-BriefLog ('UNLOCKED at_exit ' + $last.note); $script:BriefLockNote = $last.note; return $true }
  return $false
}

# The gate with its safety net: if the check itself breaks, the window opens as it did before this change (and the log says so).
function Enter-BriefGate {
  try { return (Wait-BriefUnlock) }
  catch {
    $script:BriefLockNote = 'check_failed'
    Write-BriefLog ('LOCKCHECK_ERROR ' + ($_.Exception.Message -replace '\s+', ' '))
    return $true
  }
}

# chrome.exe processes of the brief profile only (the everyday Chrome is never touched).
function Get-BriefOpen {
  Get-CimInstance -ClassName Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object {
    $_.CommandLine -and ($_.CommandLine.IndexOf($ProfDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  }
}

function Start-BriefWindow([string]$chrome) {
  $args2 = @(
    ('--user-data-dir="' + $ProfDir + '"'),
    ('--app="' + $Url + '"'),
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=520,620'
  )
  return (Start-Process -FilePath $chrome -ArgumentList $args2 -PassThru)
}

function Invoke-BriefMain {
  try {
    $chrome = Find-BriefChrome
    if (-not $chrome) { Write-BriefLog 'NO_CHROME'; return }

    # 38-C377: nothing is opened (and no old window is closed) while the session is locked.
    $go = Enter-BriefGate
    if (-not $go) { return }

    $open = @(Get-BriefOpen)
    # Window left open from an earlier unlock (maybe yesterday, or after a network failure): close it gracefully and open a fresh one,
    # so every unlock re-checks today's brief. Still one window. Double sound on the same day is blocked by the server 'played' mark.
    if ($open.Count -gt 0) {
      $closed = 0
      foreach ($o in $open) { try { $gp = Get-Process -Id $o.ProcessId -ErrorAction Stop; if ($gp.MainWindowHandle -ne [IntPtr]::Zero) { if ($gp.CloseMainWindow()) { $closed++ } } } catch { } }
      # Up to 8 s for the old window to go, on the same monotonic clock as the wait (a clock correction at boot does not stretch it).
      $t0 = Get-BriefElapsedSec
      do {
        Start-BriefSleep 500
        $left = @(Get-BriefOpen)
      } while (($left.Count -gt 0) -and (((Get-BriefElapsedSec) - $t0) -lt 8))
      if ($left.Count -gt 0) {
        foreach ($o in $left) { try { Stop-Process -Id $o.ProcessId -Force -ErrorAction Stop } catch { } }
        Write-BriefLog ('REOPEN forced closed=' + $closed + ' left=' + $left.Count)
        Start-BriefSleep 800
      } else {
        Write-BriefLog ('REOPEN closed=' + $closed)
      }
    }

    # Looking for an old window and closing it takes from a moment up to about 9 s. One more look right before opening:
    # locked in the meantime (Win+L) -> wait again inside the same budget. Nothing slow comes after this look.
    $v2 = $null
    try { $v2 = Get-BriefLockVotes } catch { $v2 = $null }
    if ($v2) {
      if ($v2.locked) {
        Write-BriefLog ('RELOCKED ' + $v2.note)
        if (-not (Enter-BriefGate)) { return }
      } else { $script:BriefLockNote = $v2.note }
    }

    $p = Start-BriefWindow $chrome
    Write-BriefLog ('LAUNCH pid=' + $p.Id + ' lock=' + ($script:BriefLockNote -replace ' ', ',') + ' chrome=' + $chrome)
  } catch {
    Write-BriefLog ('ERROR ' + ($_.Exception.Message -replace '\s+', ' '))
  }
}

if (-not $NoRun) {
  Invoke-BriefMain
  exit 0
}
