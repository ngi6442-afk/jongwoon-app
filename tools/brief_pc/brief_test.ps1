# Tests for brief.ps1 - 38-C377 lock gate. ASCII only (Windows PowerShell 5.1 reads BOM-less files as ANSI).
# Nothing real happens: no Chrome is started, no real waiting (fake clock, except a few short sleeps in the real-clock block),
# files are written only in a temp folder that is removed at the end. The lock state of the PC is only read (never changed).
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\brief_pc\brief_test.ps1      exit code 0 = everything passed
#   -Target <path>  test another copy of brief.ps1 (the defect-copy run uses this)   -NoMutants  skip the defect-copy run
# Last line:  RESULT pass=<n> fail=<n> mutants=<killed>/<total>
# This file is not installed on the PCs (C:\jw-brief gets brief.ps1 only). tools/brieftest.mjs runs it on Windows.
param([string]$Target = '', [switch]$NoMutants, [switch]$Quiet, [switch]$Fast)   # -Fast: skip the real-clock flows and the direct runs (defect-copy runs use it)
$ErrorActionPreference = 'Stop'
$T_self = $MyInvocation.MyCommand.Path
$T_here = Split-Path -Parent $T_self
if (-not $Target) { $Target = Join-Path $T_here 'brief.ps1' }
$T_pass = 0; $T_fail = 0; $T_killed = 0; $T_muts = 0; $T_directLaunch = $false; $T_inUse = $false
function T([string]$name, $cond, [string]$note = '') {
  if ($cond) { $script:T_pass++; if (-not $Quiet) { Write-Output ('  ok   ' + $name) } }
  else { $script:T_fail++; Write-Output ('  FAIL ' + $name + $(if ($note) { ' -- ' + $note } else { '' })) }
}

