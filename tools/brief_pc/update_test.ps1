# Tests for update_brief.ps1 (38-C377) - the one-line updater the operator types on each PC. ASCII only.
# Everything happens in a temp folder that is removed at the end. C:\jw-brief and the JW-Brief task are NOT touched:
# the updater is run with -Root <temp folder>, and -StandIn <script> takes the place of the task (it only appends lines to the
# temp brief.log). No window opens, nothing is installed.
# The files that play "a brief.ps1 that must be refused" are harmless: if the updater ever ran one of them it would only leave a
# ran_*.txt mark - and the test fails on that mark.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\brief_pc\update_test.ps1      exit code 0 = everything passed
#   -Mutants  also run the defect copies of update_brief.ps1 (each must make this test fail; several minutes, PC in use)
# While the PC is locked the cases that need "PC in use" are skipped (the updater then puts the old file back, by design).
# Last line:  RESULT pass=<n> fail=<n> skip=<n> mutants=<killed>/<total>
# This file is not installed on the PCs. tools/brieftest.mjs runs it on Windows (without -Mutants).
param([string]$Target = '', [switch]$Mutants, [switch]$Quiet)
$ErrorActionPreference = 'Stop'
$U_self = $MyInvocation.MyCommand.Path
$U_here = Split-Path -Parent $U_self
if (-not $Target) { $Target = Join-Path $U_here 'update_brief.ps1' }
$U_new = Join-Path $U_here 'brief.ps1'
$U_pass = 0; $U_fail = 0; $U_skip = 0; $U_killed = 0; $U_muts = 0; $U_inUse = $false
function T([string]$name, $cond, [string]$note = '') {
  if ($cond) { $script:U_pass++; if (-not $Quiet) { Write-Output ('  ok   ' + $name) } }
  else { $script:U_fail++; Write-Output ('  FAIL ' + $name + $(if ($note) { ' -- ' + $note } else { '' })) }
}
function Skip([string]$name) { $script:U_skip++; Write-Output ('  skip ' + $name + ' (the PC is locked right now)') }
function Sha([string]$p) { return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash }
function Put([string]$p, [string]$text) { [System.IO.File]::WriteAllText($p, $text, (New-Object System.Text.UTF8Encoding($false))) }
# A pair of folders: inst = where the updater and the brief.ps1 to install sit, root = stands in for C:\jw-brief (holds an old file).
function New-Case([string]$tag, [string]$newBrief) {
  $inst = Join-Path $script:U_base ($tag + '_inst'); $root = Join-Path $script:U_base ($tag + '_root')
  New-Item -ItemType Directory -Force -Path $inst, $root | Out-Null
  Copy-Item -LiteralPath $script:Target -Destination (Join-Path $inst 'update_brief.ps1')
  Copy-Item -LiteralPath $newBrief -Destination (Join-Path $inst 'brief.ps1')
  Copy-Item -LiteralPath $script:U_oldFile -Destination (Join-Path $root 'brief.ps1')
  return @{ inst = $inst; root = $root; upd = (Join-Path $inst 'update_brief.ps1'); log = (Join-Path $root 'brief.log'); n = 0 }
}
function Run($c, [string[]]$extra) {
  $o = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $c.upd -Root $c.root -NoTask @extra)
  return @{ code = $LASTEXITCODE; text = ($o -join ' | ') }
}
# A script that plays the brief task: shortly after it is started it appends the given lines to the temp brief.log.
# -Rotate: first moves the log away, as the player does above 200KB.  -LateAt/-LateMs: a pause before that line (a second run).
function New-Feed($c, [string[]]$lines, [switch]$Rotate, [int]$LateAt = -1, [int]$LateMs = 0) {
  $c.n++
  $f = Join-Path $c.inst ('feed' + $c.n + '.ps1')
  $b = New-Object System.Collections.ArrayList
  [void]$b.Add('$log = ''' + $c.log.Replace("'", "''") + '''')
  [void]$b.Add('function A($v) { for ($k = 0; $k -lt 20; $k++) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format ''yyyy-MM-dd HH:mm:ss'') + '' '' + $v) -Encoding UTF8 -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 50 } } }')
  [void]$b.Add('Start-Sleep -Milliseconds 300')
  if ($Rotate) { [void]$b.Add('Move-Item -Force -LiteralPath $log -Destination ($log + ''.old'')') }
  $i = 0
  foreach ($l in $lines) {
    if ($i -eq $LateAt) { [void]$b.Add('Start-Sleep -Milliseconds ' + $LateMs) }
    [void]$b.Add('A ''' + $l.Replace("'", "''") + '''')
    [void]$b.Add('Start-Sleep -Milliseconds 120')
    $i++
  }
  Put $f (($b -join "`n") + "`n")
  return $f
}
function Lock-Test($c, [string]$feed, [string[]]$more = @()) { return (Run $c (@('-LockTest', '-Delay', '0', '-StandIn', $feed) + $more)) }
function No-Mark($c) { return (@(Get-ChildItem -LiteralPath $c.inst, $c.root -Filter 'ran_*.txt' -ErrorAction SilentlyContinue).Count -eq 0) }
function No-Snap($c) { return (-not (Test-Path -LiteralPath (Join-Path $c.root 'brief.ps1.new'))) }   # the updater's working copy is gone
function Note($r) { return ($r.code.ToString() + ' ' + $r.text) }

$U_base = Join-Path ([System.IO.Path]::GetTempPath()) ('jwbrief_upd_' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Force -Path $U_base | Out-Null
  # ---- the real brief.ps1 must be safe to load before anything here loads it (same guard as brief_test.ps1)
  $U_text = [System.IO.File]::ReadAllText($U_new)
  $U_guard = ($U_text -match '(?m)^param\(\[switch\]\$NoRun\)') -and ($U_text -match '(?m)^if \(-not \$NoRun\) \{\r?\n  Invoke-BriefMain\r?\n  exit 0\r?\n\}') -and (([regex]::Matches($U_text, 'Invoke-BriefMain')).Count -eq 2) -and (([regex]::Matches($U_text, 'Start-Process')).Count -eq 1)
  if (-not $U_guard) { throw 'the -NoRun guard of brief.ps1 is not intact - nothing is loaded' }
  $U_probe = ". '" + $U_new.Replace("'", "''") + "' -NoRun; (Get-BriefLockVotes).note"
  $U_note = ((@(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $U_probe)) -join ' ').Trim()
  T 'lock signs of this PC are readable through the real brief.ps1' ($U_note -match '^L\d/U\d ') $U_note
  $U_inUse = ($U_note -match '^L[01]/U\d ')
  Write-Output ('  lock signs now: ' + $U_note + $(if ($U_inUse) { '' } else { '   (not "in use" - the cases that need it are skipped)' }))

  # ---- stand-in files
  $U_oldFile = Join-Path $U_base 'old_brief.ps1'      # the player from before 38-C377: no -NoRun, loading it "runs" it
  Put $U_oldFile (@(
      '# stand-in for the brief.ps1 from before 38-C377: no -NoRun switch - loading it runs it (here it only leaves a mark)',
      '$ErrorActionPreference = ''Stop''',
      'Set-Content -LiteralPath (Join-Path $PSScriptRoot ''ran_old.txt'') -Value ''ran'''
    ) -join "`n")
  $U_oldSha = Sha $U_oldFile
  $U_fn = @(
    'function Get-BriefLockVotes { return @{ locked = $false; note = ''L0/U3 wts=1 ui=0 dsk=Default'' } }',
    'function Wait-BriefUnlock { return $true }',
    'function Invoke-BriefMain { }'
  )
  $U_tailOk = @('if (-not $NoRun) {', '  Invoke-BriefMain', '  exit 0', '}')
  $U_topFile = Join-Path $U_base 'top_brief.ps1'      # has the switch and the guard, but one command runs before the guard
  Put $U_topFile ((@('param([switch]$NoRun)') + $U_fn + @('Set-Content -LiteralPath (Join-Path $PSScriptRoot ''ran_top.txt'') -Value ''ran''') + $U_tailOk) -join "`n")
  $U_tailFile = Join-Path $U_base 'tail_brief.ps1'    # has the switch, but the closing block does not ask for it
  Put $U_tailFile ((@('param([switch]$NoRun)') + $U_fn + @('if ($true) {', '  Set-Content -LiteralPath (Join-Path $PSScriptRoot ''ran_tail.txt'') -Value ''ran''', '}')) -join "`n")
  $U_noFnFile = Join-Path $U_base 'nofn_brief.ps1'    # switch and guard are there, the lock functions are not
  Put $U_noFnFile ((@('param([switch]$NoRun)', 'function Invoke-BriefMain { }') + $U_tailOk) -join "`n")
  $U_a = 'locked = ($L -ge 2); note = $note'
  if (([regex]::Matches($U_text, [regex]::Escape($U_a))).Count -ne 1) { throw 'anchor for the forced-locked copy not found once' }
  $U_forcedFile = Join-Path $U_base 'forced_brief.ps1'   # the real file, except that it always reads "locked"
  Put $U_forcedFile ($U_text.Replace($U_a, 'locked = $true; note = ''L3/U0 forced'''))
  $U_brokenFile = Join-Path $U_base 'broken_brief.ps1'
  Put $U_brokenFile ($U_text + "`nfunction Broken {")
  $U_nonAsciiFile = Join-Path $U_base 'nonascii_brief.ps1'
  Put $U_nonAsciiFile ($U_text + "`n# " + [char]0xAC00 + "`n")

  # ---- refusals: nothing is copied and nothing of the refused file is run (these do not depend on the lock state)
  $c = New-Case 'old' $U_oldFile
  $r = Run $c @()
  T 'an older brief.ps1 next to the updater (no -NoRun): refused, nothing copied, the file is never run' (($r.code -eq 9) -and ($r.text -match 'has no -NoRun switch') -and ($r.text -match 'nothing changed') -and (-not (Test-Path -LiteralPath (Join-Path $c.root 'brief.ps1.bak'))) -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha) -and (No-Snap $c) -and (No-Mark $c)) (Note $r)
  $r = Lock-Test $c (New-Feed $c @('LAUNCH pid=1 lock=L0/U3,wts=1,ui=0,dsk=Default chrome=x'))
  Start-Sleep -Milliseconds 900
  T 'the same with -LockTest: it stops before the lock test (the task stand-in is not started)' (($r.code -eq 9) -and (-not (Test-Path -LiteralPath $c.log)) -and (No-Mark $c)) (Note $r)
  $c = New-Case 'top' $U_topFile
  $r = Run $c @()
  T 'a brief.ps1 that runs something before the -NoRun guard: refused, never run' (($r.code -eq 9) -and ($r.text -match 'runs something even with -NoRun') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha) -and (No-Mark $c)) (Note $r)
  $c = New-Case 'tail' $U_tailFile
  $r = Run $c @()
  T 'a brief.ps1 whose closing block does not ask for -NoRun: refused, never run' (($r.code -eq 9) -and ($r.text -match 'does not end with the -NoRun guard') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha) -and (No-Mark $c)) (Note $r)
  $c = New-Case 'nofn' $U_noFnFile
  $r = Run $c @()
  T 'a brief.ps1 without the lock functions: refused' (($r.code -eq 9) -and ($r.text -match 'has no Get-BriefLockVotes') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha)) (Note $r)
  $c = New-Case 'broken' $U_brokenFile
  $r = Run $c @()
  T 'a brief.ps1 that does not parse: nothing changed, no .bak, no working copy left' (($r.code -eq 9) -and ($r.text -match 'does not parse') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha) -and (-not (Test-Path -LiteralPath (Join-Path $c.root 'brief.ps1.bak'))) -and (No-Snap $c)) (Note $r)
  $c = New-Case 'nonascii' $U_nonAsciiFile
  $r = Run $c @()
  T 'a brief.ps1 with non-ASCII bytes: nothing changed' (($r.code -eq 9) -and ($r.text -match 'non-ASCII') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha)) (Note $r)
  $o = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $c.upd -Root (Join-Path $U_base 'nowhere') -NoTask)
  T 'no brief folder on this PC: stops, nothing created' (($LASTEXITCODE -eq 9) -and (($o -join ' ') -match 'not found') -and (-not (Test-Path -LiteralPath (Join-Path $U_base 'nowhere')))) ($o -join ' | ')
  $c = New-Case 'forced' $U_forcedFile
  $r = Run $c @()
  T 'the new file reads "locked" three times in a row: the old file is put back' (($r.code -eq 4) -and ($r.text -match 'ROLLED BACK') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha) -and (Test-Path -LiteralPath (Join-Path $c.root 'brief.ps1.bak')) -and (No-Mark $c)) (Note $r)

  # ---- the real file
  $U_newSha = Sha $U_new
  $c = New-Case 'a' $U_new
  $r = Run $c @()
  if (-not $U_inUse) {
    T 'PC locked right now: the updater reads "locked" and puts the old file back (as designed)' (($r.code -eq 4) -and ($r.text -match 'ROLLED BACK') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_oldSha)) (Note $r)
    foreach ($n in @('run again', 'lock test PASS', 'NOT TESTED', 'NOT FINISHED', 'PASS in the last second', 'UNEXPECTED (ERROR)', 'UNEXPECTED (check broke)', 'NO LOG LINE', 'log moved away', 'opened by the unlock run', 'RELOCKED', 'locked reading on LAUNCH', 'result file')) { Skip $n }
  } else {
    T 'update: the file is replaced, the old one kept as .bak, the lock signs read as not locked, the old file is never run' (($r.code -eq 0) -and ($r.text -match 'File        : updated') -and ($r.text -match 'Lock check  : L[01]/U\d ') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_newSha) -and ((Sha (Join-Path $c.root 'brief.ps1.bak')) -eq $U_oldSha) -and (No-Snap $c) -and (No-Mark $c)) (Note $r)
    $r = Run $c @()
    T 'run again: nothing copied' (($r.code -eq 0) -and ($r.text -match 'already the new one') -and ((Sha (Join-Path $c.root 'brief.ps1')) -eq $U_newSha) -and ((Sha (Join-Path $c.root 'brief.ps1.bak')) -eq $U_oldSha) -and (No-Snap $c)) (Note $r)
    $UL = 'L0/U3,wts=1,ui=0,dsk=Default'
    Add-Content -LiteralPath $c.log -Value '2026-12-11 10:50:31 LAUNCH pid=1 chrome=x' -Encoding UTF8
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'UNLOCKED waited=17s L0/U3 wts=1 ui=0 dsk=Default', 'REOPEN closed=1', ('LAUNCH pid=2 lock=' + $UL + ' chrome=C:\x\chrome.exe')))
    T 'lock test, waited and opened after the unlock: PASS (lines from before the test are not counted)' (($r.code -eq 0) -and ($r.text -match 'RESULT      : PASS') -and ($r.text -notmatch 'chrome=') -and ($r.text -notmatch 'pid=1')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @(('LAUNCH pid=3 lock=' + $UL + ' chrome=C:\x\chrome.exe')))
    $r2 = Lock-Test $c (New-Feed $c @('REOPEN closed=1', ('LAUNCH pid=3 lock=' + $UL + ' chrome=C:\x\chrome.exe')))
    T 'lock test, but the PC was not locked when the task started (with or without an old window to close): NOT TESTED' (($r.code -eq 2) -and ($r.text -match 'RESULT      : NOT TESTED') -and ($r2.code -eq 2) -and ($r2.text -match 'RESULT      : NOT TESTED')) ((Note $r) + ' || ' + (Note $r2))
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'STILL_LOCKED waited=95s L3/U0 wts=0 ui=1 dsk=NOOPEN'))
    # one line only (the WAIT line went away with a moved log): the verdict has to read that one line as a word, not as letters
    $r2 = Lock-Test $c (New-Feed $c @('STILL_LOCKED waited=95s L3/U0 wts=0 ui=1 dsk=NOOPEN'))
    T 'lock test, still locked at the end of the wait (also when that is the only line): NOT FINISHED' (($r.code -eq 2) -and ($r.text -match 'RESULT      : NOT FINISHED') -and ($r2.code -eq 2) -and ($r2.text -match 'RESULT      : NOT FINISHED')) ((Note $r) + ' || ' + (Note $r2))
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'STILL_LOCKED waited=95s L3/U0 wts=0 ui=1 dsk=NOOPEN', 'UNLOCKED at_exit L0/U3 wts=1 ui=0 dsk=Default', ('LAUNCH pid=4 lock=' + $UL + ' chrome=C:\x\chrome.exe')))
    T 'lock test, unlocked in the last second of the wait: PASS' (($r.code -eq 0) -and ($r.text -match 'RESULT      : PASS')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('ERROR something broke'))
    T 'lock test, the task logged an error: UNEXPECTED' (($r.code -eq 3) -and ($r.text -match 'RESULT      : UNEXPECTED \(ERROR\)')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('LOCKCHECK_ERROR boom', 'LAUNCH pid=5 lock=check_failed chrome=C:\x\chrome.exe'))
    T 'lock test, the lock check broke and the window opened anyway: UNEXPECTED, not PASS' (($r.code -eq 3) -and ($r.text -match 'RESULT      : UNEXPECTED \(LOCKCHECK_ERROR,LAUNCH\)')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @()) @('-WaitSec', '2')
    T 'lock test, the task wrote nothing: NO LOG LINE' (($r.code -eq 3) -and ($r.text -match 'RESULT      : NO LOG LINE')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'UNLOCKED waited=9s L0/U3 wts=1 ui=0 dsk=Default', ('LAUNCH pid=6 lock=' + $UL + ' chrome=C:\x\chrome.exe')) -Rotate)
    T 'lock test while brief.log is moved to brief.log.old (above 200KB): the new lines are still read, PASS' (($r.code -eq 0) -and ($r.text -match 'RESULT      : PASS') -and (Test-Path -LiteralPath ($c.log + '.old'))) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'STILL_LOCKED waited=95s L3/U0 wts=0 ui=1 dsk=NOOPEN', ('LAUNCH pid=7 lock=' + $UL + ' chrome=C:\x\chrome.exe')) -LateAt 2 -LateMs 1200)
    T 'lock test, the wait ran out and the unlock right after it started a new run that opened the window: PASS' (($r.code -eq 0) -and ($r.text -match 'RESULT      : PASS')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('REOPEN closed=1', 'RELOCKED L3/U0 wts=0 ui=1 dsk=NOOPEN', 'WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'UNLOCKED waited=30s L0/U3 wts=1 ui=0 dsk=Default', ('LAUNCH pid=8 lock=' + $UL + ' chrome=C:\x\chrome.exe')))
    T 'lock test, locked while an old window was being closed (RELOCKED), waited, opened after the unlock: PASS' (($r.code -eq 0) -and ($r.text -match 'RESULT      : PASS')) (Note $r)
    $r = Lock-Test $c (New-Feed $c @('WAIT locked L3/U0 wts=0 ui=1 dsk=NOOPEN', 'UNLOCKED waited=9s L0/U3 wts=1 ui=0 dsk=Default', 'LAUNCH pid=9 lock=L2/U1,wts=0,ui=1,dsk=Default chrome=C:\x\chrome.exe'))
    T 'lock test, the LAUNCH line shows a locked reading: UNEXPECTED, not PASS' (($r.code -eq 3) -and ($r.text -match 'RESULT      : UNEXPECTED')) (Note $r)
    $resFile = Join-Path $c.inst ('update_result_' + $env:COMPUTERNAME + '.txt')
    $resPass = 0; if (Test-Path -LiteralPath $resFile) { $resPass = @(Get-Content -LiteralPath $resFile | Where-Object { $_ -match 'RESULT      : PASS' }).Count }
    T 'everything shown is also kept next to the updater in update_result_<PC>.txt (5 PASS lines so far)' ($resPass -eq 5) ('PASS lines ' + $resPass)
  }
} catch {
  T 'harness ran to the end' $false (($_.Exception.Message -replace '\s+', ' ') + ' @ ' + $_.InvocationInfo.ScriptLineNumber)
}

