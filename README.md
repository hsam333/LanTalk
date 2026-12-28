# 랜톡 (LanTalk)

폐쇄망·사내 LAN 환경을 위한 **무이메일·한글 기본·Windows x64 올인원 사내 메신저 & 협업 도구**입니다.  
Go 단일 서버(`lantalk-server.exe`) + SQLite WAL 저장소 + React/TypeScript UI + Wails v2(WebView2) 네이티브 데스크톱 클라이언트(`lantalk-desktop.exe`)로 구성되며, 외부 인터넷이나 별도 DB/인프라 설치 없이 즉시 운영할 수 있습니다.

- **현재 버전:** `v0.16.0.0` (DB `PRAGMA user_version = 7`)
- **상세 운영·검증 안내:** [`docs/PHASE16.md`](docs/PHASE16.md)
- **설계 문서:** [`docs/DESIGN.md`](docs/DESIGN.md) · [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md)

---

## 주요 기능

### 1. 채팅 · 채널 · 실시간 협업
- **공개 / 비공개 채널 및 1:1 다이렉트 메시지(DM):** 비공개 채널은 초대 시점(`joined_seq`) 이전 대화·스레드·첨부 접근을 원천 격리(D-04).
- **스레드 답글 · 이모지 반응 · 메시지 고정 · `@멘션` · 읽음 동기화 · 통합 검색:** 검색/고정/멘션에서 원글·스레드 답글로 즉시 이동.
- **독립 새 창 및 중복 실행 방지:** PC 메신저 스타일 채널 독립 창(`--popout --channel`), 메인/일정/위키 창별 단일 인스턴스 잠금 및 트레이 복원.
- **컴팩트 데스크톱 UI & 사용자 설정:** 시스템 트레이 최소화, Windows 자동 시작, 수동 상태 표시(온라인·바쁨·부재중·오프라인), 프로필 사진, 테마·글꼴·동작 줄이기 설정.

### 2. 대용량 파일 전송 · 드래그 앤 드롭 · 통합 파일 탐색기
- **대용량 직접 스트리밍:** 파일당 기본 최대 **10GiB**, 메시지당 최대 **100개**, 유휴 타임아웃 및 전송 진행률/취소 지원.
- **전체 영역 드래그 앤 드롭:** 입력창뿐 아니라 대화 타임라인 전체·스레드 모달·일정/위키 편집기에서 탐색기 파일 드롭 첨부 지원.
- **통합 파일 탐색기 (`📁 파일`):** 채널·1:1 채팅·일정·위키 중 사용자가 접근 가능한 모든 첨부를 한 화면에서 출처/종류/검색 기준(파일명·내용·보낸이)/정렬/목록·갤러리 보기로 조회하고, **우클릭 → `첨부 위치로 이동`**으로 원글·일정·위키 문서로 바로 이동.
- **관리자 파일 관리자 & 저장 용량:** 전체 디스크 및 랜톡 사용량(채팅 데이터·첨부·배포 파일) 시각화 및 일괄 영구 삭제.

### 3. 팀 협업 공유 스케줄러 (`📅 일정`)
- 독립 창(`--popout --calendar`) · 월간/주간/목록 뷰 · 개인 일정 + 채널 일정 조합/단독 필터.
- 대한민국 법정 공휴일(음력·대체공휴일 포함, 2024~2035년 오프라인 내장) 및 직장용 기념일 표기, `YYYY년 MM월` 빠른 이동 팝오버.
- 반복 일정, 시작 전 알림(메인 창 단독 알림), 첨부파일, 채널 공유 카드, 개인↔채널 일정 복사.

### 4. 팀 공용 위키 (`📘 위키`)
- 독립 창(`--popout --wiki`) · 마크다운 좌우 분할 편집 · `[[문서 제목]]` 내부 링크 및 백링크 · 버전 이력(최근 100개) 비교·복원.
- 다중 임시저장(자동+수동) 및 이탈 확인 모달, 팀 공용 사용자 지정 템플릿, `≡ 순서 변경` 드래그 정렬 및 이동/복사 붙여넣기, 잠금·휴지통·즐겨찾기·채팅 공유.

### 5. 보안 및 폐쇄망 친화 아키텍처
- **TLS 1.3 + TOFU 인증서 지문 핀닝:** LAN UDP 자동 검색 + SHA-256 지문 대조 승인.
- **내부망 전용 기본값(`external_access: false`):** 실제 TCP `RemoteAddr` 기준 루프백·사설망만 허용하며, 필요 시 외부망 옵션(공인 CA 또는 자체 서명 SAN 인증서) 전환 가능.
- **Windows DPAPI 세션 보호 · 루프백 전용 최초 관리자 등록(`/api/v1/setup/*`) · 최초 관리자 보호.**

---

## 프로젝트 구조

```text
.
├── server/          # Go HTTPS/WSS 서버, SQLite WAL 스키마/마이그레이션, CLI 콘솔, Go 테스트
├── desktop/         # Wails v2 데스크톱 클라이언트, DPAPI, 트레이, 단일 인스턴스 잠금, WebView2 스모크
├── frontend/        # React + TypeScript + Vite UI, Chrome E2E 스모크(smoke.mjs)
├── discovery/       # LAN UDP 서버 자동 검색 (local-messenger/1)
├── trust/           # TLS 1.3 인증서 검증 및 SHA-256 지문 핀닝
├── assets/          # 임베드 정적 자산 (빌드된 frontend 번들, 아이콘)
├── tools/resources/ # Windows PE 아이콘(.ico) 및 버전 리소스(.syso) 생성기
├── docs/            # 요구사항, 설계, 단계별 명세·리뷰·운영 안내서
├── build.ps1        # 프론트엔드 + Windows amd64/arm64 서버·데스크톱 빌드 스크립트
└── package.ps1      # 버전명 배포 ZIP (light / fixed) 패키징 스크립트
```

---

## 빌드 및 배포 (Windows PowerShell)

### 사전 요구 사항
- Go 1.24+ (프로젝트 검증 환경: Go 1.27.5)
- Node.js 22+ & npm
- (동봉판 `fixed` 패키징 시) Microsoft Edge WebView2 Fixed Version Runtime

### 빌드 및 테스트
```powershell
# 1. 프론트엔드 빌드 + Windows amd64 / arm64 서버·데스크톱 빌드
.\build.ps1

# 2. Go 정적 검사 및 단위·통합 테스트
go vet ./...
go test ./server ./desktop ./discovery ./trust

# 3. 프론트엔드 타입 검사
npm --prefix frontend run typecheck

# 4. 버전명 배포 ZIP 생성 (build\bin\lantalk-v{버전}-x64-light.zip / fixed.zip)
.\package.ps1
```

### 배포 패키지 안내
- **`lantalk-v0.16.0.0-x64-light.zip`**: Windows 11 또는 WebView2가 설치된 Windows 10 PC용 경량 패키지.
- **`lantalk-v0.16.0.0-x64-fixed.zip`**: WebView2가 없거나 구버전인 폐쇄망 Windows 10 PC용 고정 런타임 동봉 패키지.

자세한 설치·초기 관리자 등록·백업·현장 검증 절차는 [`docs/PHASE16.md`](docs/PHASE16.md)를 참고하세요.
