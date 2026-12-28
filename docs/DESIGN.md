# 랜톡 (LanTalk) 상세 설계서

작성일: 2026-12-22  
연계 문서: [요구사항](REQUIREMENTS.md) · [사용 안내](GUIDE.md)

---

## 1. 시스템 아키텍처 및 배포 구조

### 1.1 배포 산출물 (Windows x64 오프라인 전용, 서버·클라이언트 분리 배포)
1. **서버 단일 실행 파일 (`local-messenger-server.exe`)**
   - Go (`GOOS=windows GOARCH=amd64 CGO_ENABLED=0`) + 순수 Go SQLite(`modernc.org/sqlite`, 3.51.3+ 실행 시 확인) + `go:embed`로 React/TypeScript/Tailwind 정적 빌드 내장.
   - 실행 시 현재 폴더(또는 `--data-dir`) 아래 `./data` 생성(실행 계정 전용 권한):
     - `./data/messenger.db` (SQLite WAL, 로컬 디스크 전용, `app.lock`으로 데이터 폴더 중복 실행 차단)
     - `./data/files/` (UUID 첨부파일 + `./data/files/tmp/` 동일 볼륨 임시 저장)
     - `./data/thumbs/` (허용 래스터 이미지만 재인코딩한 미리보기)
     - `./data/certs/` (`server.crt`, `server.key` — 서버별 독립 자체 서명 리프 인증서 자동 생성; 미사용 `ca.crt` 제거)
     - `./data/config.json` (포트, 서버 표시 이름, LAN 검색 ON/OFF, 최대 업로드 기본 10,737,418,240B(10GiB)·메시지당 100개, 외부망 접속 `external_access`(기본 `false`)·`external_hosts`·`tls_cert_path`/`tls_key_path` — 최초 설정 후 무조작 자동 기동 및 콘솔 `[S]` 설정 메뉴로 수정)
2. **Windows x64 데스크톱 클라이언트 (`local-messenger-desktop.exe`) — Wails v2 + 내장 React + Go 통신 계층**
   - **구조 경계:** 공통 React 화면에 `브라우저 어댑터(fetch/WS)`와 `데스크톱 어댑터(제한된 Wails Go 메서드 + 이벤트)`를 분리한다.
   - 데스크톱은 내장 화면만 로드하며 외부 탐색·임의 URL 요청·임의 경로 읽기를 노출하지 않는다.
   - **최초 접속·LAN 서버 자동 감지 (1단계 포함):** 저장된 서버/세션이 없는 최초 실행 시 **직접 주소 입력보다 먼저 같은 서브넷(LAN) UDP 브로드캐스트 탐색을 자동 실행**해 `감지된 서버 목록`(서버명·접속 주소·포트)을 표시한다(새로고침 및 수동 주소 입력 병행, 서버 설정으로 응답 ON/OFF 가능). 자동 감지된 서버라도 **자동 신뢰·자동 로그인은 금지**하며 선택 후 반드시 TOFU 지문 대조를 거친다.
   - **자동 로그인(재실행 세션 유지, 1단계 포함):** 로그인 성공 후 사용자가 로그아웃하기 전까지 재실행 시 자동 로그인한다. 세션 토큰은 JS나 평문 파일에 두지 않고 **Windows DPAPI(`CryptProtectData`, 현재 사용자 범위)로 암호화**해 Go 계층이 로컬 사용자 폴더에 보관한다. 재실행 시 ① 핀닝된 TLS 지문 검증 → ② `GET /api/v1/auth/me` 검증 순으로 진행하며, **지문 불일치·세션 만료·계정 비활성화/초기화·로그아웃 시 즉시 로컬 암호화 세션을 폐기**한다.
   - **파일 스트리밍 (B-01 A안 확정 — 10GiB · 100개):** 첨부 업로드는 네이티브 다중 파일 대화상자(`OpenMultipleFilesDialog`)와 **Wails 네이티브 파일 드롭(`OnFileDrop`, 파일 경로 직접 전달)**으로 Go가 로컬 복사·Base64 없이 직접 스트리밍하며, `Ctrl+V` 클립보드 이미지만 크기 제한 청크(50MB 이하)로 전달한다(대용량 전체 JSON 직렬화 금지). 파일당 기본 10GiB(`10,737,418,240B`), 메시지당 최대 100개를 허용하고, 고정 5분 제한 대신 **유휴(진행) 타임아웃**(데이터 무흐름 시에만 절단)과 전송 **진행률(%)·취소 UI**를 제공한다.
   - **오프라인 배포:** 대상 PC에 WebView2 Runtime이 있으면 경량 배포, 없으면 `Wails WebviewBrowserPath`로 지정한 **x64 Fixed Version Runtime 동봉 폴더**를 제공한다(자동 다운로드 미사용, 250MB+ 용량 사용자 허용 완료; Windows 10 비패키지 앱 폴더 권한 지침 반영).

