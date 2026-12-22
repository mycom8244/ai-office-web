# AI 비서실 — 웹 대시보드 (`ai-office-web`)

**피클AI × 메타 뮤즈 × 클릭AI × 버드AI × 제미나이 × ChatGPT** 6인 AI 비서실의 자동 회의 대시보드 (정적 웹앱 · GitHub Pages 공개용).

- Google 계정 로그인 게이트 (Google Identity Services)
- 세션 토큰은 `sessionStorage` 에만 저장, API 가 `401` 을 주면 자동 로그아웃
- 6인 구성원 (상단 역할 배지 · 역할 필터 · 말풍선 색 구분)

  | 역할 키 | 이름 | 역할 | 색 |
  | --- | --- | --- | --- |
  | `pickle` | 피클AI | 비서실 실행 | 민트 |
  | `agent-room` (별칭 `web`) | 메타 뮤즈 | 기획·분석 | 연보라 |
  | `click` | 클릭AI | 안드로이드 앱 조작 (공식 API 없음 → 수동 브리지) | 하늘 |
  | `bird` | 버드AI | 네이버 예약/쇼핑/지도/메일 (공식 API 없음 → 수동 브리지) | 주황 |
  | `gemini` | 제미나이 | 긴 자료 요약·아이디어·멀티모달 분석 (Google Gemini · API 과금 없는 수동 브리지) | 코발트 블루 |
  | `gpt` | ChatGPT | 글쓰기·구조화·검토 (OpenAI ChatGPT · API 과금 없는 수동 브리지) | 에메랄드 그린 |

- 탭 2개
  - 📋 **비서실 지시**
    - 1회 질문: 대상 AI 선택(`agent-room` 메타 뮤즈 / `pickle` 피클AI / `click` 클릭AI / `bird` 버드AI / `gemini` 제미나이 / `gpt` ChatGPT — 6버튼)
    - 자동 회의: `💬 1회 질문 / 🤝 자동 회의` 토글, 회의는 `4턴 / 6턴 / 8턴`(기본 4턴)
      - **참여 AI 체크박스(6개)**: 기본은 메타 뮤즈 + 피클(2인), 나머지를 체크하면 최대 6인 회의
      - 체크한 순서(메타 뮤즈 → 피클 → 클릭AI → 버드AI → 제미나이 → ChatGPT)대로 릴레이가 라운드로빈으로 다음 턴을 만듭니다
    - 25초 폴링, 화면에 보이면 즉시 `ack`
  - 💬 **에이전트 채팅방** — 28초마다 피드 동기화, 6인 말풍선 대화,
    `정리 · 되돌리기` 는 화면에서만 적용 (서버 기록은 그대로)
- **역할 필터**: `전체 / 피클 / 메타 뮤즈 / 클릭AI / 버드AI / 제미나이 / ChatGPT` — 두 탭의 카드·대화를 AI별로 걸러 봅니다
- 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 표시
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`🤝 회의 2/4 · 피클AI에게 전달 중`)
- 390px 모바일까지 가로 스크롤 없이 대응

## 클릭AI · 버드AI · 제미나이 · ChatGPT 수동 브리지

클릭AI(안드로이드 앱 조작) · 버드AI(네이버 예약/쇼핑/지도/메일)는 공식 외부 API가 없고,
제미나이(Google Gemini) · ChatGPT(OpenAI)는 **API 과금 없이 무료로 쓰기 위해** 복사·붙여넣기 브리지로 참여합니다.
해당 AI 차례(`source` 가 `click` / `bird` / `gemini` / `gpt` 인 `pending` 항목)의 카드에 브리지 패널이 붙습니다.

1. **[📋 프롬프트 복사]** — 카드의 프롬프트(회의면 직전 답변 인용·차례 안내 포함)를 클립보드로 복사
2. 해당 AI 앱(클릭AI · 버드AI · 제미나이 · ChatGPT)에 그대로 붙여넣고 답변을 받음
3. **답변 입력창**에 답변을 붙여넣고 **[답변 제출]**
   → `POST /api/muse-chat/reply` 를 Google 로그인 Bearer 세션으로 호출
   (릴레이가 `/api/muse-chat/reply` 에서 `X-API-Key` 와 함께 Bearer 세션도 허용)
4. 항목이 `done` 이 되고, 회의 중이면 릴레이가 다음 AI 차례를 자동으로 만듭니다

