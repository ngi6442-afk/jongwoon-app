# JW morning brief - put the brief.ps1 next to this file into C:\jw-brief on THIS PC (check 38, 38-C377 / 38-C379).
# ASCII only on purpose (Windows PowerShell 5.1 reads BOM-less files as ANSI).
# It replaces ONE file (C:\jw-brief\brief.ps1, the old one is kept as brief.ps1.bak). The scheduled task and all settings stay as they are.
# Typed by the user in a normal PowerShell window (no admin):
#   powershell -NoProfile -ExecutionPolicy Bypass -File "<this folder>\update_brief.ps1"
#   powershell -NoProfile -ExecutionPolicy Bypass -File "<this folder>\update_brief.ps1" -LockTest
# -LockTest (after the update): the script LOCKS THIS PC ITSELF after a short countdown (as Win+L does - there is no key to press),
#   watches the lock signs until they read "locked", starts the brief task while the PC is locked and reads C:\jw-brief\brief.log.
#   The user only signs in again, about 20 seconds later. PASS = the window waited for the unlock.
#   The lock signs never read "locked": LOCK NOT READ, and the brief task is not started.
#   The lock signs could not be read before the test: the PC is not locked at all (LOCK TEST : skipped).
#   Run it sitting at that PC, not through a remote session.
# What it printed is also saved next to this file as update_result_<PC>.txt (so it can be read from the other PC through OneDrive).
# The brief.ps1 next to this file may still be changing (OneDrive). So ONE copy of it is taken into the brief folder first
# (brief.ps1.new, removed at the end). That copy is checked - it must be the lock-aware player, where -NoRun switches the whole
# run off - and that same copy is what gets installed. An older brief.ps1 is refused: loading it would open the window.
param([string]$Root = 'C:\jw-brief', [switch]$LockTest, [int]$Delay = 5, [switch]$NoTask, [int]$WaitSec = 115, [string]$StandIn = '', [string]$LockCmd = '', [int]$WatchSec = 10)
# -Root / -NoTask / -WaitSec / -StandIn / -LockCmd / -WatchSec are only for the dry test (tools/brief_pc/update_test.ps1): another folder,
# no scheduled task, a shorter read, a stand-in script started at the spot where the task would be started, a stand-in script run at
# the spot where the PC would be locked, and a shorter lock watch.
$ErrorActionPreference = 'Stop'
if ($StandIn) { $NoTask = $true }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $here 'brief.ps1'
$dst = Join-Path $Root 'brief.ps1'
$tmp = $dst + '.new'
$log = Join-Path $Root 'brief.log'
$resFile = Join-Path $here ('update_result_' + $env:COMPUTERNAME + '.txt')
$said = New-Object System.Collections.ArrayList
function Say([string]$s) { [void]$script:said.Add($s); Write-Output $s }
function Get-Sha([string]$p) { return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.Substring(0, 12) }
function Save-Result { try { Add-Content -LiteralPath $resFile -Value $script:said -Encoding UTF8 } catch { } }
# Reads brief.log without ever blocking the task that writes it (shared open). $null = could not be read this time.
function Read-LogLines {
  if (-not (Test-Path -LiteralPath $log)) { return , @() }
  for ($k = 0; $k -lt 5; $k++) {
    try {
      $fs = [System.IO.File]::Open($log, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, ([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete))
      try { $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8); $txt = $sr.ReadToEnd() } finally { $fs.Dispose() }
      return , @($txt -split "`r?`n" | Where-Object { $_ -ne '' })
    } catch { Start-Sleep -Milliseconds 120 }
  }
  return $null
}
function Get-LogWords($lines) { return @($lines | ForEach-Object { ($_ -split ' ')[2] }) }   # line = date time WORD ...
# Locks this PC, as Win+L does. Only the real run does that (the default folder, the real task). The dry test (-NoTask, -StandIn,
# another -Root, or the JW_BRIEF_DRY mark that update_test.ps1 sets for everything it starts) runs the stand-in given as -LockCmd
# instead and stops without one: a test never locks the PC. The real lock sits in the else branch and nowhere else - keep it so
# (update_test.ps1 refuses to run an updater whose function differs from this one by a single character).
function Lock-ThisPc {
  if ($script:NoTask -or $script:StandIn -or ($script:Root -ne 'C:\jw-brief') -or $env:JW_BRIEF_DRY) {
    if (-not $script:LockCmd) { throw 'dry test without -LockCmd - a test never locks the PC' }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script:LockCmd | Out-Null
  } else {
    & (Join-Path $env:SystemRoot 'System32\rundll32.exe') 'user32.dll,LockWorkStation'
  }
}
# What is wrong with a brief.ps1 as the file to install ('' = nothing). Nothing of the file is run here - it is only read.
# The lock check further down loads the installed file with -NoRun, so that switch has to switch everything off:
# a -NoRun switch, the run only inside a closing "if (-not $NoRun) { ... }", and before it nothing but settings and functions.
function Get-PlayerFault([string]$path) {
  $perr = $null; $ptok = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$ptok, [ref]$perr)
  if (@($perr).Count -gt 0) { return ('does not parse (' + @($perr).Count + ' errors)') }
  $non = 0; foreach ($b in [System.IO.File]::ReadAllBytes($path)) { if ($b -gt 127) { $non++ } }
  if ($non -gt 0) { return ('has non-ASCII bytes (' + $non + ')') }
  $old = ' (an older brief.ps1? if OneDrive is still syncing, wait a minute and run this line again)'
  if ((-not $ast.ParamBlock) -or (@($ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'NoRun' }).Count -ne 1)) { return ('has no -NoRun switch' + $old) }
  if ($ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock -or (-not $ast.EndBlock)) { return 'has an unexpected layout' }
  $st = @($ast.EndBlock.Statements)
  if ($st.Count -lt 2) { return 'has an unexpected layout' }
  $last = $st[$st.Count - 1]
  $guard = ($last -is [System.Management.Automation.Language.IfStatementAst]) -and ($last.Clauses.Count -eq 1) -and (-not $last.ElseClause)
  if ($guard) { $guard = ((($last.Clauses[0].Item1.Extent.Text) -replace '\s+', ' ').Trim() -eq '-not $NoRun') }
  if (-not $guard) { return ('does not end with the -NoRun guard' + $old) }
  # Commands outside the functions and outside that closing guard run even with -NoRun: only these two harmless ones may be there.
  foreach ($c in @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true))) {
    $p = $c.Parent; $inside = $false
    while ($p) { if (($p -is [System.Management.Automation.Language.FunctionDefinitionAst]) -or ($p -eq $last)) { $inside = $true; break }; $p = $p.Parent }
    if ($inside) { continue }
    $name = $c.GetCommandName()
    if (@('Join-Path', 'Get-Date') -notcontains $name) { return ('runs something even with -NoRun (line ' + $c.Extent.StartLineNumber + ')') }
  }
  $fn = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name })
  foreach ($need in @('Get-BriefLockVotes', 'Wait-BriefUnlock', 'Invoke-BriefMain')) { if ($fn -notcontains $need) { return ('has no ' + $need + $old) } }
  return ''
}