# ---- defect copies of update_brief.ps1 (only with -Mutants): each changes one spot and must make this test file fail
if ($Mutants) {
  $U_src = [System.IO.File]::ReadAllText($Target).Replace("`r`n", "`n")
  $U_list = @(
    @('an older brief.ps1 is not refused', 'if ($fault) { throw', 'if ($false) { throw'),
    @('commands before the guard are not looked at', 'if (@(''Join-Path'', ''Get-Date'') -notcontains $name) {', 'if ($false) {'),
    @('the closing guard is not required', 'if (-not $guard) { return', 'if ($false) { return'),
    @('the lock functions are not required', 'if ($fn -notcontains $need) { return', 'if ($false) { return'),
    @('no rollback when the new file reads locked', 'if ($lockedReads -ge 3) {', 'if ($false) {'),
    @('log moved away during the test not handled', 'if ($all.Count -lt $before) { $before = 0 }', ''),
    @('old log lines counted as new', '$before = $b0.Count', '$before = 0'),
    @('the reading on the LAUNCH line is not checked', ' -and $openedUnlocked) {', ') {'),
    @('a start that was not locked counts as PASS', '($words -contains ''WAIT'') -and ', ''),
    @('a single log line is read as letters, not as a word', '$words = @(Get-LogWords $fresh)', '$words = Get-LogWords $fresh')
  )
  if (-not $U_inUse) { Write-Output '  skip defect copies (the PC is locked right now - they need the cases that were skipped)' }
  else {
    try {
      New-Item -ItemType Directory -Force -Path $U_base | Out-Null
      $U_n = 0
      foreach ($m in $U_list) {
        $U_n++; $U_muts++
        $cnt = ([regex]::Matches($U_src, [regex]::Escape($m[1]))).Count
        if (($cnt -ne 1) -or ($m[1] -eq $m[2])) { Write-Output ('  FAIL defect copy ' + $U_n + ' anchor found ' + $cnt + ' times: ' + $m[0]); continue }
        $mp = Join-Path $U_base ('mut' + $U_n + '.ps1')
        Put $mp ($U_src.Replace($m[1], $m[2]))
        $out = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $U_self -Target $mp -Quiet)
        $code = $LASTEXITCODE
        $txt = ($out -join "`n")
        $ran = ($txt -match 'RESULT pass=\d+ fail=\d+') -and ($txt -notmatch 'FAIL harness ran to the end')
        if (($code -ne 0) -and $ran) { $U_killed++; if (-not $Quiet) { Write-Output ('  ok   defect copy ' + $U_n + ' caught: ' + $m[0]) } }
        else { Write-Output ('  FAIL defect copy ' + $U_n + ' not caught (exit ' + $code + ', ran ' + $ran + '): ' + $m[0]) }
      }
    } catch { Write-Output ('  FAIL defect copies stopped: ' + ($_.Exception.Message -replace '\s+', ' ')); $U_muts++ }
  }
}
try { Remove-Item -LiteralPath $U_base -Recurse -Force } catch { }
Write-Output ('RESULT pass=' + $U_pass + ' fail=' + $U_fail + ' skip=' + $U_skip + ' mutants=' + $U_killed + '/' + $U_muts)
if (($U_fail -eq 0) -and ($U_killed -eq $U_muts)) { exit 0 } else { exit 1 }
