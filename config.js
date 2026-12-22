// AI 비서실 대시보드 설정
// GitHub Pages 에 올리기 전에 아래 두 값을 채우세요.
// 이 파일은 공개 저장소에 올라갑니다 — 비밀값(공용 키 RELAY_SHARED_KEY, 세션 시크릿 등)은 절대 넣지 마세요.
// 여기의 두 값(Google OAuth 클라이언트 ID, Render 릴레이 주소)은 공개되어도 괜찮은 값입니다.
window.AI_OFFICE_CONFIG = {
  // Google Cloud Console > API 및 서비스 > 사용자 인증 정보 > OAuth 2.0 클라이언트 ID (웹 애플리케이션)
  // 승인된 자바스크립트 원본에 https://mycom8244.github.io 를 등록하세요.
  GOOGLE_CLIENT_ID: "586376600181-s55klu5jm91g2o8nnvsltr4mtbq22pt5.apps.googleusercontent.com",

  // Render 에 배포한 ai-office-relay 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://ai-office-relay-1efq.onrender.com"
};
