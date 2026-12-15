# 예약도우미 데스크톱 앱

macOS와 Windows용 독립 창 앱입니다. Node는 앱에 포함되며, 예약 페이지를 열 Google Chrome 또는 Microsoft Edge는 별도로 설치되어 있어야 합니다.

## 실행

- Apple Silicon Mac: `Kkul-Escape-1.1.2-mac-arm64.zip` 압축 해제 → `예약도우미.app`을 응용 프로그램 폴더로 옮겨 실행.
- Intel Mac: `Kkul-Escape-1.1.2-mac-x64.zip` 사용.
- Windows 64비트: `Kkul-Escape-1.1.2-win-x64.zip`을 폴더에 **전부** 압축 해제 → `예약도우미.exe` 실행. 바로가기를 만들어 사용할 수 있는 포터블 배포입니다.

현재 빌드는 개발자 서명·Apple 공증이 없는 로컬 배포본입니다. 다른 컴퓨터로 전달하면 macOS Gatekeeper 또는 Windows 보안 확인이 표시될 수 있습니다. macOS에서는 신뢰하는 빌드에 한해 시스템 설정 → 개인정보 보호 및 보안에서 실행을 허용할 수 있습니다.

앱은 서버를 `127.0.0.1:18899`에서 실행합니다. 이 포트가 이미 사용 중이면 기존 서버를 재사용하지 않고 오류를 표시합니다. 예약용 브라우저는 앱 전용 프로필과 자동 할당 디버깅 포트를 사용합니다. 앱 종료 시 예약 대기와 앱 서버는 중단되지만, 캡차·결제 화면을 보호하기 위해 예약용 브라우저는 유지합니다. 브라우저를 직접 닫을 수 있습니다.

캡차는 사용자가 직접 처리합니다. 기존 자동 제출 옵션과 예약 엔진의 검증 동작은 그대로 사용합니다.

## 데이터 위치

도움말 → **앱 데이터 폴더 열기**에서 확인합니다.

- macOS: `~/Library/Application Support/kkul-escape/`
- Windows: `%APPDATA%/kkul-escape/`

예약자 입력은 앱의 로컬 저장소에, 로그는 `desktop.log`와 `runtime/ui/runs.log`에 저장됩니다. 예약용 Chrome 프로필은 `booking-browser/`에 저장됩니다. 기존 브라우저에 입력했던 개인정보는 자동으로 가져오지 않으므로 첫 실행에서 입력하세요. 앱 데이터와 로그에는 개인정보가 포함될 수 있으므로 배포 파일에 넣지 않습니다.

## 개발·빌드

빌드에는 Node와 npm이 필요합니다. 일반 앱 사용자에게는 필요하지 않습니다.

프로젝트 루트에서 `./scripts/build.sh`를 실행하면 의존성 설치·로컬 테스트 후
macOS 두 종류와 Windows ZIP을 순서대로 빌드합니다. `mac` 또는 `win` 인자로
대상을 선택할 수 있습니다. macOS 빌드는 Mac에서 실행해야 합니다.

```sh
npm ci
npm start
npm run test:desktop
npm run build:mac
npm run build:win
```

결과는 `dist/`에 생성됩니다. macOS 빌드는 Mac에서 실행하세요. Windows ZIP은 Mac에서도 만들 수 있으며, 실제 Windows 실행 검증은 Windows 환경에서 수행해야 합니다.

macOS는 한글 이름으로 인한 시작 충돌을 막기 위해 `build.mac.extendInfo.CFBundleName`을 `productName`의 NFD 형식으로 설정합니다. 이름을 바꿀 때 이 값도 함께 갱신해야 합니다. `identity: "-"`는 로컬 ad-hoc 서명이며 개발자 인증서 서명·공증은 아닙니다. 빌드 후 실제 `.app`에 `--desktop-smoke`를 전달해 실행을 확인하세요.

`electron . --desktop-smoke`는 실제 예약 사이트·예약 브라우저를 열지 않고, 임시 데이터 폴더와 임의 포트에서 앱 화면 로딩 및 Node 격리를 검사합니다. 화면의 초기 조회 요청은 기존 UI 동작대로 발생할 수 있지만 예약 실행은 하지 않습니다.

## 업데이트

앱은 GitHub 최신 릴리즈(`edw1n1994/kkul-escape`)를 시작 5초 뒤와 6시간마다 확인합니다.
**도움말 → 업데이트 확인…**으로 직접 확인할 수도 있습니다. 같은 안내는 자동으로 한 번만 띄웁니다.

| 릴리즈 상태 | 앱 동작 |
| --- | --- |
| 엔진 묶음(`runtime-X.Y.Z.json`·`.sig`)이 있고 서명이 맞음 | 백그라운드로 받아 둔 뒤 "지금 재시작 / 나중에"를 묻는다. 나중에를 고르면 다음 실행 때 적용 |
| 엔진 묶음이 없거나, 서명이 틀리거나, 앱 본체(셸)가 바뀜 | "다운로드 페이지 열기"로 릴리즈 페이지를 연다. 사용자가 ZIP을 받아 교체 |