$T_tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('jwbrief_test_' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $T_tmp | Out-Null
try {
  # ---- the file itself
  $T_bytes = [System.IO.File]::ReadAllBytes($Target)
  $T_non = 0; foreach ($b in $T_bytes) { if ($b -gt 127) { $T_non++ } }
  T 'file is ASCII only (no BOM, no non-ASCII byte)' ($T_non -eq 0) ('non-ASCII bytes ' + $T_non)
  $T_perr = $null; $T_ptok = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($Target, [ref]$T_ptok, [ref]$T_perr)
  T 'file parses without errors' (@($T_perr).Count -eq 0) ('parse errors ' + @($T_perr).Count)
  $T_text = [System.IO.File]::ReadAllText($Target)
  $T_guard = ($T_text -match '(?m)^param\(\[switch\]\$NoRun\)') -and ($T_text -match '(?m)^if \(-not \$NoRun\) \{\r?\n  Invoke-BriefMain\r?\n  exit 0\r?\n\}') -and (([regex]::Matches($T_text, 'Invoke-BriefMain')).Count -eq 2) -and (([regex]::Matches($T_text, 'Start-Process')).Count -eq 1)
  T 'task still runs it with no arguments: param is only the test switch, the run happens unless -NoRun, and nothing else starts it' $T_guard
  # Loading the file below must never start the real thing on this PC (Chrome window, the real log): stop here if the guard is not intact.
  if (-not $T_guard) { throw 'the -NoRun guard is not intact - the file is not loaded' }
  T 'wait budget stays under the 120 s task limit with room for closing an old window' (($T_text -match '(?m)^\$WaitBudgetSec = (\d+)\r?$') -and ([int]$Matches[1] -le 100) -and ([int]$Matches[1] -ge 30))

  # ---- load the functions (nothing runs), keep the real readers, then replace everything that touches the PC
  . $Target -NoRun
  $T_realSigns = ${function:Get-BriefLockSigns}
  $T_realVotes = ${function:Get-BriefLockVotes}
  $T_realSleep = ${function:Start-BriefSleep}
  $T_realElapsed = ${function:Get-BriefElapsedSec}
  $Root = $T_tmp; $LogFile = Join-Path $T_tmp 'brief.log'; $ProfDir = Join-Path $T_tmp 'profile'
  $T_chrome = 'C:\fake\chrome.exe'; $T_signs = @(); $T_i = 0; $T_reads = 0; $T_clock = 0.0; $T_signThrow = $false; $T_readCap = 400
  $T_launch = 0; $T_launchReads = -1; $T_openCalls = 0; $T_openLeft = 0
  function Find-BriefChrome { return $script:T_chrome }
  function Start-BriefSleep([int]$ms) { $script:T_clock += ($ms / 1000.0); if ($script:T_clock -gt 600) { throw 'runaway wait' } }
  function Get-BriefElapsedSec { return $script:T_clock }
  function Get-BriefLockSigns {
    $script:T_reads++
    if ($script:T_reads -gt $script:T_readCap) { throw 'runaway reads' }
    if ($script:T_signThrow) { throw 'sign read blew up' }
    $x = $script:T_signs[[Math]::Min($script:T_i, $script:T_signs.Count - 1)]; $script:T_i++
    return @{ wts = $x.wts; ui = $x.ui; dsk = $x.dsk }
  }
  function Get-BriefOpen { $script:T_openCalls++; if ($script:T_openLeft -gt 0) { $script:T_openLeft--; return (New-Object psobject -Property @{ ProcessId = 999999; CommandLine = 'x' }) } }
  function Start-BriefWindow([string]$chrome) { $script:T_launch++; $script:T_launchReads = $script:T_reads; return (New-Object psobject -Property @{ Id = 4242 }) }
  function Run-Case($signs, [double]$clock0 = 0, [int]$openLeft = 0) {
    $script:T_signs = @($signs); $script:T_i = 0; $script:T_reads = 0; $script:T_clock = $clock0
    $script:T_launch = 0; $script:T_launchReads = -1; $script:T_openCalls = 0; $script:T_openLeft = $openLeft
    $script:BriefLockNote = 'none'
    if (Test-Path -LiteralPath $LogFile) { Remove-Item -LiteralPath $LogFile -Force }
    Invoke-BriefMain
    $log = @()
    if (Test-Path -LiteralPath $LogFile) { $log = @(Get-Content -LiteralPath $LogFile | ForEach-Object { if ($_.Length -gt 20) { $_.Substring(20) } else { $_ } }) }
    return @{ launch = $script:T_launch; lreads = $script:T_launchReads; log = $log; clock = $script:T_clock; reads = $script:T_reads; open = $script:T_openCalls; words = (($log | ForEach-Object { ($_ -split ' ')[0] }) -join ',') }
  }
  function V($wts, $ui, $dsk) { $script:T_signs = @(@{ wts = $wts; ui = $ui; dsk = $dsk }); $script:T_i = 0; return (Get-BriefLockVotes) }
  $UN = @{ wts = 1; ui = 0; dsk = 'Default' }
  $LK = @{ wts = 0; ui = 1; dsk = 'NOOPEN' }

  # ---- votes: locked needs two signs, a single sign or no sign never locks
  $v = V 0 1 'NOOPEN';        T 'votes: three signs say locked = locked' ($v.locked -and ($v.note -eq 'L3/U0 wts=0 ui=1 dsk=NOOPEN')) $v.note
  $v = V 1 0 'Default';       T 'votes: three signs say unlocked = unlocked' ((-not $v.locked) -and ($v.note -eq 'L0/U3 wts=1 ui=0 dsk=Default')) $v.note
  $v = V 0 1 'Default';       T 'votes: two locked, one unlocked = locked' ($v.locked -and ($v.note -like 'L2/U1 *')) $v.note
  $v = V 1 1 'NOOPEN';        T 'votes: WTS alone says unlocked, the other two locked = locked' ($v.locked -and ($v.note -like 'L2/U1 *')) $v.note
  $v = V 0 0 'Default';       T 'votes: WTS alone says locked = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U2 *')) $v.note
  $v = V 1 0 'NOOPEN';        T 'votes: desktop alone says locked (a consent prompt) = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U2 *')) $v.note
  $v = V 1 1 'Default';       T 'votes: LogonUI alone says locked = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U2 *')) $v.note
  $v = V 'err' 1 'err';       T 'votes: only one sign readable and it says locked = unlocked (one sign never locks)' ((-not $v.locked) -and ($v.note -eq 'L1/U0 wts=err ui=1 dsk=err')) $v.note
  $v = V 0 'err' 'err';       T 'votes: only WTS readable and it says locked = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U0 *')) $v.note
  $v = V 0 1 'err';           T 'votes: two readable, both locked = locked' ($v.locked -and ($v.note -like 'L2/U0 *')) $v.note
  $v = V 0 0 'err';           T 'votes: two readable, one each = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U1 *')) $v.note
  $v = V 'err' 'err' 'err';   T 'votes: nothing readable = unlocked' ((-not $v.locked) -and ($v.note -eq 'L0/U0 wts=err ui=err dsk=err')) $v.note
  $v = V -1 1 'NOOPEN';       T 'votes: WTS unknown (-1) does not vote' ($v.locked -and ($v.note -like 'L2/U0 wts=-1 *')) $v.note
  $v = V 0 'err' 'Winlogon';  T 'votes: any desktop other than Default counts as locked' ($v.locked -and ($v.note -like 'L2/U0 *dsk=Winlogon')) $v.note
  $v = V 1 0 'Screen-saver';  T 'votes: screen saver desktop alone = unlocked' ((-not $v.locked) -and ($v.note -like 'L1/U2 *')) $v.note

  # ---- the wait
  $r = Run-Case $UN
  T 'unlocked from the start: opened once after the confirming look and the look right before opening, a single LAUNCH line' (($r.launch -eq 1) -and ($r.words -eq 'LAUNCH') -and ($r.reads -eq 3) -and ($r.lreads -eq 3) -and ($r.clock -eq 1) -and ($r.log[0] -like 'LAUNCH pid=4242 lock=L0/U3,wts=1,ui=0,dsk=Default chrome=C:\fake\chrome.exe')) ($r.words + ' reads ' + $r.lreads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($LK) * 5 + @($UN))
  T 'locked then released: nothing opened while locked, opened after the release is seen twice' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,UNLOCKED,LAUNCH') -and ($r.lreads -eq 8) -and ($r.log[0] -eq 'WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN') -and ($r.log[1] -eq 'UNLOCKED waited=6s L0/U3 wts=1 ui=0 dsk=Default') -and ($r.log[2] -like 'LAUNCH pid=4242 lock=L0/U3,wts=1,ui=0,dsk=Default chrome=*')) ($r.words + ' reads ' + $r.lreads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case $LK
  T 'locked for the whole budget: nothing opened, old window not looked for, ends at 95 s' (($r.launch -eq 0) -and ($r.words -eq 'WAIT,STILL_LOCKED') -and ($r.open -eq 0) -and ($r.clock -ge 95) -and ($r.clock -le 96) -and ($r.reads -eq 97) -and ($r.log[1] -eq 'STILL_LOCKED waited=95s L3/U0 wts=0 ui=1 dsk=NOOPEN')) ($r.words + ' clock ' + $r.clock + ' reads ' + $r.reads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($UN) + @($LK) * 3 + @($UN))
  T 'boot order (signed in first, locked a moment later): the confirming look catches the lock' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,UNLOCKED,LAUNCH') -and ($r.lreads -eq 7) -and ($r.log[1] -like 'UNLOCKED waited=5s *')) ($r.words + ' reads ' + $r.lreads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($LK, $LK, $UN, $LK, $LK, $UN, $UN))
  T 'release seen once then locked again: keeps waiting, opens once' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,UNLOCKED,LAUNCH') -and ($r.lreads -eq 8) -and ($r.log[1] -like 'UNLOCKED waited=6s *')) ($r.words + ' reads ' + $r.lreads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($LK) * 96 + @($UN))
  T 'released in the last second: the last look before leaving opens it' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,STILL_LOCKED,UNLOCKED,LAUNCH') -and ($r.log[2] -eq 'UNLOCKED at_exit L0/U3 wts=1 ui=0 dsk=Default') -and ($r.clock -le 96)) ($r.words + ' clock ' + $r.clock + ' | ' + ($r.log -join ' | '))
  $r = Run-Case $LK 90
  T 'slow start (90 s already gone): waits only to 95 s' (($r.launch -eq 0) -and ($r.words -eq 'WAIT,STILL_LOCKED') -and ($r.clock -ge 95) -and ($r.clock -le 96) -and ($r.reads -eq 7)) ($r.words + ' clock ' + $r.clock + ' reads ' + $r.reads)
  $r = Run-Case $LK 200
  T 'budget already gone at start and locked: leaves at once, nothing opened' (($r.launch -eq 0) -and ($r.words -eq 'WAIT,STILL_LOCKED') -and ($r.clock -eq 200) -and ($r.reads -eq 2)) ($r.words + ' clock ' + $r.clock + ' reads ' + $r.reads)
  $r = Run-Case $UN 200
  T 'budget already gone at start but unlocked: still opens' (($r.launch -eq 1) -and ($r.words -eq 'LAUNCH')) $r.words
  $r = Run-Case (@($LK, $LK, $UN)) 0 1
  T 'old brief window is closed only after the release (REOPEN comes after UNLOCKED)' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,UNLOCKED,REOPEN,LAUNCH') -and ($r.open -eq 2)) ($r.words + ' open ' + $r.open)
  $r = Run-Case $UN 0 1
  T 'unlocked with an old window: REOPEN then LAUNCH as before' (($r.launch -eq 1) -and ($r.words -eq 'REOPEN,LAUNCH')) $r.words
  $r = Run-Case $UN 0 99
  T 'old window will not close: forced after 8 s on the wait clock (not the wall clock), then opened' (($r.launch -eq 1) -and ($r.words -eq 'REOPEN,LAUNCH') -and ($r.log[0] -eq 'REOPEN forced closed=0 left=1') -and ($r.open -eq 17) -and ($r.clock -gt 9.7) -and ($r.clock -lt 9.9)) ($r.words + ' open ' + $r.open + ' clock ' + $r.clock + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($UN, $UN, $LK, $LK, $LK, $UN)) 0 1
  T 'locked again while the old window was being closed: RELOCKED, waits again, opens only after the next release' (($r.launch -eq 1) -and ($r.words -eq 'REOPEN,RELOCKED,WAIT,UNLOCKED,LAUNCH') -and ($r.lreads -eq 7) -and ($r.log[1] -eq 'RELOCKED L3/U0 wts=0 ui=1 dsk=NOOPEN') -and ($r.log[4] -like 'LAUNCH pid=4242 lock=L0/U3,wts=1,ui=0,dsk=Default chrome=*')) ($r.words + ' reads ' + $r.lreads + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($UN, $UN, $LK))
  T 'locked again right before opening and it stays locked: nothing opened' (($r.launch -eq 0) -and ($r.words -eq 'RELOCKED,WAIT,STILL_LOCKED') -and ($r.clock -ge 95) -and ($r.clock -le 96)) ($r.words + ' clock ' + $r.clock + ' | ' + ($r.log -join ' | '))
  $r = Run-Case (@($UN, $UN, @{ wts = 1; ui = 0; dsk = 'NOOPEN' }))
  T 'the LAUNCH line shows the look right before opening (one sign alone saying locked there = still opened)' (($r.launch -eq 1) -and ($r.words -eq 'LAUNCH') -and ($r.lreads -eq 3) -and ($r.log[0] -like 'LAUNCH pid=4242 lock=L1/U2,wts=1,ui=0,dsk=NOOPEN chrome=*')) ($r.words + ' | ' + ($r.log -join ' | '))

  # ---- failing safe: a broken check never blocks the window
  $T_signThrow = $true
  $r = Run-Case $LK
  $T_signThrow = $false
  T 'sign reading throws: treated as unlocked, opened, the LAUNCH line shows err' (($r.launch -eq 1) -and ($r.words -eq 'LAUNCH') -and ($r.log[0] -like 'LAUNCH pid=4242 lock=L0/U0,wts=err,ui=err,dsk=err chrome=*')) ($r.words + ' | ' + ($r.log -join ' | '))
  function Get-BriefLockVotes { throw 'votes blew up' }
  $r = Run-Case $LK
  ${function:Get-BriefLockVotes} = $T_realVotes
  T 'the whole check throws: logged and opened anyway' (($r.launch -eq 1) -and ($r.words -eq 'LOCKCHECK_ERROR,LAUNCH') -and ($r.log[0] -eq 'LOCKCHECK_ERROR votes blew up') -and ($r.log[1] -like 'LAUNCH pid=4242 lock=check_failed chrome=*')) ($r.words + ' | ' + ($r.log -join ' | '))
  $v = V 0 1 'NOOPEN'
  T 'real vote function is back after the throw case' ($v.locked) $v.note
  $T_chrome = $null
  $r = Run-Case $LK
  $T_chrome = 'C:\fake\chrome.exe'
  T 'no Chrome: NO_CHROME and no lock check, no wait' (($r.launch -eq 0) -and ($r.words -eq 'NO_CHROME') -and ($r.reads -eq 0) -and ($r.clock -eq 0)) ($r.words + ' reads ' + $r.reads)

  # ---- log line survives a reader holding the file for a moment (two failed writes, then it goes through); gives up quietly after four
  $T_addCalls = 0; $T_addFail = 0
  function Add-Content { param($Path, $Value, $Encoding, $ErrorAction) $script:T_addCalls++; if ($script:T_addFail -gt 0) { $script:T_addFail--; throw 'file is in use' }; Microsoft.PowerShell.Management\Add-Content -Path $Path -Value $Value -Encoding $Encoding }
  if (Test-Path -LiteralPath $LogFile) { Remove-Item -LiteralPath $LogFile -Force }
  $T_addFail = 2; $T_addCalls = 0
  Write-BriefLog 'RETRY_A'
  $c1 = $T_addCalls; $l1 = @(); if (Test-Path -LiteralPath $LogFile) { $l1 = @(Get-Content -LiteralPath $LogFile) }
  $T_addFail = 99; $T_addCalls = 0
  $threw = $false; try { Write-BriefLog 'RETRY_B' } catch { $threw = $true }
  $c2 = $T_addCalls; $l2 = @(); if (Test-Path -LiteralPath $LogFile) { $l2 = @(Get-Content -LiteralPath $LogFile) }
  $T_addFail = 0
  Remove-Item -LiteralPath function:Add-Content
  T 'log write is tried again when the file is busy (written once on the third try), and gives up after four without throwing' (($c1 -eq 3) -and ($l1.Count -eq 1) -and ($l1[0] -like '* RETRY_A') -and ($c2 -eq 4) -and (-not $threw) -and ($l2.Count -eq 1)) ('calls ' + $c1 + '/' + $c2 + ' lines ' + $l1.Count + '/' + $l2.Count + ' threw ' + $threw)

  # ---- the real clock and the real sleep (everything above ran on a fake clock; the lock signs stay the stand-in ones)
  $T_mockSleep = ${function:Start-BriefSleep}; $T_mockElapsed = ${function:Get-BriefElapsedSec}
  ${function:Start-BriefSleep} = $T_realSleep; ${function:Get-BriefElapsedSec} = $T_realElapsed
  $e1 = Get-BriefElapsedSec; Start-BriefSleep 300; $e2 = Get-BriefElapsedSec
  T 'real clock: elapsed time is in seconds and grows by the time slept' (($e1 -is [double]) -and ($e1 -ge 0) -and ($e1 -lt 600) -and (($e2 - $e1) -ge 0.25) -and (($e2 - $e1) -le 3)) ('e1 ' + $e1 + ' e2 ' + $e2)
  $T_pre = $BriefPreSec; $BriefPreSec = 50; $e3 = Get-BriefElapsedSec; $BriefPreSec = $T_pre
  T 'real clock: the time this powershell took before the script started counts toward the budget' (($e3 -ge 50) -and ($e3 -lt 650)) ('e3 ' + $e3)
  if (-not $Fast) {
    $PollMs = 100; $ConfirmMs = 100; $T_readCap = 40
    $r = Run-Case (@($LK, $LK, $UN, $UN))
    T 'real clock: locked then released -> WAIT, UNLOCKED, LAUNCH after the second unlocked look and the look right before opening' (($r.launch -eq 1) -and ($r.words -eq 'WAIT,UNLOCKED,LAUNCH') -and ($r.lreads -eq 5)) ($r.words + ' reads ' + $r.lreads)
    $t0 = Get-BriefElapsedSec
    $WaitBudgetSec = $t0 + 1.0
    $r = Run-Case $LK
    $t1 = Get-BriefElapsedSec
    T 'real clock: still locked when the budget runs out -> STILL_LOCKED on time, nothing opened' (($r.launch -eq 0) -and ($r.words -eq 'WAIT,STILL_LOCKED') -and (($t1 - $t0) -ge 0.8) -and (($t1 - $t0) -le 6) -and ($r.reads -ge 5) -and ($r.reads -le 20)) ($r.words + ' took ' + [Math]::Round(($t1 - $t0), 2) + ' reads ' + $r.reads)
    $PollMs = 1000; $ConfirmMs = 1000; $WaitBudgetSec = 95; $T_readCap = 400
  }
  ${function:Start-BriefSleep} = $T_mockSleep; ${function:Get-BriefElapsedSec} = $T_mockElapsed

  # ---- the real readers on this PC (the PC may be locked or unlocked while this runs)
  $live = & $T_realSigns
  $liveOk = ($live -is [hashtable]) -and ($live.wts -is [int]) -and (@(0, 1, -1) -contains $live.wts) -and ($live.ui -is [int]) -and (@(0, 1) -contains $live.ui) -and ($live.dsk -is [string]) -and ($live.dsk -ne '') -and ($live.dsk -ne 'err')
  T 'real signs are readable on this PC (WTS flag, LogonUI, input desktop)' $liveOk ('wts=' + $live.wts + ' ui=' + $live.ui + ' dsk=' + $live.dsk)
  # The WTS flag is a number read at a fixed place of a buffer - a wrong place still gives "a number". While the PC is in use the
  # other two signs tell what it has to be. (On a locked PC nothing is asserted here: that value is measured by the lock test on the PC.)
  $liveUsed = ($live.dsk -eq 'Default') -and ($live.ui -eq 0)
  T 'real signs agree: desktop and LogonUI say the PC is in use -> the WTS flag says unlocked too' ((-not $liveUsed) -or ($live.wts -eq 1)) ('wts=' + $live.wts + ' ui=' + $live.ui + ' dsk=' + $live.dsk)
  $T_inUse = ($liveUsed -and ($live.wts -eq 1))
  Write-Output ('  live signs now: wts=' + $live.wts + ' ui=' + $live.ui + ' dsk=' + $live.dsk)

  # ---- the file run the way the task runs it (-File, no arguments; then through conhost --headless like the task action).
  #      It is a copy with three spots changed: the folder moved into the temp folder, a 4 s wait budget, and the window call
  #      replaced by a stand-in - so nothing is opened and C:\jw-brief is not touched. Everything else is the real code and the
  #      real lock signs. PC in use -> one LAUNCH line. PC locked (a long gate run can outlast the screen) -> WAIT, STILL_LOCKED
  #      and no LAUNCH. No Chrome on this PC -> NO_CHROME.
  $T_run = Join-Path $T_tmp 'run'
  New-Item -ItemType Directory -Force -Path $T_run | Out-Null
  $T_rsrc = $T_text.Replace("`r`n", "`n")
  $T_rep = @(
    @('$Root = ''C:\jw-brief''', ('$Root = ''' + $T_run.Replace("'", "''") + '''')),
    @('$WaitBudgetSec = 95', '$WaitBudgetSec = 4'),
    @('  return (Start-Process -FilePath $chrome -ArgumentList $args2 -PassThru)', '  return (New-Object psobject -Property @{ Id = 4242 })')
  )
  $T_repOk = $true
  foreach ($x in $T_rep) { if (([regex]::Matches($T_rsrc, [regex]::Escape($x[0]))).Count -ne 1) { $T_repOk = $false }; $T_rsrc = $T_rsrc.Replace($x[0], $x[1]) }
  if ($T_rsrc -match 'Start-Process') { $T_repOk = $false }
  T 'direct-run copy: the three spots (folder, wait budget, window call) are each found once and no Start-Process is left' $T_repOk
  if ($T_repOk -and (-not $Fast)) {
    $T_copy = Join-Path $T_run 'brief_run.ps1'
    [System.IO.File]::WriteAllText($T_copy, $T_rsrc, (New-Object System.Text.UTF8Encoding($true)))
    function Run-Direct([string]$how) {
      $lf = Join-Path $script:T_run 'brief.log'
      if (Test-Path -LiteralPath $lf) { Remove-Item -LiteralPath $lf -Force }
      $code = -1
      if ($how -eq 'conhost') {
        $p = Start-Process -FilePath 'conhost.exe' -ArgumentList ('--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script:T_copy + '"') -PassThru -Wait
        $code = $p.ExitCode
      } else {
        $null = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script:T_copy)
        $code = $LASTEXITCODE
      }
      $lines = @()
      if (Test-Path -LiteralPath $lf) { $lines = @(Get-Content -LiteralPath $lf | ForEach-Object { if ($_.Length -gt 20) { $_.Substring(20) } else { $_ } }) }
      $w = (($lines | ForEach-Object { ($_ -split ' ')[0] }) -join ',')
      $ok = ($code -eq 0) -and ((($w -eq 'LAUNCH') -and ($lines[0] -match '^LAUNCH pid=4242 lock=L[01]/U[23],wts=')) -or ($w -eq 'NO_CHROME') -or ($w -eq 'WAIT,STILL_LOCKED') -or (($w -match '^WAIT,(STILL_LOCKED,)?UNLOCKED,LAUNCH$') -and (($lines -join ' ') -match 'LAUNCH pid=4242 lock=L')))
      return @{ ok = $ok; note = ($how + ' exit ' + $code + ' [' + $w + '] ' + (($lines | ForEach-Object { $_ -replace ' chrome=.*$', '' }) -join ' | ')) }
    }
    $d1 = Run-Direct 'file'
    T 'run directly with no arguments (powershell -File): exit 0 and the expected log line(s), nothing else' $d1.ok $d1.note
    $d2 = Run-Direct 'conhost'
    T 'run the way the task action runs it (conhost --headless powershell ... -File): exit 0 and the expected log line(s)' $d2.ok $d2.note
    Write-Output ('  direct run: ' + $d1.note)
    Write-Output ('  direct run: ' + $d2.note)
    $T_directLaunch = ($d1.ok -and $d1.note.Contains(' [LAUNCH] '))
  }
} catch {
  T ('harness ran to the end') $false (($_.Exception.Message -replace '\s+', ' ') + ' @ ' + $_.InvocationInfo.ScriptLineNumber)
}

# ---- defect copies: each one changes a single spot of brief.ps1 and must make this test file fail (in a child process)
if (-not $NoMutants) {
  $T_src = [System.IO.File]::ReadAllText($Target)
  $T_list = @(
    @('opens even when still locked', 'if (-not $go) { return }', ''),
    @('a single sign is enough to lock', 'locked = ($L -ge 2)', 'locked = ($L -ge 1)'),
    @('all three signs needed to lock', 'locked = ($L -ge 2)', 'locked = ($L -ge 3)'),
    @('wait budget past the task limit', '$WaitBudgetSec = 95', '$WaitBudgetSec = 115'),
    @('confirming look ignored', 'if (-not $v.locked) { $script:BriefLockNote = $v.note; return $true }', '$script:BriefLockNote = $v.note; return $true'),
    @('a broken check blocks the window', ("`n" + '    return $true' + "`n"), ("`n" + '    return $false' + "`n")),
    @('no last look before leaving', 'if (-not $last.locked) {', 'if ($false) {'),
    @('desktop sign reversed', 'if ($s.dsk -eq ''Default'') { $U++ } else { $L++ }', 'if ($s.dsk -eq ''Default'') { $L++ } else { $U++ }'),
    @('WTS sign reversed', 'if ($s.wts -eq 0) { $L++ } elseif ($s.wts -eq 1) { $U++ }', 'if ($s.wts -eq 1) { $L++ } elseif ($s.wts -eq 0) { $U++ }'),
    @('LogonUI sign reversed', 'if ($s.ui -eq 1) { $L++ } elseif ($s.ui -eq 0) { $U++ }', 'if ($s.ui -eq 0) { $L++ } elseif ($s.ui -eq 1) { $U++ }'),
    @('release during the wait not acted on', ('        return $true' + "`n" + '      }' + "`n" + '    }' + "`n" + '  }' + "`n" + '  Write-BriefLog (''STILL_LOCKED'), ('      }' + "`n" + '    }' + "`n" + '  }' + "`n" + '  Write-BriefLog (''STILL_LOCKED')),
    @('LAUNCH line loses the lock reading', ''' lock='' + ($script:BriefLockNote -replace '' '', '','') + ', ''' '' + '),
    @('sign reading error not absorbed', 'try { $s = Get-BriefLockSigns } catch { $s = $null }', '$s = Get-BriefLockSigns'),
    @('release acted on without the confirming look', ('      Start-BriefSleep $ConfirmMs' + "`n" + '      $v = Get-BriefLockVotes' + "`n" + '      if (-not $v.locked) {' + "`n" + '        Write-BriefLog (''UNLOCKED waited='), ('      if (-not $v.locked) {' + "`n" + '        Write-BriefLog (''UNLOCKED waited=')),
    @('log line dropped at the first busy moment', 'for ($k = 0; $k -lt 4; $k++) {', 'for ($k = 0; $k -lt 1; $k++) {'),
    @('elapsed time stands still', 'return ($script:BriefPreSec + $script:BriefSw.Elapsed.TotalSeconds)', 'return ($script:BriefPreSec)'),
    @('the wait does not sleep', 'function Start-BriefSleep([int]$ms) { Start-Sleep -Milliseconds $ms }', 'function Start-BriefSleep([int]$ms) { }'),
    @('old window looked for before the lock check', ('    $go = Enter-BriefGate' + "`n"), ('    $open0 = @(Get-BriefOpen)' + "`n" + '    $go = Enter-BriefGate' + "`n")),
    @('time before the script started not counted', 'return ($script:BriefPreSec + $script:BriefSw.Elapsed.TotalSeconds)', 'return ($script:BriefSw.Elapsed.TotalSeconds)'),
    @('no look right before opening', '      if ($v2.locked) {', '      if ($false) {'),
    @('locked again before opening but opened anyway', '        if (-not (Enter-BriefGate)) { return }', '        [void](Enter-BriefGate)'),
    @('LAUNCH line keeps the earlier reading', '      } else { $script:BriefLockNote = $v2.note }', '      }'),
    @('old window wait has no limit', '- $t0) -lt 8))', '- $t0) -lt 8000))'),
    # 'inuse' = only the real signs of a PC in use can show it. Counted only when this PC is in use right now (see "real signs agree").
    @('WTS flag read from the wrong place', '[System.Runtime.InteropServices.Marshal]::ReadInt32($buf, 16)', '[System.Runtime.InteropServices.Marshal]::ReadInt32($buf, 12)', 'inuse'),
    # 'direct' = only the direct run can see it (the stand-ins hide it). Counted only when the direct run above reached LAUNCH
    # (PC in use and Chrome installed); on a locked PC the run stops before that spot, so the copy is skipped, not failed.
    @('old-window lookup broken in the real query', '"Name = ''chrome.exe''"', '"Nme = ''chrome.exe''"', 'direct')
  )
  foreach ($m in $T_list) { if ((($m.Count -ne 3) -and ($m.Count -ne 4)) -or ($m[1] -eq $m[2])) { throw ('defect copy list entry malformed: ' + $m[0]) } }
  $T_srcLf = $T_src.Replace("`r`n", "`n")
  $T_muts = 0
  $T_n = 0
  foreach ($m in $T_list) {
    $T_n++
    $direct = (($m.Count -eq 4) -and ($m[3] -eq 'direct'))
    if ($direct -and (-not $T_directLaunch)) { Write-Output ('  skip defect copy ' + $T_n + ' (needs a direct run that reaches LAUNCH - PC locked or no Chrome): ' + $m[0]); continue }
    if (($m.Count -eq 4) -and ($m[3] -eq 'inuse') -and (-not $T_inUse)) { Write-Output ('  skip defect copy ' + $T_n + ' (needs the real signs of a PC in use - PC locked): ' + $m[0]); continue }
    $T_muts++
    $cnt = ([regex]::Matches($T_srcLf, [regex]::Escape($m[1]))).Count
    if ($cnt -ne 1) { Write-Output ('  FAIL defect copy ' + $T_n + ' anchor found ' + $cnt + ' times: ' + $m[0]); continue }
    $mp = Join-Path $T_tmp ('mut' + $T_n + '.ps1')
    [System.IO.File]::WriteAllText($mp, $T_srcLf.Replace($m[1], $m[2]), (New-Object System.Text.UTF8Encoding($false)))
    if ($direct) { $out = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $T_self -Target $mp -NoMutants -Quiet) }
    else { $out = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $T_self -Target $mp -NoMutants -Quiet -Fast) }
    $code = $LASTEXITCODE
    $txt = ($out -join "`n")
    $ran = ($txt -match 'RESULT pass=\d+ fail=\d+') -and ($txt -notmatch 'FAIL file parses') -and ($txt -notmatch 'FAIL harness ran to the end')
    if (($code -ne 0) -and $ran) { $T_killed++; if (-not $Quiet) { Write-Output ('  ok   defect copy ' + $T_n + ' caught: ' + $m[0]) } }
    else { Write-Output ('  FAIL defect copy ' + $T_n + ' not caught (exit ' + $code + ', ran ' + $ran + '): ' + $m[0]) }
  }
}
try { Remove-Item -LiteralPath $T_tmp -Recurse -Force } catch { }
Write-Output ('RESULT pass=' + $T_pass + ' fail=' + $T_fail + ' mutants=' + $T_killed + '/' + $T_muts)
if (($T_fail -eq 0) -and ($T_killed -eq $T_muts)) { exit 0 } else { exit 1 }