### 1.2 인증서(TOFU)·세션·최초 설정 계약
1. **자체 서명 리프 인증서:** 서버마다 독립 키 생성, SAN에 실제 접속 호스트명·IP 포함, 서버 콘솔에 **리프 인증서 DER의 SHA-256 지문**을 출력한다.
2. **최초 접속(신뢰 확인 전용):** 데스크톱 앱은 로그인·쿠키·업무 데이터 전송 없이(자격증명 전송 0건) 서버 인증서만 조회해 지문을 표시하고, 사용자가 서버 콘솔/운영자 전달 지문과 대조 후 `[신뢰 및 연결]`을 눌러야만 저장한다(취소 시 미저장). 승인된 `(host:port, sha256_fingerprint, cert_pem)`은 Windows 사용자별 로컬 설정에 보관하며 OS 전역 신뢰 저장소는 건드리지 않는다.
3. **승인 후 TLS 검증 및 외부망 옵션(B-03):** Go 통신 계층이 HTTPS와 WSS 모두에 동일한 `tls.Config`를 주입한다. 자체 서명 리프 인증서는 기존 TOFU 전용 신뢰 풀 + `x509.Certificate.Verify`(호스트/IP·유효기간·서버 EKU) + `VerifyConnection` 지문 일치를 매 연결 검증한다. 서버가 `external_access: true`(기본 `false`)로 외부 공인 CA 서명 인증서를 제공할 때는 Windows 시스템 신뢰 루트 CA 검증(`TLS 1.3`·SAN·유효기간·`ServerAuth` EKU)으로 연결을 허용하며, `external_access: false`에서는 서버가 실제 `RemoteAddr` 기준 루프백·사설망 대역(RFC1918·링크로컬·IPv6 ULA/링크로컬)만 허용하고 공인 IP를 `403`으로 차단한다. 교차 호스트 리디렉션과 평문 다운그레이드는 항상 거부한다. 지문 변경 시 자동 재시도를 즉시 중단하고 연결·세션·재개 캐시를 비운 뒤 명시적 재등록을 요구한다.
4. **세션·자동 로그인·CSRF·Origin:** Go가 서버별 쿠키 저장소와 CSRF 토큰을 관리하며(자동 로그인용 세션은 Windows DPAPI 암호화 저장), 세션 토큰을 JS/URL로 노출하지 않는다. 로그인 쿠키를 WSS에도 전달하고 정확한 HTTPS `Origin`과 `X-CSRF-Token` 헤더를 사용한다. 서버는 `Origin`만으로 인증하지 않으며, 비밀번호는 `Argon2id`, DB 세션은 `SHA-256(token)`만 저장한다.
5. **최초 관리자 설정:** 프록시 헤더가 아닌 실제 루프백 `RemoteAddr`(`127.0.0.1`/`::1`)와 `Host`를 검사한다. 일회성 8자리 코드는 만료시간(10분)·시도 횟수 제한(5회)을 두고, 관리자 생성과 `app_meta.setup_completed = '1'`을 **같은 트랜잭션**에 영구 기록한다(이후 `users`가 0이어도 재개하지 않음). 서버 PC에 클라이언트가 없는 경우를 위해 **서버 콘솔 CLI 최초 등록 및 관리자 복구 절차**도 함께 제공한다.
6. **권한 회수·임시 암호:** 마지막 활성 관리자 보호는 비활성화/권한 변경과 **원자적 트랜잭션**으로 처리한다. 비활성화·초기화 시 `sessions` 삭제 + 활성 WS `session_revoked` 전송·종료 + 이미 큐에 든 발송 차단. `must_change_password = 1` 계정은 비밀번호 변경 전 일반 API·WS 차단(`403 PASSWORD_CHANGE_REQUIRED`).

