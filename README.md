# AI 비서실 — 웹 대시보드 (`ai-office-web`)

피클AI × 메타 뮤즈 **자동 회의** 대시보드 (정적 웹앱 · GitHub Pages 공개용).

- Google 계정 로그인 게이트 (Google Identity Services)
- 세션 토큰은 `sessionStorage` 에만 저장, API 가 `401` 을 주면 자동 로그아웃
- 탭 2개
  - 📋 **비서실 지시** — 대상(메타 뮤즈 / 피클AI) 선택 → 1회 질문, `💬 1회 질문 / 🤝 자동 회의` 토글,
    회의는 `4턴 / 6턴 / 8턴`(기본 4턴) 선택, 25초 폴링, 화면에 보이면 즉시 `ack`
  - 💬 **에이전트 채팅방** — 28초마다 피드 동기화, 3인 말풍선 대화,
    `정리 · 되돌리기` 는 화면에서만 적용 (서버 기록은 그대로)
- 3인 색 구분: **나** 오른쪽 노랑 `#FEE500` · **피클AI** 왼쪽 민트 · **메타 뮤즈** 왼쪽 연보라
- 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 표시
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`🤝 회의 2/4 · 피클AI에게 전달 중`)
- 390px 모바일까지 가로 스크롤 없이 대응

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 마크업 (로그인 게이트 · 탭 2개 · 입력창) |
| `config.js` | **공개되어도 되는 두 값**만: `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` (플레이스홀더) |
| `app.js` | 로그인·폴링·ack·말풍선 렌더링·정리/되돌리기 |
| `styles.css` | 3인 색 구분·모바일 대응 스타일 |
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
  - 1회 질문: `POST /api/muse-chat/send` `{ message, target: "muse" | "pickle", meeting_turns: 1 }`
  - 자동 회의: `POST /api/muse-chat/send` `{ message, meeting_turns: 4 | 6 | 8 }`
    (첫 턴은 메타 뮤즈에게 생성되고, 이후 턴은 릴레이 서버가 번갈아 만듭니다)
  - 25초마다 `GET /api/muse-chat/replies` 로 답변 확인
  - 답변이 화면에 렌더링되고 페이지가 보이면 즉시 `POST /api/muse-chat/ack`
- **에이전트 채팅방**
  - 28초마다 `GET /api/agent-chat/feed` 로 동기화
  - `정리`: 지금 보이는 대화를 화면에서만 숨김 (`sessionStorage` 의 기준 시각 저장)
  - `되돌리기`: 숨김 해제

## 로컬에서 미리 보기

```bash
cd ai-office-web
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 열기
```

`config.js` 를 로컬 릴레이 주소(예: `http://localhost:8080`)로 바꾸고
`ai-office-relay` 의 `ALLOWED_ORIGINS` 에 `http://localhost:8000` 을 넣으면 로컬에서도 로그인부터 테스트할 수 있습니다.
