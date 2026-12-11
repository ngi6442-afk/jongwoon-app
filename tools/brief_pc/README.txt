아침 음성 브리핑 집 PC 재생기(체크 38 D2) — 집 PC(DESKTOP-LT7FAUA) 전용

1) 설치 위치
   C:\jw-brief\ 폴더를 만들고 이 폴더의 두 파일을 그대로 넣습니다.
     C:\jw-brief\brief.ps1        로그온·잠금해제 때 돌아, 잠금이 풀려 있을 때만 크롬 브리핑 창을 띄우는 스크립트
     C:\jw-brief\brief_task.xml   작업 스케줄러 등록 파일(로그온 + 잠금해제, 계정 DESKTOP-LT7FAUA\user)
   크롬 전용 프로필은 첫 실행 때 C:\jw-brief\profile 에 저절로 생깁니다(평소 크롬과 따로).
   AppData 밖에 두는 이유 = 10/29 앱 셸 가상화 실측.
   (brief_test.ps1 · update_test.ps1 은 시험 파일, update_brief.ps1 은 갱신 도구라 C:\jw-brief 에 넣지 않습니다 — 6)번)

2) 등록(PM 터미널 1줄 — 관리자 권한 필요 없음)
   schtasks /Create /TN JW-Brief /XML C:\jw-brief\brief_task.xml

   만약 "XML 형식이 잘못되었습니다" 같은 오류가 나면 파일을 UTF-16으로 바꾼 뒤 다시 등록합니다(파일 첫 줄의 encoding="UTF-8"도 "UTF-16"으로):
   powershell -NoProfile -Command "(Get-Content C:\jw-brief\brief_task.xml -Raw).Replace('encoding=\"UTF-8\"','encoding=\"UTF-16\"') | Set-Content -Encoding Unicode C:\jw-brief\brief_task.xml"

3) 첫 실행 — 짝 맞추기(1회)
   잠금을 풀면 작은 창에 "짝 코드 NNNNNN"이 뜹니다. 그룹웨어 관리자 화면 › 아침 음성 브리핑 카드 › 집 PC 재생기에 그 6자리를 넣고 [등록]을 누르면 됩니다.
   코드는 10분 동안 유효하고, 지나면 창이 새 코드를 띄웁니다. 창은 자기 비밀 값을 이 프로필에만 두고 서버에는 그 해시만 갑니다.

4) 되돌리기
   schtasks /Delete /TN JW-Brief /F
   (그 뒤 C:\jw-brief 폴더를 지우고, 관리자 카드에서 등록 기기를 [폐기]하면 끝)

5) 로그
   C:\jw-brief\brief.log — 실행마다 한두 줄(시각 + WAIT / UNLOCKED / STILL_LOCKED / REOPEN / RELOCKED / LAUNCH / NO_CHROME / ERROR …), 200KB를 넘으면 brief.log.old로 돌립니다.
   WAIT = 잠긴 채로 시작해 기다리는 중(PC가 켜지며 저절로 로그인되고 잠기는 날) · UNLOCKED = 기다리는 동안 잠금이 풀려 창을 띄우러 감
   STILL_LOCKED = 기다릴 수 있는 시간(시작부터 95초)까지 잠겨 있어 아무것도 띄우지 않고 끝냄 — 잠금을 풀 때 작업이 새로 돌아 그때 창이 뜹니다.
   LAUNCH = 창을 띄움. 줄의 lock= 은 그때 읽은 잠금 신호(풀려 있으면 L0/U3,wts=1,ui=0,dsk=Default) · LOCKCHECK_ERROR = 잠금 확인이 깨져 전처럼 바로 띄움.
   REOPEN = 앞서 열린 브리핑 창(어제 것·네트워크 실패로 멈춘 것)을 닫고 새로 띄움 — 창은 늘 하나, 같은 날 두 번 소리는 서버 표식이 막습니다.
   RELOCKED = 창을 띄우기 직전에 한 번 더 보니 그 사이(앞 창을 닫는 동안) 다시 잠겨 있어, 띄우지 않고 다시 기다림.
   창 쪽 재생 결과(소리 냄·글만·실패 코드)는 관리자 카드의 '재생 기록'에 남습니다.