---

## 2. 데이터베이스 스키마 (SQLite 3.51.3+, WAL)

연결 초기화: `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;` *(정전 내구성이 필요할 경우 `FULL` 옵션 제공)*  
쓰기는 단일 직렬화 writer 풀로 실행하되 `SQLITE_BUSY` 제한 재시도를 유지한다.

```sql
CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('O','P','D')), -- O:공개, P:비공개, D:1:1 DM
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  dm_user_a TEXT REFERENCES users(id),
  dm_user_b TEXT REFERENCES users(id),
  creator_id TEXT NOT NULL REFERENCES users(id),
  last_seq INTEGER NOT NULL DEFAULT 0, -- 채널 내 모든 상태 변경(글/수정/삭제/반응/고정) 단일 단조 순번
  last_post_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (type = 'D' AND dm_user_a IS NOT NULL AND dm_user_b IS NOT NULL AND dm_user_a < dm_user_b)
    OR (type IN ('O','P') AND dm_user_a IS NULL AND dm_user_b IS NULL)
  ),
  UNIQUE(dm_user_a, dm_user_b)
);

CREATE TABLE channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  joined_seq INTEGER NOT NULL DEFAULT 0,         -- 가입/재초대 시 channels.last_seq + 1
  last_read_root_seq INTEGER NOT NULL DEFAULT 0, -- 보이는 실제 순번만 허용, 최댓값 병합
  is_muted INTEGER NOT NULL DEFAULT 0 CHECK (is_muted IN (0,1)),
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX idx_channel_members_user ON channel_members(user_id, channel_id);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_seq INTEGER NOT NULL, -- 최초 생성 시 할당된 channels.last_seq
  user_id TEXT NOT NULL REFERENCES users(id),
  client_request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,   -- (channel_id, root_id, 초기 message, 정렬된 file_ids) 불변 요약
  root_id TEXT NULL,            -- NULL=루트, NOT NULL=동일 채널 루트 글 답글
  message TEXT NOT NULL,
  search_text_nfc TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1)),
  pinned_by TEXT REFERENCES users(id),
  pinned_at INTEGER,
  edit_at INTEGER NOT NULL DEFAULT 0,
  delete_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(channel_id, id),
  UNIQUE(user_id, client_request_id),
  UNIQUE(channel_id, created_seq),
  FOREIGN KEY (channel_id, root_id) REFERENCES posts(channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_posts_chan_root_seq ON posts(channel_id, created_seq) WHERE root_id IS NULL;
CREATE INDEX idx_posts_root ON posts(channel_id, root_id, created_seq) WHERE root_id IS NOT NULL;

CREATE TABLE post_mentions (
  channel_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  mentioned_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, mentioned_user_id),
  FOREIGN KEY (channel_id, post_id) REFERENCES posts(channel_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_mentions_unread ON post_mentions(mentioned_user_id, channel_id, is_read);

CREATE TABLE reactions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji_name)
);

CREATE TABLE file_infos (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  post_id TEXT NULL,
  original_name_nfc TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10737418240),
  storage_path TEXT NOT NULL,
  preview_path TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (channel_id, post_id) REFERENCES posts(channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_file_infos_post ON file_infos(post_id) WHERE post_id IS NOT NULL;

CREATE TABLE channel_events (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  channel_event_seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  post_id TEXT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, channel_event_seq)
);
```