- 엔진 묶음은 `desktop/runtime.cjs`의 허용 목록 파일(화면·예약 엔진 22개, 약 400KB)입니다. 앱 본체(Electron·`desktop/*.cjs`)는 바꾸지 않으므로 macOS 서명·Windows 설치 없이 적용됩니다.
- 받은 묶음은 앱 데이터 폴더의 `updates/`에 두고 앱을 시작할 때마다 Ed25519 서명을 다시 확인한 뒤 `runtime/`에 씁니다. `zw-open-times.json`처럼 앱이 익힌 값은 덮어쓰지 않습니다.
- 받아 둔 엔진으로 서버가 시작되지 않으면 앱에 들어 있는 기본 엔진으로 다시 시작하고, 그 버전은 다시 적용하지 않습니다. 시작은 되지만 동작이 이상하면 **도움말 → 기본 버전으로 되돌리기**를 씁니다.
- 예약 대기 중에는 "지금 재시작"을 기본값으로 두지 않습니다. 재시작해도 예약용 브라우저는 유지됩니다.
- 개발 실행(`npm start`)과 `--desktop-smoke`는 `KKUL_UPDATE_API`(가짜 GitHub API 주소)를 줄 때만 업데이트를 확인합니다. 스모크에서 `KKUL_SMOKE_DIR`로 데이터 폴더를 고정하면 "받기 → 다음 실행 때 적용"을 두 번 실행으로 검사할 수 있습니다.

### 릴리즈 절차 (엔진 업데이트 포함)

1. 서명 키는 처음 한 번만 만듭니다: `node scripts/runtime-bundle.mjs keygen` → `.local/update-signing/runtime-ed25519.pem`.
   공개키는 `desktop/update.cjs`의 `PUBLIC_KEY`에 들어 있습니다. **개인키를 잃으면 이미 배포된 앱에 엔진 업데이트를 보낼 수 없으므로** 따로 백업합니다. 키를 바꾸면 그 전 앱들은 "앱 새로 받기" 안내만 받습니다.
2. `package.json` 버전을 올리고 커밋합니다. `main.cjs`↔`server.mjs` 계약(환경 변수·IPC 메시지)이나 Electron 버전을 바꿨다면 `desktop/runtime.cjs`의 `SHELL_API`도 올립니다. 그러면 이전 앱은 엔진만 받지 않고 앱 새로 받기를 안내받습니다.
3. 깨끗한 worktree에서 `./scripts/build.sh all`. 마지막 단계가 `dist/runtime-X.Y.Z.json`과 `.sig`를 만듭니다. 묶음은 작업 폴더가 아니라 **HEAD 커밋 내용**으로 만듭니다.
   따로 만들 때는 `node scripts/runtime-bundle.mjs build [ref]`, 확인은 `node scripts/runtime-bundle.mjs verify dist/runtime-X.Y.Z.json`.
4. GitHub 릴리즈 `vX.Y.Z`(태그와 `package.json` 버전이 같아야 함)에 ZIP 3종·체크섬과 함께 `runtime-X.Y.Z.json`·`runtime-X.Y.Z.json.sig`를 올리고 latest로 지정합니다. 초안·사전 릴리즈는 확인 대상이 아닙니다.

새 런타임 파일을 추가할 때는 `RUNTIME_FILES`와 `package.json`의 `extraResources`를 함께 고칩니다. 엔진 묶음에는 `unlock.mjs`, `ext/*.js`, `ui/*.mjs|json`, `ui/public/*.html|js|css` 텍스트 파일만 들어갈 수 있으며, 그 밖의 위치·형식이 필요하면 `SHELL_API`를 올려 앱 새로 받기로 배포합니다.

## 예약 브라우저 연결 복구

앱은 예약 실행 전에 전용 Chrome/Edge 연결을 확인하고, 닫혔으면 다시 실행해 새 포트를 사용합니다.
**문제가 있나요? → 브라우저 다시 연결**로도 복구할 수 있습니다. 진행 중인 예약이 있으면 먼저 중단합니다.
브라우저가 닫히면서 종료된 예약은 자동 재실행하지 않으므로 조건을 확인한 후 다시 예약을 누르세요.
Chrome 또는 Edge 자체는 별도 설치가 필요합니다. 앱 사용자에게 `unlock.sh` 실행을 요구하지 않습니다.

예약용 브라우저는 평소 쓰는 Chrome 과 분리된 프로필이라 처음에는 Google 로그인이 없습니다.
**도움말 → 예약용 브라우저에서 Google 로그인 열기…** 로 로그인 화면을 열고 직접 로그인하면, 앱을 다시 켜도 유지됩니다.
**개발자모드 활성화**를 누를 때도 로그인이 없으면 로그인 탭을 함께 열고 알려 줍니다.

Google 이 "브라우저 또는 앱이 안전하지 않을 수 있습니다"라며 로그인을 막으면
**도움말 → Google 로그인이 막힐 때 — 일반 모드로 열기…** 를 씁니다. 앱이 예약용 브라우저를 닫고 같은 프로필을
원격 디버깅 없이 열어 주므로, 그 창에서 로그인한 뒤 브라우저를 종료하고 **다시 연결**을 누르면 됩니다.
예약 대기 중에는 쓸 수 없고, 예약용 브라우저에 열려 있던 탭은 닫힙니다(`desktop/login-browser.cjs`).

## 화면 구성 (1.1.0)

기본 화면은 사이트 준비 → 날짜와 시간 → 확인 후 시작의 3단계입니다.
1.1.2부터 기본 화면에서 기존 디자인 전환 버튼을 제거했습니다.
기존 디자인 소스와 이전 바이너리는 보관합니다.
연결 상태와 상세 기록, 감시·조회 도구는 하단 도움말에서 펼칩니다.

기존 1.0.1 디자인의 ZIP과 원본 화면은 로컬 `.local/backups/classic-1.0.1/`에도 보존했습니다.

키이스케이프는 **브라우저 열기 → 개발자모드 활성화**로 준비할 수 있습니다.
활성화 여부는 버튼 아래와 상단에 표시되며 15초마다 확인합니다.
예약창 없음·연결 끊김·확인 실패는 활성화 상태와 구분합니다.
