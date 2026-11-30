아침 음성 브리핑 집 PC 재생기(체크 38 D2) — 집 PC(DESKTOP-LT7FAUA) 전용

1) 설치 위치
   C:\jw-brief\ 폴더를 만들고 이 폴더의 두 파일을 그대로 넣습니다.
     C:\jw-brief\brief.ps1        잠금해제·로그온 때 크롬 브리핑 창을 띄우는 스크립트
     C:\jw-brief\brief_task.xml   작업 스케줄러 등록 파일(로그온 + 잠금해제, 계정 DESKTOP-LT7FAUA\user)
   크롬 전용 프로필은 첫 실행 때 C:\jw-brief\profile 에 저절로 생깁니다(평소 크롬과 따로).
   AppData 밖에 두는 이유 = 10/29 앱 셸 가상화 실측.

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
   C:\jw-brief\brief.log — 실행마다 한 줄(시각 + REOPEN / LAUNCH / NO_CHROME / ERROR …), 200KB를 넘으면 brief.log.old로 돌립니다.
   REOPEN = 앞서 열린 브리핑 창(어제 것·네트워크 실패로 멈춘 것)을 닫고 새로 띄움 — 창은 늘 하나, 같은 날 두 번 소리는 서버 표식이 막습니다.
   창 쪽 재생 결과(소리 냄·글만·실패 코드)는 관리자 카드의 '재생 기록'에 남습니다.