### 무결성·가시성(D-04)·삭제·미독(D-05) 규칙
- **DM 불변성:** `D` 채널은 초대·탈퇴 API를 차단(`400`)하고 2명 고정.
- **스레드·첨부 검증 및 DB v2 마이그레이션:** 답글 작성 시 대상 `root_id`의 `root_id IS NULL`(실제 루트, 2단 중첩 금지)과 동일 `channel_id`를 검증한다. 메시지당 첨부는 최대 100개까지 허용하며, 첨부 연결 시 `UPDATE file_infos SET post_id=? WHERE id=? AND post_id IS NULL AND uploader_id=? AND channel_id=?` 조건부 갱신 건수가 요청 파일 수와 일치해야 한다. 기존 `user_version=1` DB(`<= 50000000`)는 `PRAGMA user_version=2` 마이그레이션으로 `file_infos`를 무손실 재생성해 10GiB(`10737418240`) 상한을 적용한다.
- **비공개 채널 가입·재가입(D-04):** 가입·재초대와 글 생성은 동일 직렬 writer 순서로 처리하며 `joined_seq = channels.last_seq + 1`로 설정(재초대 시 이전 읽음·복구 커서 초기화). `P` 채널에서는 원글 `created_seq >= joined_seq`인 글만 노출하며, 가입 전 루트에 달린 새 답글도 **스레드 전체 숨김** 처리한다. 과거 글 편집·고정·검색·멘션·첨부·알림·이벤트 재생 모두 원글 `created_seq` 기준으로 동일 필터를 적용한다.
- **편집·삭제·멘션:** 편집 시 `post_mentions`를 재계산한다. 삭제 시 **동일 트랜잭션**에서 `delete_at` 설정 + `message = ''` + `search_text_nfc = ''` + `is_pinned = 0` + `post_mentions` 삭제 + 첨부 접근 차단을 처리하며, 답글이 있는 삭제 루트는 본문 없는 자리표시자("삭제된 메시지입니다")로 유지한다. 과거 `channel_events` 재생 시 이미 삭제된 글의 본문은 재노출하지 않는다(삭제 마스킹 또는 최신 상태 참조).
- **미독·멘션 읽음:** 채널 미독은 `root_id IS NULL AND delete_at = 0 AND user_id != :me AND created_seq > :last_read_root_seq` (+ `P` 채널 `created_seq >= joined_seq`). 읽음 API는 해당 채널의 보이는 실제 `created_seq`만 허용하고 `MAX`로만 갱신한다. 답글 내 멘션은 `post_mentions.is_read`로 루트 읽음과 독립 관리한다.

---

## 3. REST API 명세 (`/api/v1`)