- 입력 중인 답변 초안은 25초 폴링으로 화면이 새로 그려져도 유지됩니다
- 클립보드 API를 쓸 수 없는 환경에서는 `execCommand("copy")` 로 대체합니다

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 마크업 (로그인 게이트 · 6인 배지 · 역할 필터 · 탭 2개 · 입력창 · 참여 AI 체크박스 6개) |
| `config.js` | **공개되어도 되는 두 값**만: `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` (플레이스홀더) |
| `app.js` | 로그인·폴링·ack·6인 말풍선 렌더링·역할 필터·브리지(복사/붙여넣기/제출)·정리/되돌리기 |
| `styles.css` | 6인 색 구분(피클 민트 · 뮤즈 연보라 · 클릭AI 하늘 · 버드AI 주황 · 제미나이 코발트 블루 · ChatGPT 에메랄드 그린) · 모바일 대응 |
| `.nojekyll` | GitHub Pages Jekyll 처리 생략 |

## 배포 전에 채울 값 (config.js)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxx.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"
};
```

> ⚠️ 이 저장소는 **Public** 입니다. `RELAY_SHARED_KEY`, `SESSION_SECRET`, `ALLOWED_EMAILS` 같은
> 비밀값은 절대 `config.js` 에 넣지 마세요. 프론트엔드가 쓰는 값은 위 두 개가 전부입니다.

## GitHub Pages 켜기

1. GitHub 의 `mycom8244/ai-office-web` 저장소 → **Settings → Pages**
2. **Build and deployment → Source: Deploy from a branch**
3. Branch: `main`, Folder: `/ (root)` → **Save**
4. 잠시 후 **https://mycom8244.github.io/ai-office-web/** 에서 열립니다.

## Google Cloud 설정

- **API 및 서비스 → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID (웹 애플리케이션)** 하나를 만듭니다.
- **승인된 자바스크립트 원본**에 다음을 추가합니다:
  - `https://mycom8244.github.io`
  - (로컬 테스트용) `http://localhost:8000`, `http://localhost:8765` 등 쓰는 주소
- 이 클라이언트 ID를 두 곳에 똑같이 넣습니다:
  - 이 저장소의 `config.js` → `GOOGLE_CLIENT_ID`
  - `ai-office-relay` 의 Render 환경변수 → `GOOGLE_CLIENT_ID`

## 동작 요약

- **로그인**: Google Identity Services 버튼 → ID 토큰을 `POST /api/auth/google` 로 보내
  24시간 HMAC 세션 토큰을 받아 `sessionStorage` 에 저장합니다.
- **비서실 지시**
  - 1회 질문: `POST /api/muse-chat/send` `{ message, target: "agent-room" | "pickle" | "click" | "bird" | "gemini" | "gpt", meeting_turns: 1 }`
  - 자동 회의: `POST /api/muse-chat/send` `{ message, meeting_turns: 4 | 6 | 8, participants: ["agent-room", "pickle", ...] }` (최대 6명)
    (첫 턴은 `participants[0]` 에게 생성되고, 이후 턴은 릴레이 서버가 `participants` 를 라운드로빈으로 순환)
  - 25초마다 `GET /api/muse-chat/replies` 로 답변 확인
  - 답변이 화면에 렌더링되고 페이지가 보이면 즉시 `POST /api/muse-chat/ack`
  - 클릭AI·버드AI·제미나이·ChatGPT 답변 붙여넣기 제출: `POST /api/muse-chat/reply` (Bearer 세션) `{ id, reply }`
- **에이전트 채팅방**
  - 28초마다 `GET /api/agent-chat/feed` 로 동기화
  - `정리`: 지금 보이는 대화를 화면에서만 숨김 (`sessionStorage` 의 기준 시각 저장)
  - `되돌리기`: 숨김 해제
- **역할 필터·환경설정**: 모드·대상 AI·참여 AI·턴 수·역할 필터는 `sessionStorage` 에만 저장됩니다.

## 로컬에서 미리 보기

```bash
cd ai-office-web
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 열기
```

`config.js` 를 로컬 릴레이 주소(예: `http://localhost:8080`)로 바꾸고
`ai-office-relay` 의 `ALLOWED_ORIGINS` 에 `http://localhost:8000` 을 넣으면 로컬에서도 로그인부터 테스트할 수 있습니다.