$code = 0
try {
  Say ('=== JW brief update | ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' | PC ' + $env:COMPUTERNAME + ' ===')
  if (-not (Test-Path -LiteralPath $src)) { throw ('brief.ps1 not found next to this script: ' + $src) }
  if (-not (Test-Path -LiteralPath $Root)) { throw ($Root + ' not found - this PC has no brief player yet (set it up first with prep_brief.ps1)') }
  # One copy into the brief folder. From here on only that copy is read: it is what gets checked and what gets installed.
  Copy-Item -Force -LiteralPath $src -Destination $tmp
  $fault = Get-PlayerFault $tmp
  if ($fault) { throw ('the brief.ps1 next to this script ' + $fault + ' - nothing changed') }

  $new = Get-Sha $tmp
  if ((Test-Path -LiteralPath $dst) -and ((Get-Sha $dst) -eq $new)) {
    Say ('File        : already the new one (sha256 ' + $new + ') - nothing copied')
  } else {
    $old = '(none)'
    if (Test-Path -LiteralPath $dst) { $old = Get-Sha $dst; Copy-Item -Force -LiteralPath $dst -Destination ($dst + '.bak') }
    Copy-Item -Force -LiteralPath $tmp -Destination $dst
    if ((Get-Sha $dst) -ne $new) {
      if ($old -ne '(none)') { Copy-Item -Force -LiteralPath ($dst + '.bak') -Destination $dst }
      throw 'copy check failed (hash differs after copy)'
    }
    Say ('File        : updated  ' + $old + ' -> ' + $new + '   (old one kept as brief.ps1.bak)')
  }

  # Lock check as the new file reads it right now, in a separate powershell so nothing of it stays in this window.
  # (The installed file has the hash of the copy checked above, so -NoRun really keeps it from running.)
  # You are typing this, so the PC is not locked. If the new file still reads "locked" three times in a row it would never open
  # the window on this PC: the old file is put back.
  $probe = ". '" + $dst.Replace("'", "''") + "' -NoRun; (Get-BriefLockVotes).note"
  $note = ''; $lockedReads = 0
  for ($k = 0; $k -lt 3; $k++) {
    $now = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $probe)
    $note = ($now -join ' ').Trim()
    if (($note -match '^L(\d)/U(\d) ') -and ([int]$Matches[1] -ge 2)) { $lockedReads++; Start-Sleep -Seconds 1 } else { break }
  }
  if ($lockedReads -ge 3) {
    $code = 4
    if (Test-Path -LiteralPath ($dst + '.bak')) {
      Copy-Item -Force -LiteralPath ($dst + '.bak') -Destination $dst
      Say ('Lock check  : ' + $note + ' - reads LOCKED while the PC is in use. ROLLED BACK to the old file (' + (Get-Sha $dst) + '). Tell the assistant.')
    } else { Say ('Lock check  : ' + $note + ' - reads LOCKED while the PC is in use and there is no old file to put back. Tell the assistant.') }
    throw 'lock check failed on this PC'
  }
  if ($note -match '^L\d/U\d ') { Say ('Lock check  : ' + $note + '   (while you are using the PC this should start with L0/U3)') }
  else { $code = 1; Say ('Lock check  : could not be read (' + $note + ') - tell the assistant. The window would open as before, without waiting.') }

  if (-not $NoTask) {
    & cmd.exe /c 'schtasks /Query /TN JW-Brief >nul 2>nul'
    if ($LASTEXITCODE -eq 0) { Say 'Task        : JW-Brief found (not changed)' }
    else { Say 'Task        : JW-Brief NOT registered on this PC (the file is ready; registering the task is a separate step)'; if ($LockTest) { throw 'the lock test needs the JW-Brief task' } }
  }

  if ($LockTest -and ($code -ne 0)) {
    # The signs could not be read just now, so a lock could not be read either: locking the PC would test nothing.
    Say ''
    Say 'LOCK TEST   : skipped - the lock signs could not be read on this PC, so it was not locked. Tell the assistant.'
  } elseif ($LockTest) {
    $b0 = Read-LogLines
    if ($null -eq $b0) { throw 'brief.log could not be read' }
    $before = $b0.Count
    Say ''
    Say ('LOCK TEST   : this PC LOCKS ITSELF in ' + $Delay + ' seconds  (Ctrl+C = cancel).')
    Say '              When the lock screen shows: wait about 20 seconds, then sign in again as usual.'
    for ($i = $Delay; $i -ge 1; $i--) { Write-Output ('              locking in ' + $i + ' ...'); Start-Sleep -Seconds 1 }
    $lockSw = [System.Diagnostics.Stopwatch]::StartNew()
    Lock-ThisPc   # the real lock - in the dry test its stand-in
    # The lock signs as the installed file reads them, watched from one separate powershell until they read "locked" (two of the
    # three signs, as the player counts them) or the watch time is over. Every change of the reading is kept.
    $watch = ". '" + $dst.Replace("'", "''") + "' -NoRun; " + '$sw = [System.Diagnostics.Stopwatch]::StartNew(); $prev = ''''; do { $n = [string](Get-BriefLockVotes).note; if ($n -ne $prev) { $n; $prev = $n }; if ($n -match ''^L[23]/'') { break }; Start-Sleep -Milliseconds 200 } while ($sw.Elapsed.TotalSeconds -lt ' + $WatchSec + ')'
    $seen = @(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $watch | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -match '^L\d/U\d ' })
    $lockSec = [math]::Round($lockSw.ElapsedMilliseconds / 1000.0, 1)
    $lastSeen = ''; if ($seen.Count -gt 0) { $lastSeen = [string]$seen[$seen.Count - 1] }
    $trail = 'no reading'; if ($seen.Count -gt 0) { $trail = ($seen -join '  >  ') }
    if ($lastSeen -notmatch '^L[23]/') {
      # Not started while the lock is not read: the player would open the window right away, and that would test nothing.
      $code = 5
      Say ('RESULT      : LOCK NOT READ - Windows was asked to lock this PC, but for ' + $WatchSec + ' seconds the lock signs did not read "locked" (' + $trail + ').')
      Say '              The brief task was not started. Did the lock screen appear? Tell the assistant yes or no.'
    } else {
      Say ('Locked      : ' + $trail + '   (read ' + $lockSec + ' s after the lock)')
      if ($StandIn) {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = 'powershell.exe'
        $psi.Arguments = ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $StandIn + '"')
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        [void][System.Diagnostics.Process]::Start($psi)
      } elseif (-not $NoTask) { & cmd.exe /c 'schtasks /Run /TN JW-Brief >nul 2>nul'; if ($LASTEXITCODE -ne 0) { throw 'could not start the JW-Brief task' } }
      Say ('              brief task started ' + (Get-Date -Format 'HH:mm:ss') + ' - reading its log lines (up to ' + $WaitSec + ' seconds)')
      $deadline = (Get-Date).AddSeconds($WaitSec)
      $fresh = @(); $words = @(); $stillAt = $null; $end = $false
      do {
        Start-Sleep -Milliseconds 700
        $all = Read-LogLines
        if ($null -eq $all) { continue }
        # fewer lines than before = brief.log was moved to brief.log.old in between (above 200KB): everything in the new file is new
        if ($all.Count -lt $before) { $before = 0 }
        $fresh = @(); if ($all.Count -gt $before) { $fresh = @($all[$before..($all.Count - 1)]) }
        $words = @(Get-LogWords $fresh)   # @(): with one line the function hands back a bare string, and [last] of a string is a letter
        $end = ($words -contains 'LAUNCH') -or ($words -contains 'NO_CHROME') -or ($words -contains 'ERROR')
        # STILL_LOCKED ends a run. An unlock in its final second, or right after it (the unlock trigger then starts a new run),
        # still opens the window - give that 3 seconds to show up.
        if ((-not $end) -and ($words -contains 'STILL_LOCKED')) { if (-not $stillAt) { $stillAt = Get-Date } elseif (((Get-Date) - $stillAt).TotalSeconds -ge 3) { $end = $true } }
      } while ((-not $end) -and ((Get-Date) -lt $deadline))
      foreach ($l in $fresh) { Say ('   log: ' + ($l -replace ' chrome=.*$', '')) }
      $w = ($words -join ',')
      $known = ($w -match '^((WAIT|UNLOCKED|STILL_LOCKED|REOPEN|RELOCKED|LAUNCH)(,|$))+$')
      $lastWord = ''; if ($words.Count -gt 0) { $lastWord = [string]$words[$words.Count - 1] }
      # the LAUNCH line has to show what the lock signs read at that moment, and it has to be "not locked" (L0 or L1)
      $launchLine = [string](@($fresh | Where-Object { (($_ -split ' ')[2]) -eq 'LAUNCH' }) | Select-Object -Last 1)
      $openedUnlocked = ($launchLine -match ' lock=L[01]/U\d,')
      if ($fresh.Count -eq 0) { $code = 3; Say 'RESULT      : NO LOG LINE - the task wrote nothing. Tell the assistant.' }
      elseif ($known -and ($words -contains 'WAIT') -and ($lastWord -eq 'LAUNCH') -and $openedUnlocked) { Say 'RESULT      : PASS - the window waited while the PC was locked and opened after the unlock' }
      elseif ($w -match '^(REOPEN,)?LAUNCH$') {
        # The window opened without waiting. One more look tells why: still locked = the task does not read the lock on this PC;
        # not locked any more = the PC was unlocked again before the task had looked.
        $nowNote = ((@(& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $probe)) -join ' ').Trim()
        if ($nowNote -match '^L[23]/') { $code = 3; Say ('RESULT      : UNEXPECTED - the task opened the window although this PC still reads as locked (' + $nowNote + '). Tell the assistant.') }
        else {
          $code = 2
          Say 'RESULT      : NOT TESTED - the PC was unlocked again before the brief task had looked (it needs a few seconds).'
          Say '              Run the same line again and stay on the lock screen about 20 seconds before signing in.'
        }
      }
      elseif ($known -and ($lastWord -eq 'STILL_LOCKED')) { $code = 2; Say 'RESULT      : NOT FINISHED - still locked at the end of the wait (nothing was opened, as designed). Unlocking now opens the window.' }
      else { $code = 3; Say ('RESULT      : UNEXPECTED (' + $w + ') - tell the assistant.') }
    }
  }
} catch {
  if ($code -ne 4) { $code = 9 }
  Say ('STOPPED     : ' + ($_.Exception.Message -replace '\s+', ' '))
}
if (Test-Path -LiteralPath $tmp) { try { Remove-Item -Force -LiteralPath $tmp } catch { } }
Save-Result
exit $code