| 구분 | 메서드 & 경로 | 설명 및 권한·검증 |
|---|---|---|
| 초기설정 | `GET /setup/status`, `POST /setup/admin` | 실제 루프백 + Host 검증, 1회성 코드(만료·시도 제한), 완료 플래그 원자 기록 |
| 인증/사용자 | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/password`, `PATCH /auth/profile`, `GET /users?q=...` | `GET /users`는 활성 사용자 최소 프로필(`id, username, display_name, is_active`)만 반환(DM/멘션/초대용) |
| 관리자 | `GET/POST /admin/users`, `PATCH /admin/users/{id}/status`, `POST /admin/users/{id}/reset-password` | `admin` 전용, 마지막 활성 관리자 원자 보호, 세션·WS 즉시 폐기 |
| 채널/DM | `GET/POST /channels`, `POST /channels/dm`, `POST /channels/{id}/join`, `GET/POST /channels/{id}/members`, `DELETE /channels/{id}/members/{uid}` | 공개 가입은 본인 가능; 비공개 초대는 채널 멤버·관리자, 타인 강제 퇴장은 채널 생성자·관리자만 허용; DM 초대/탈퇴 금지 |
| 메시지/고정 | `GET/POST /channels/{id}/posts`, `GET /channels/{id}/pins`, `GET /posts/{id}/thread`, `PATCH/DELETE /posts/{id}`, `POST/DELETE /posts/{id}/pin` | 멱등 키 `(user_id, client_request_id)` + `request_hash` 검증(편집 후 재시도에도 중복 생성 없음, 권한 재검사); 고정/해제는 채널 멤버·관리자 허용 |
| 반응/읽음 | `POST/DELETE /posts/{id}/reactions`, `POST /channels/{id}/read`, `POST /mentions/read` | 읽음 순번은 보이는 실제 순번 검증 후 `MAX` 갱신; 멘션 읽음은 대상 `post_ids` 또는 `channel_id` 단위 갱신 |
| 파일 | `POST /channels/{id}/files`, `DELETE /files/{id}`, `GET /files/{id}`, `GET /files/{id}/preview` | 기본 10GiB(`10,737,418,240B`, 서버 설정 조정 가능)·메시지당 100개 스트리밍, 고정 시간 대신 유휴(진행) 타임아웃, 임시 파일 닫기 후 이동, 래스터 재인코딩 미리보기, RFC 5987 UTF-8 한글 파일명, 미연결 파일 업로더 전용 조회·즉시 삭제 및 실행 중 주기적 고아 정리 |
| 검색/복구 | `GET /search?q=...&channel_id=...`, `GET /channels/{id}/events?since_seq=...`, `GET /channels/{id}/snapshot` | 검색: NFC + D-04/권한 필터 + 매개변수화 `instr`; 복구: 권한 필터로 빈 결과여도 `{events, next_seq, latest_seq}` 반환, 보존 만료 시 `410` → `snapshot`(동일 읽기 트랜잭션 상태 + `latest_seq`) 재조회 |

---

## 4. WebSocket 프로토콜 (`/api/v1/ws`)

- **연결:** `wss://<host>:<port>/api/v1/ws?connection_id=<cid>&sequence_number=<seq>` (세션 쿠키 + 정확한 HTTPS `Origin` 검증; 연결 seq와 영속 `channel_event_seq`는 분리 관리).
- **복구·권한 회수:**
  1. `hello` 수신 시 `channels_latest_seq`와 로컬 커서를 대조해 **재연결 없이도** 발행 누락이나 제거된 채널을 감지·동기화한다.
  2. `connection_id` 변경, `msg.seq !== expected_seq`(`4001`), 클라이언트 버퍼 상한(예: 500건) 초과 시 채널별 `events` 또는 `snapshot`으로 재동기화한다.
  3. 30초 `ping`/`pong`(타임아웃 `4000`), 지수 백오프 + 랜덤 지터.
  4. 탈퇴·세션 폐기 시 즉시 구독 해제 및 큐 대기 메시지 발송 차단.
- **영속 복구 대상 이벤트:** `posted`, `post_edited`, `post_deleted`, `post_pinned`, `post_unpinned`, `reaction_added`, `reaction_removed`, `channel_created`, `channel_updated`, `channel_member_updated`, `thread_updated`.
- **휘발성 이벤트(복구 제외):** `hello`, `typing`(2초 쓰로틀, 4초 자동 만료), `status_change`, `session_revoked`.

---

## 5. 화면·UI/UX 및 애니메이션 명세 (한국어 기본)

- **레이아웃 (Mattermost 3단):** 좌측 사이드바(`248px`), 중앙 타임라인(`1fr`), 우측 스레드/검색/고정글 패널(`380px`, `200ms ease-out` 슬라이드, 좁은 화면 오버레이).
- **타이포그래피·테마:** 외부 웹폰트 0, `"Malgun Gothic", "Segoe UI", sans-serif` + `Consolas, monospace`. 다크/라이트 토큰, 한국어 날짜/시간 표기.
- **마이크로 애니메이션 & UX (`prefers-reduced-motion` 존중):**
  - 메시지 Hover 액션 툴바 `120ms` 페이드 인, 과거 스크롤 중 새 글 도착 시 **"새 메시지 ↓" 플로팅 점프 버튼**, 이모지 반응 스케일 팝(`150ms`), 파일 드래그 오버 드롭존 오버레이.
  - `Ctrl+V` 클립보드 이미지 붙여넣기(청크 전송), 이미지 라이트박스(확대/다운로드/ESC 닫기), `@멘션` 자동완성 팝업, 타이핑 표시(4초 만료), 재연결 배너·실패 재전송 버튼·스켈레톤 로딩.
  - 한글 IME: `isComposing`/`keyCode === 229` 조합 중 Enter 차단, `Shift+Enter` 줄바꿈, 빈 입력창 `↑` 마지막 본인 글 수정, `Esc` 취소, 전송 시 활성 `channel_id` 검증.

