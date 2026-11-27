# (비공식) solved.ac Discord Extension

solved.ac에 연동된 OJ에서 새 문제를 풀면 지정된 Discord 채널로 알림을 보내는 비공식 크롬 확장 프로그램입니다.

## Chrome에 설치하기

Chrome 120 이상이 필요합니다.

1. GitHub 저장소에서 **Code → Download ZIP**을 누르고 내려받은 ZIP을 풉니다.
2. Chrome 주소창에 `chrome://extensions`를 입력하고 오른쪽 위의 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**를 누르고 `manifest.json`이 들어 있는 폴더를 선택합니다.
4. Chrome 툴바의 **확장 프로그램** 메뉴에서 설치한 확장 프로그램을 눌러 설정을 엽니다.

## solved.ac 계정 연결하기

1. 본인의 solved.ac 계정으로 로그인해 API 앱을 등록하고 **Client ID**와 **Client Secret**을 확인합니다. [solved.ac Backstage](https://backstage.solved.ac/developer/apps) · [API 문서](https://backstage.solved.ac/developer/docs)
2. 확장 프로그램 설정의 **solved.ac 계정**에 본인의 핸들과 두 값을 입력하고 **계정 저장**을 누릅니다.

## Discord 채널 연결하기

1. Discord에서 **서버 설정 → 연동 → 웹후크**로 이동해 웹후크를 만듭니다. 알림을 받을 채널을 선택하고 **웹후크 URL 복사**를 누릅니다. [Discord 웹후크 가이드](https://support.discord.com/hc/ko/articles/228383668)
2. 확장 프로그램 설정의 **Discord 웹후크**에 알아보기 쉬운 이름과 복사한 URL을 입력하고 **웹후크 추가**를 누릅니다.
3. **갱신**을 눌러 **동기화 상태**를 확인합니다. 등록 이후 푼 문제가 solved.ac 활동 피드에 올라오면 Discord로 전송됩니다. 연결 오류는 설정 화면에 표시됩니다.

## 동작과 업데이트

- Chrome이 실행되는 동안 약 30초마다 solved.ac 활동 피드를 조회합니다.
- 웹후크를 여러 개 등록할 수 있습니다. 새로 추가하거나 다시 켠 웹후크는 그 시점 이후의 풀이부터 받습니다.
- 알림에는 solved.ac 핸들, 문제 번호, 제목, 난이도, 풀이 시각, solved.ac 기준으로 맞힌 사람 수, 태그가 표시됩니다. 난이도는 제목 앞의 등급과 카드 색으로 표시되고, 태그는 클릭해 펼칠 수 있습니다. 제목 링크는 HTTPS 원본 문제 링크가 하나면 해당 저지로, 그 외에는 solved.ac 문제 페이지로 연결됩니다.
- 새 버전으로 업데이트하려면 기존 설치 폴더에 새 파일을 덮어쓴 뒤 `chrome://extensions`에서 이 확장 프로그램의 **새로고침**을 누릅니다.

## 데이터 저장 및 전송

계정 설정, 웹후크 URL, 처리한 문제와 전송 대기 기록은 현재 Chrome 프로필에 저장됩니다. Chrome을 다시 열면 전송 대기 중이던 알림을 이어서 처리합니다. API 앱 키는 solved.ac 요청에 사용되며, 풀이 정보는 등록한 Discord 채널로 전송됩니다. 확장 프로그램을 제거하면 Chrome에 저장된 설정과 기록이 삭제됩니다.

Client Secret과 웹후크 URL은 확장 프로그램 설정에 입력하고 비공개로 보관하세요.