6) 갱신 — 잠금이 풀린 뒤에만 창(v603 · 38-C377 / 잠금 시험은 도구가 스스로 잠금 v604 · 38-C379)
   바뀌는 것은 C:\jw-brief\brief.ps1 한 파일입니다. 작업 등록(JW-Brief)과 짝 맞추기는 그대로 둡니다.
   brief.ps1 과 update_brief.ps1 이 같이 있는 폴더에서(운영책임자 터미널 1줄 — 관리자 권한 필요 없음):
   powershell -NoProfile -ExecutionPolicy Bypass -File "<그 폴더>\update_brief.ps1" -LockTest

   하는 일: 옆의 brief.ps1 을 C:\jw-brief 에 사본(brief.ps1.new — 끝나면 지움)으로 한 번 떠서, 그 사본이 잠금을 아는 새 파일인지 읽어 봄
           (옛 파일이면 설치된 파일은 그대로 두고 멈춤 — OneDrive 가 아직 덜 받은 때. 잠시 뒤 같은 줄을 다시)
           → 옛 파일을 brief.ps1.bak 으로 남기고 검사한 그 사본을 넣음 → 새 파일로 지금 잠금 신호를 읽어 한 줄로 보여 줌(쓰는 중인데 '잠김'으로 읽으면 옛 파일로 되돌림)
           → 5초를 센 뒤 도구가 PC 를 스스로 잠급니다(Win+L 과 같은 잠금 — 누를 키 없음 · 세는 동안 Ctrl+C 로 그만둘 수 있음)
           → 잠금 신호가 '잠김'으로 읽히면(Locked : 줄에 읽은 값) 그때 작업을 한 번 돌립니다 → 잠금 화면에서 20초쯤 뒤에 평소처럼 다시 로그인합니다
           → 잠긴 동안 기다렸다가 풀린 뒤에 창을 띄웠는지 로그 순서로 RESULT : PASS / 아님을 알려 줍니다.
   이 줄은 그 PC 앞에서 돌립니다(원격 접속으로 돌리면 잠금·다시 로그인이 다르게 움직일 수 있습니다 — 재지 않음).
   RESULT 줄: PASS = 됨 · NOT TESTED = 작업이 보기 전에(몇 초) 다시 로그인함 — 같은 줄을 다시, 20초쯤 기다렸다가 · NOT FINISHED = 95초 넘게 잠겨 있었음(풀면 창이 뜸)
              LOCK NOT READ = 잠금을 부탁했는데 10초 동안 '잠김'이 안 읽힘(작업은 안 돌림 — 잠금 화면이 떴는지 예/아니오를 알려 주시면 됩니다)
              UNEXPECTED · NO LOG LINE = 예상 밖(그대로 두고 알려 주시면 됩니다)
   LOCK TEST : skipped = 잠그기 전에 잠금 신호를 못 읽어서 잠그지 않음(파일은 바뀜 — 알려 주시면 됩니다)
   -LockTest 를 빼면 파일만 바꿉니다(잠그지 않음). 화면에 나온 줄은 그 폴더의 update_result_<PC이름>.txt 에도 남습니다.
   옛 파일로 되돌리기: Copy-Item -Force C:\jw-brief\brief.ps1.bak C:\jw-brief\brief.ps1

   남는 한계: 기다리던 실행이 끝나는 찰나(1초 안팎 — 재지 않음)에 잠금을 풀면 그 번에는 창이 안 뜰 수 있습니다 — 한 번 더 잠갔다 풀면 뜹니다.
   시험: tools\brief_pc\brief_test.ps1(재생기) · tools\brief_pc\update_test.ps1(갱신 도구 — 임시 폴더에서만, -Mutants 를 붙이면 결함 사본까지)
         둘 다 크롬 창·C:\jw-brief·작업은 건드리지 않고 PC 를 잠그지도 않습니다(잠금 자리는 대역 스크립트) · node tools/brieftest.mjs 가 같이 돌립니다.