---

## 6. 단계별 구현 순서 및 개발 PC 사전 준비

### 단계별 구현 순서 (1단계 데스크톱 최소 연결 포함)
1. **1단계(코어 기동·보안·데스크톱 선행 시험):** Go 서버 기동, SQLite WAL/직렬화/DDL 마이그레이션, 자체 서명 리프 TLS + 콘솔 지문 출력, **LAN UDP 서버 자동 감지 응답**, 루프백·콘솔 최초 관리자 설정, 로그인/세션/CSRF, `go:embed` 최소 화면 + **Wails v2 데스크톱 앱(최초 실행 시 LAN 자동 검색 목록 우선 표시 + 수동 입력 병행, TOFU 인증서 승인·취소·지문 변경 차단, DPAPI 자동 로그인·로그아웃/폐기 검증, HTTPS/WSS 연결 시험)**.
2. **2단계(핵심 메시징):** 채널/DM(D-04 포함), Posts/스레드/멱등성, `channel_events` + WS 재연결/복구/스냅샷, `last_read_root_seq` 미독.
3. **3단계(확장 기능):** 파일 스트리밍 업로드/재인코딩 미리보기/UTF-8 다운로드, NFC `instr` 검색, 반응, 고정 글, `@멘션`·멘션 읽음, 타이핑, 접속 상태.
4. **4단계(UI 고도화·오프라인 배포):** Mattermost 스타일 한국어 UI·애니메이션 완성, Windows OS 알림·트레이 복원, x64 Fixed Version WebView2 오프라인 패키지 구성 및 **실제 Windows x64 단말 검증**.
5. **5단계(차기 개선 — B-01·B-02, 사용자 확정):** B-01 대용량 첨부(10GiB·100개·A안, DB v2, 네이티브 다중 선택·`OnFileDrop` 직접 스트리밍, 유휴 타임아웃, 진행률/취소 UI, `DELETE /files/{id}`·주기 정리) 및 B-02 서버 CLI 초보자용 박스 UI·`config.json` 무조작 자동 기동·온디맨드 `[S]` 설정/복구 메뉴·오류 시 창 닫힘 방지.
6. **6단계(차기 개선 — B-03, 사용자 확정):** 외부망 접속 On/Off 옵션(`external_access`, 기본 `false`/내부망 전용 `RemoteAddr` 사설 대역 강제 차단; `true` 시 `external_hosts`·공인 TLS 인증서 경로 또는 외부 SAN 자체 서명 재발급 + 데스크톱 공인 CA 검증 보완, `/setup/*` 루프백·LAN UDP 사설 서브넷 불변 유지).
7. **7단계(브랜딩·아이콘 — B-04, 사용자 확정):** 정식 명칭 **`랜톡` (`LanTalk`)** 및 시안 A 아이콘(`docs/brand/lantalk_icon.svg`, `docs/brand/icon_concept_a.jpg`) 적용 — 실행 파일(`lantalk-server.exe`, `lantalk-desktop.exe`)·배포 ZIP(`lantalk-x64-{light,fixed}.zip`)·UI/알림/트레이/콘솔 명칭 통일, 투명 배경 멀티 해상도 `.ico` + Windows `.syso` 리소스(`amd64`/`arm64`)·트레이 아이콘·웹 `favicon` 내장(DPAPI·쿠키·UDP 프로토콜·`LocalMessenger` 설정 경로는 기존 호환 유지).

### 개발 PC(Windows ARM64) 사전 설치 목록
1. **Go 1.27 계열 최신 패치 (Windows ARM64 MSI)** — https://go.dev/dl/
2. **Node.js 24 LTS (Windows ARM64 MSI, npm 포함)** — https://nodejs.org/dist/latest-v24.x/
3. **Wails CLI v2.17.4** — `go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.4`
*(Rust·MSVC·GCC·SQLite 서버는 선행 조건에서 제외)*
