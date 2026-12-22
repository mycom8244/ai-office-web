/* AI 비서실 대시보드 — GitHub Pages 정적 앱 (6인: 피클 · 메타 뮤즈 · 클릭AI · 버드AI · 제미나이 · ChatGPT)
 *
 * - Google Identity Services 로그인 → POST /api/auth/google → 24시간 세션 토큰
 * - 세션 토큰은 sessionStorage 에만 저장, API 가 401 을 주면 로그아웃 화면으로 전환
 * - 탭 1 비서실 지시: 대상 AI(메타 뮤즈/피클/클릭AI/버드AI/제미나이/ChatGPT) · 1회 질문 / 자동 회의(4·6·8턴)
 *   · 회의 참여 AI 체크박스(기본 메타 뮤즈+피클, 최대 6인)
 *   · 25초 폴링 · 화면에 보이면 즉시 ack
 * - 클릭AI(click)·버드AI(bird)·제미나이(gemini)·ChatGPT(gpt)는 API 과금 없는 수동 브리지:
 *   pending 카드에서 [프롬프트 복사] → 각 앱에 붙여넣기 → [답변 붙여넣기] → POST /api/muse-chat/reply
 *   (웹은 Google Bearer 세션으로 reply 호출 — 릴레이가 허용)
 * - 탭 2 에이전트 채팅방: 28초마다 피드 동기화 · 6인 말풍선(나 노랑, 피클 민트, 뮤즈 연보라,
 *   클릭AI 하늘, 버드AI 주황, 제미나이 코발트 블루, ChatGPT 에메랄드 그린) · 2턴 이후 중계문은 가운데 한 줄 배지 · ‘정리·되돌리기’는 화면에서만
 * - 상단 6인 역할 배지 + 역할 필터(전체/피클/메타 뮤즈/클릭AI/버드AI/제미나이/ChatGPT)
 * - 상단 ‘🗑️ 전체 비우기’: 확인 후 POST /api/muse-chat/clear → 서버의 모든 기록 삭제 · 화면 즉시 갱신
 * - 프론트엔드에는 비밀값이 없다 (config.js 에는 GOOGLE_CLIENT_ID, RELAY_BASE_URL 뿐)
 */
(function () {
  "use strict";

  // ------------------------------------------------------------------
  // 설정 · 상수
  // ------------------------------------------------------------------
  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY_BASE_URL = String(CFG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  var GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  var POLL_REPLIES_MS = 25000; // 비서실 지시: 25초 폴링
  var POLL_FEED_MS = 28000; // 에이전트 채팅방: 28초 피드 동기화
  var TURN_OPTIONS = [4, 6, 8];
  var MAX_TURNS = 10;
  var MEETING_HEADER_RE = /^\[자동 회의 (\d+)\/(\d+)\]\s*주제:\s*/;

  var STORAGE = {
    session: "ai_office_session",
    mode: "ai_office_mode",
    target: "ai_office_target",
    turns: "ai_office_meeting_turns",
    participants: "ai_office_participants",
    roleFilter: "ai_office_role_filter",
    clearedBefore: "ai_office_feed_cleared_before"
  };

  // 회의 참여 AI 선택 순서(라운드로빈 순서) — 릴레이 MEETING_SOURCES 와 같음 (최대 6인)
  var PARTICIPANT_ORDER = ["agent-room", "pickle", "click", "bird", "gemini", "gpt"];
  var DEFAULT_PARTICIPANTS = ["agent-room", "pickle"];
  var TARGET_KEYS = ["agent-room", "pickle", "click", "bird", "gemini", "gpt"];
  var ROLE_FILTERS = ["all", "pickle", "muse", "click", "bird", "gemini", "gpt"];
  // API 과금 없는 무료 복사·붙여넣기 브리지 (click/bird 는 공식 API 없음, gemini/gpt 는 과금 회피)
  var BRIDGE_SOURCES = { click: true, bird: true, gemini: true, gpt: true };

  var SPEAKERS = {
    me: { key: "me", name: "나", avatar: "나" },
    muse: { key: "muse", name: "메타 뮤즈", avatar: "뮤", role: "기획·분석" },
    pickle: { key: "pickle", name: "피클AI", avatar: "피", role: "비서실 실행" },
    click: { key: "click", name: "클릭AI", avatar: "클", role: "안드로이드 앱 조작" },
    bird: { key: "bird", name: "버드AI", avatar: "버", role: "네이버 예약/쇼핑/지도/메일" },
    gemini: { key: "gemini", name: "제미나이", avatar: "제", role: "긴 자료 요약·아이디어·멀티모달 분석" },
    gpt: { key: "gpt", name: "ChatGPT", avatar: "G", role: "글쓰기·구조화·검토" }
  };

  // relay source → 말풍선/카드 색 키
  function speakerKeyForSource(source) {
    if (source === "pickle") return "pickle";
    if (source === "click") return "click";
    if (source === "bird") return "bird";
    if (source === "gemini") return "gemini";
    if (source === "gpt") return "gpt";
    return "muse"; // web · agent-room · 그 외
  }

  // 대상 선택 값(agent-room/pickle/click/bird/gemini/gpt) → 화자 키
  function speakerForTarget(target) {
    return SPEAKERS[speakerKeyForSource(target)] || SPEAKERS.muse;
  }

  var state = {
    session: null,
    activeTab: "instruction",
    mode: "single", // single | meeting
    target: "agent-room", // agent-room | pickle | click | bird | gemini | gpt
    meetingTurns: 4,
    participants: DEFAULT_PARTICIPANTS.slice(), // 체크된 참여 AI (순서 유지)
    roleFilter: "all", // all | pickle | muse | click | bird | gemini | gpt
    items: [], // /api/muse-chat/replies 결과
    feedItems: [], // /api/agent-chat/feed 결과
    answerDrafts: {}, // item.id → 붙여넣은 답변 초안 (폴링 재렌더에도 보존)
    feedClearedBefore: null,
    lastFeedSync: null,
    feedSyncFailed: false,
    busy: { replies: false, feed: false, send: false, reply: {}, clearAll: false },
    timers: { replies: null, feed: null },
    ackedInFlight: new Set(),
    toastTimer: null,
    googleInitialized: false
  };

  var els = {};

  // ------------------------------------------------------------------
  // 작은 유틸
  // ------------------------------------------------------------------
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function ssGet(key, fallback) {
    try {
      var v = window.sessionStorage.getItem(key);
      return v === null ? (fallback === undefined ? null : fallback) : v;
    } catch (e) {
      return fallback === undefined ? null : fallback;
    }
  }

  function ssSet(key, value) {
    try {
      window.sessionStorage.setItem(key, String(value));
    } catch (e) {
      /* 저장 불가 환경(시크릿 모드 등)에서는 조용히 무시 */
    }
  }

  function ssRemove(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function formatCardTime(isoStr) {
    if (!isoStr) return "";
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return String(isoStr);
    var now = new Date();
    var time = formatTime(isoStr);
    var sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return time;
    return d.getMonth() + 1 + "/" + d.getDate() + " " + time;
  }

  function parseMeetingMessage(message) {
    var text = String(message || "");
    var m = MEETING_HEADER_RE.exec(text);
    if (!m) return { isMeeting: false, turn: null, max: null, body: text };
    return {
      isMeeting: true,
      turn: parseInt(m[1], 10),
      max: parseInt(m[2], 10),
      body: text.slice(m[0].length)
    };
  }

  // 항목(source=누구에게 보낸 요청인지)의 답변을 하는 상대
  function replySpeaker(item) {
    return SPEAKERS[speakerKeyForSource(item && item.source)] || SPEAKERS.muse;
  }

  function speakerNameBySource(source) {
    return SPEAKERS[speakerKeyForSource(source)].name;
  }

  function isBridgeItem(item) {
    return !!(item && BRIDGE_SOURCES[item.source]);
  }

  // 공식 외부 API가 없는 AI(클릭AI·버드AI) vs API 과금 없이 브리지로 참여하는 AI(제미나이·ChatGPT)
  function isApiBridge(source) {
    return source === "click" || source === "bird";
  }

  function bridgeIntro(speaker) {
    if (isApiBridge(speaker.key)) return speaker.name + "는 공식 외부 API가 없어요.";
    return speaker.name + "는 API 과금 없이 복사·붙여넣기로 참여해요.";
  }

  function itemPassesFilter(item) {
    if (state.roleFilter === "all") return true;
    return speakerKeyForSource(item && item.source) === state.roleFilter;
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      els.toast.hidden = true;
    }, 3200);
  }

  // ------------------------------------------------------------------
  // 오류 타입 · API 호출
  // ------------------------------------------------------------------
  function HttpError(status, message) {
    this.name = "HttpError";
    this.status = status;
    this.message = message || "HTTP " + status;
  }
  HttpError.prototype = Object.create(Error.prototype);

  function AuthExpiredError() {
    this.name = "AuthExpiredError";
    this.message = "session expired";
  }
  AuthExpiredError.prototype = Object.create(Error.prototype);

  function configReady() {
    return (
      !!RELAY_BASE_URL &&
      !!GOOGLE_CLIENT_ID &&
      !/YOUR_/i.test(RELAY_BASE_URL) &&
      !/YOUR_/i.test(GOOGLE_CLIENT_ID)
    );
  }

  async function apiFetch(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var auth = options.auth !== false;
    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.session && state.session.token) {
      headers["Authorization"] = "Bearer " + state.session.token;
    }

    var resp;
    try {
      resp = await fetch(RELAY_BASE_URL + path, {
        method: method,
        headers: headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        cache: "no-store"
      });
    } catch (err) {
      throw new HttpError(0, "서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
    }

    if (resp.status === 401 && auth) {
      handleUnauthorized();
      throw new AuthExpiredError();
    }

    var text = await resp.text();
    var data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = null;
      }
    }

    if (!resp.ok) {
      if (resp.status === 429) {
        var retry = resp.headers.get("Retry-After");
        throw new HttpError(
          429,
          retry
            ? "요청이 너무 잦아요. " + retry + "초 뒤에 다시 시도해 주세요."
            : "요청이 너무 잦아요. 잠시 후 다시 시도해 주세요."
        );
      }
      var detail = data && (data.detail || data.message);
      throw new HttpError(
        resp.status,
        typeof detail === "string" && detail ? detail : "요청에 실패했어요 (HTTP " + resp.status + ")."
      );
    }
    return data || {};
  }

  // ------------------------------------------------------------------
  // 세션 · 로그인 게이트
  // ------------------------------------------------------------------
  function loadSession() {
    try {
      var raw = ssGet(STORAGE.session);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token) return null;
      if (s.expires_at && Date.parse(s.expires_at) <= Date.now()) {
        ssRemove(STORAGE.session);
        return null;
      }
      return s;
    } catch (e) {
      return null;
    }
  }

  function handleUnauthorized() {
    state.session = null;
    ssRemove(STORAGE.session);
    state.items = [];
    state.feedItems = [];
    showLogin("로그인이 만료됐어요. 다시 로그인해 주세요.", "error");
  }

  function showLogin(message, tone) {
    stopPolling();
    if (els.appView) els.appView.hidden = true;
    if (els.loginView) els.loginView.hidden = false;
    setLoginMessage(message || "", tone || "error");
    renderGoogleButton();
  }

  function setLoginMessage(message, tone) {
    if (!els.loginError) return;
    els.loginError.textContent = message || "";
    els.loginError.hidden = !message;
    els.loginError.className = "login-message" + (tone === "info" ? " info" : "");
  }

  function renderGoogleButton() {
    if (!els.loginView || els.loginView.hidden) return;
    if (!configReady()) {
      setLoginMessage(
        "config.js 의 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 먼저 설정해 주세요.",
        "error"
      );
      return;
    }
    var g = window.google && window.google.accounts && window.google.accounts.id;
    if (!g) return; // Google 스크립트가 아직 안 왔으면 onGoogleLibraryLoad 에서 다시 호출
    try {
      if (!state.googleInitialized) {
        g.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: handleGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: "popup"
        });
        state.googleInitialized = true;
      }
      els.googleButton.innerHTML = "";
      g.renderButton(els.googleButton, {
        theme: "outline",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko"
      });
    } catch (e) {
      setLoginMessage("Google 로그인 버튼을 준비하지 못했어요.", "error");
    }
  }

  async function handleGoogleCredential(response) {
    var credential = response && response.credential;
    if (!credential) {
      setLoginMessage("Google 로그인 응답을 받지 못했어요. 다시 시도해 주세요.", "error");
      return;
    }
    setLoginMessage("", "error");
    try {
      var data = await apiFetch("/api/auth/google", {
        method: "POST",
        body: { id_token: credential },
        auth: false
      });
      if (!data.token) throw new HttpError(500, "로그인 응답에 세션 토큰이 없어요.");
      state.session = { token: data.token, email: data.email || "", expires_at: data.expires_at };
      ssSet(STORAGE.session, JSON.stringify(state.session));
      enterApp();
    } catch (err) {
      if (err && err.status === 403) {
        setLoginMessage("이 Google 계정은 허용 목록에 없어요. 관리자에게 문의해 주세요.", "error");
      } else if (err && err.status === 401) {
        setLoginMessage("Google 인증에 실패했어요. 다시 시도해 주세요.", "error");
      } else if (err && err.status === 503) {
        setLoginMessage("릴레이 서버 설정이 아직 끝나지 않았어요. 잠시 후 다시 시도해 주세요.", "error");
      } else {
        setLoginMessage((err && err.message) || "로그인에 실패했어요.", "error");
      }
    }
  }

  function handleLogout() {
    state.session = null;
    ssRemove(STORAGE.session);
    state.items = [];
    state.feedItems = [];
    state.lastFeedSync = null;
    showLogin("로그아웃했어요.", "info");
  }

  function enterApp() {
    els.loginView.hidden = true;
    els.appView.hidden = false;
    els.userEmail.textContent = (state.session && state.session.email) || "";
    els.userEmail.title = (state.session && state.session.email) || "";
    loadPrefs();
    applyModeUI();
    applyFilterUI();
    switchTab(state.activeTab || "instruction");
    startPolling();
  }

  // ------------------------------------------------------------------
  // 환경설정(모드 · 대상 · 턴 수) — sessionStorage 에만 저장
  // ------------------------------------------------------------------
  function loadPrefs() {
    var mode = ssGet(STORAGE.mode, "single");
    state.mode = mode === "meeting" ? "meeting" : "single";

    var target = ssGet(STORAGE.target, "agent-room");
    if (target === "muse") target = "agent-room"; // 예전 저장값 호환
    state.target = TARGET_KEYS.indexOf(target) >= 0 ? target : "agent-room";

    var turns = parseInt(ssGet(STORAGE.turns, "4"), 10);
    state.meetingTurns = TURN_OPTIONS.indexOf(turns) >= 0 ? turns : 4;

    // 회의 참여 AI (기본: 메타 뮤즈 + 피클)
    var savedParticipants = null;
    try {
      savedParticipants = JSON.parse(ssGet(STORAGE.participants, ""));
    } catch (e) {
      savedParticipants = null;
    }
    if (Array.isArray(savedParticipants)) {
      var picked = PARTICIPANT_ORDER.filter(function (p) {
        return savedParticipants.indexOf(p) >= 0;
      });
      state.participants = picked.length ? picked : DEFAULT_PARTICIPANTS.slice();
    } else {
      state.participants = DEFAULT_PARTICIPANTS.slice();
    }

    var filter = ssGet(STORAGE.roleFilter, "all");
    state.roleFilter = ROLE_FILTERS.indexOf(filter) >= 0 ? filter : "all";

    var cleared = ssGet(STORAGE.clearedBefore, "");
    state.feedClearedBefore = cleared || null;
  }

  function selectedParticipants() {
    // 참여 순서는 항상 PARTICIPANT_ORDER(메타 뮤즈 → 피클 → 클릭AI → 버드AI)
    return PARTICIPANT_ORDER.filter(function (p) {
      return state.participants.indexOf(p) >= 0;
    });
  }

  function applyModeUI() {
    var isMeeting = state.mode === "meeting";

    els.modeSingle.classList.toggle("active", !isMeeting);
    els.modeMeeting.classList.toggle("active", isMeeting);

    els.targetPicker.hidden = isMeeting;
    els.participantsPicker.hidden = !isMeeting;
    els.turnsPicker.hidden = !isMeeting;

    Array.prototype.forEach.call(els.targetPicker.querySelectorAll(".target-btn"), function (btn) {
      var active = btn.getAttribute("data-target") === state.target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    Array.prototype.forEach.call(
      els.participantsPicker.querySelectorAll("input[data-participant]"),
      function (input) {
        input.checked = state.participants.indexOf(input.getAttribute("data-participant")) >= 0;
      }
    );
    Array.prototype.forEach.call(els.turnsPicker.querySelectorAll(".turn-btn"), function (btn) {
      var active = parseInt(btn.getAttribute("data-turns"), 10) === state.meetingTurns;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    updateComposerText();
  }

  function applyFilterUI() {
    if (!els.filterBar) return;
    Array.prototype.forEach.call(els.filterBar.querySelectorAll(".filter-chip"), function (btn) {
      var active = btn.getAttribute("data-filter") === state.roleFilter;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (els.instructionCaption) {
      var label = state.roleFilter === "all" ? "전체" : speakerNameBySource(state.roleFilter);
      els.instructionCaption.textContent =
        state.roleFilter === "all" ? "지시 내역" : "지시 내역 · " + label + " 필터";
    }
  }

  function updateComposerText() {
    if (state.mode === "meeting") {
      var picked = selectedParticipants();
      els.instructionInput.placeholder = "자동 회의 주제를 적어 주세요";
      if (picked.length < 2) {
        els.composerHint.textContent =
          "회의에는 AI를 2명 이상 체크해 주세요. (기본: 메타 뮤즈 + 피클)";
        return;
      }
      var order = picked
        .map(function (p) {
          return speakerNameBySource(p);
        })
        .join(" → ");
      var bridgeNames = picked
        .filter(function (p) {
          return !!BRIDGE_SOURCES[p];
        })
        .map(speakerNameBySource);
      els.composerHint.textContent =
        "참여 AI: " +
        order +
        " · " +
        state.meetingTurns +
        "턴 동안 라운드로빈으로 답해요." +
        (bridgeNames.length
          ? " " + bridgeNames.join("·") + "는 프롬프트 복사 → 답변 붙여넣기로 참여해요."
          : "");
      return;
    }
    var speaker = speakerForTarget(state.target);
    var isBridge = !!BRIDGE_SOURCES[state.target];
    els.instructionInput.placeholder = speaker.name + "에게 맡길 일을 적어 주세요";
    if (state.target === "agent-room") {
      els.composerHint.textContent = "보내면 메타 뮤즈가 답해요. 답장은 25초마다 자동으로 확인해요.";
    } else if (isBridge) {
      els.composerHint.textContent =
        "보내면 " +
        speaker.name +
        " 차례가 생겨요. " +
        (isApiBridge(speaker.key) ? "공식 API가 없어 " : "API 과금 없이 ") +
        "프롬프트를 복사해 " +
        speaker.name +
        " 앱(“" +
        speaker.role +
        "”)에 붙여넣고, 답변을 다시 붙여넣어 주세요.";
    } else {
      els.composerHint.textContent = "보내면 " + speaker.name + "가 답해요. 답장은 25초마다 자동으로 확인해요.";
    }
  }

  // ------------------------------------------------------------------
  // 폴링
  // ------------------------------------------------------------------
  function startPolling() {
    stopPolling();
    state.timers.replies = window.setInterval(function () {
      refreshReplies();
    }, POLL_REPLIES_MS);
    state.timers.feed = window.setInterval(function () {
      refreshFeed();
    }, POLL_FEED_MS);
    refreshReplies({ force: true });
    refreshFeed({ force: true });
  }

  function stopPolling() {
    if (state.timers.replies) window.clearInterval(state.timers.replies);
    if (state.timers.feed) window.clearInterval(state.timers.feed);
    state.timers.replies = null;
    state.timers.feed = null;
  }

  async function refreshReplies(opts) {
    opts = opts || {};
    if (!state.session) return;
    if (document.hidden && !opts.force) return;
    if (state.busy.replies) return;
    state.busy.replies = true;
    try {
      var data = await apiFetch("/api/muse-chat/replies");
      state.items = Array.isArray(data.items) ? data.items : [];
      if (state.activeTab === "instruction") renderInstructionList();
      maybeAckVisible(state.items, "instruction");
    } catch (err) {
      if (!(err instanceof AuthExpiredError)) {
        /* 조용히 지나가고 다음 폴링에서 다시 시도 */
      }
    } finally {
      state.busy.replies = false;
    }
  }

  async function refreshFeed(opts) {
    opts = opts || {};
    if (!state.session) return;
    if (document.hidden && !opts.force) return;
    if (state.busy.feed) return;
    state.busy.feed = true;
    try {
      var firstLoad = state.lastFeedSync === null;
      var wasNearBottom = isNearBottom();
      var data = await apiFetch("/api/agent-chat/feed");
      state.feedItems = Array.isArray(data.items) ? data.items : [];
      state.lastFeedSync = new Date();
      state.feedSyncFailed = false;
      if (state.activeTab === "room") {
        renderFeed({
          scrollToBottom: true,
          forceScroll: firstLoad || wasNearBottom
        });
      }
      maybeAckVisible(state.feedItems, "room");
      updateFeedStatus();
    } catch (err) {
      if (!(err instanceof AuthExpiredError)) {
        state.feedSyncFailed = true;
        updateFeedStatus();
      }
    } finally {
      state.busy.feed = false;
    }
  }

  // ------------------------------------------------------------------
  // ack — 화면에 보이면 즉시 확인 처리
  // ------------------------------------------------------------------
  function maybeAckVisible(items, tab) {
    if (document.visibilityState !== "visible") return;
    if (state.activeTab !== tab) return;
    var ids = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (
        it &&
        it.status === "done" &&
        it.reply &&
        !it.acked &&
        !state.ackedInFlight.has(it.id)
      ) {
        ids.push(it.id);
      }
    }
    if (!ids.length) return;
    ids.forEach(function (id) {
      state.ackedInFlight.add(id);
    });
    sendAck(ids);
  }

  async function sendAck(ids) {
    try {
      await apiFetch("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
      var acked = {};
      ids.forEach(function (id) {
        acked[id] = true;
      });
      [state.items, state.feedItems].forEach(function (list) {
        for (var i = 0; i < list.length; i++) {
          if (acked[list[i].id]) list[i].acked = true;
        }
      });
      ids.forEach(function (id) {
        state.ackedInFlight.delete(id);
      });
      if (state.activeTab === "instruction") renderInstructionList();
      if (state.activeTab === "room") renderFeed({});
    } catch (err) {
      ids.forEach(function (id) {
        state.ackedInFlight.delete(id);
      });
    }
  }

  // ------------------------------------------------------------------
  // 탭 전환
  // ------------------------------------------------------------------
  function switchTab(tab) {
    var isInstruction = tab !== "room";
    state.activeTab = isInstruction ? "instruction" : "room";

    els.tabBtnInstruction.classList.toggle("active", isInstruction);
    els.tabBtnRoom.classList.toggle("active", !isInstruction);
    els.tabBtnInstruction.setAttribute("aria-selected", isInstruction ? "true" : "false");
    els.tabBtnRoom.setAttribute("aria-selected", isInstruction ? "false" : "true");
    els.tabInstruction.hidden = !isInstruction;
    els.tabRoom.hidden = isInstruction;

    if (isInstruction) {
      renderInstructionList();
      refreshReplies();
      window.scrollTo({ top: 0 });
    } else {
      renderFeed({ scrollToBottom: true, forceScroll: false });
      updateFeedStatus();
      refreshFeed();
    }
  }

  // ------------------------------------------------------------------
  // 탭 1: 비서실 지시 — 카드 렌더링
  // ------------------------------------------------------------------
  function emptyState(icon, text) {
    var box = el("div", "empty");
    box.appendChild(el("div", "empty-icon", icon));
    box.appendChild(el("div", "empty-text", text));
    return box;
  }

  function captureAnswerFocus() {
    var active = document.activeElement;
    if (!active || !active.classList || !active.classList.contains("bridge-answer-input")) {
      return null;
    }
    var card = active.closest ? active.closest(".card") : null;
    if (!card) return null;
    return {
      id: card.getAttribute("data-id"),
      start: active.selectionStart,
      end: active.selectionEnd
    };
  }

  function restoreAnswerFocus(info) {
    if (!info || !info.id || !els.instructionList) return;
    var ta = els.instructionList.querySelector(
      '.card[data-id="' + info.id + '"] .bridge-answer-input'
    );
    if (!ta) return;
    ta.focus();
    try {
      ta.setSelectionRange(info.start, info.end);
    } catch (e) {
      /* ignore */
    }
  }

  function renderInstructionList() {
    var list = els.instructionList;
    if (!list) return;
    var focusInfo = captureAnswerFocus();
    list.innerHTML = "";

    var items = state.items
      .slice()
      .sort(function (a, b) {
        var t = String(b.created_at || "").localeCompare(String(a.created_at || ""));
        if (t !== 0) return t;
        return (b.turn_index || 0) - (a.turn_index || 0);
      })
      .filter(itemPassesFilter);

    if (!items.length) {
      list.appendChild(
        emptyState(
          "📋",
          state.roleFilter === "all"
            ? "아직 비서실에 보낸 지시가 없어요.\n아래 입력창에서 1회 질문이나 자동 회의를 시작해 보세요."
            : "‘" +
                speakerNameBySource(state.roleFilter) +
                "’에게 보낸 지시가 아직 없어요.\n위 필터에서 ‘전체’를 누르면 모든 내역을 볼 수 있어요."
        )
      );
      return;
    }

    var frag = document.createDocumentFragment();
    items.forEach(function (item) {
      frag.appendChild(buildInstructionCard(item));
    });
    list.appendChild(frag);
    if (focusInfo) window.requestAnimationFrame(function () { restoreAnswerFocus(focusInfo); });
  }

  function buildInstructionCard(item) {
    var card = el("article", "card");
    card.setAttribute("data-id", item.id);

    var parsed = parseMeetingMessage(item.message);
    var isMeetingItem = (item.max_turns || 1) >= 2;
    var isRelay = isMeetingItem && (item.turn_index || 1) >= 2;
    var speaker = replySpeaker(item);

    // 머리말: 종류 · 시간 · 상태
    var head = el("div", "card-head");
    if (isMeetingItem) {
      head.appendChild(
        el("span", "chip meeting", "🤝 자동 회의 " + item.turn_index + "/" + item.max_turns)
      );
    } else {
      head.appendChild(el("span", "chip " + speaker.key, "💬 " + speaker.name + "에게"));
    }
    head.appendChild(el("span", "card-time", formatCardTime(item.created_at)));
    if (item.status === "pending") {
      head.appendChild(el("span", "chip pending", "답변 대기 중"));
    } else if (!item.acked) {
      head.appendChild(el("span", "chip done", "답변 도착"));
    } else {
      head.appendChild(el("span", "chip acked", "확인됨"));
    }
    card.appendChild(head);

    // 회의 첫 턴에는 참여 AI 순서를 보여 준다
    if (isMeetingItem && (item.turn_index || 1) === 1 && Array.isArray(item.participants) && item.participants.length) {
      var pNames = item.participants
        .map(function (p) {
          return speakerNameBySource(p);
        })
        .join(" → ");
      card.appendChild(el("div", "card-participants", "참여 AI: " + pNames));
    }

    // 질문/주제 또는 중계 배지
    if (isRelay) {
      card.appendChild(relayBadge(item, speaker));
    } else {
      var questionText = parsed.isMeeting ? parsed.body : item.message;
      card.appendChild(el("div", "card-question", questionText));
    }

    // 답변
    if (item.status === "done" && item.reply) {
      var replyBox = el("div", "card-reply " + speaker.key);
      var replyHead = el("div", "reply-head");
      replyHead.appendChild(el("span", "reply-name", speaker.name));
      replyHead.appendChild(el("span", "reply-time", formatCardTime(item.replied_at)));
      replyBox.appendChild(replyHead);
      replyBox.appendChild(el("div", "reply-text", item.reply));
      card.appendChild(replyBox);
    } else if (item.status === "pending") {
      if (isBridgeItem(item)) {
        card.appendChild(
          el(
            "div",
            "card-waiting " + speaker.key,
            speaker.name + " 차례예요. 아래 프롬프트를 복사해 " + speaker.name + " 앱에 붙여넣어 주세요."
          )
        );
        card.appendChild(buildBridgePanel(item, speaker));
      } else {
        card.appendChild(
          el("div", "card-waiting " + speaker.key, speaker.name + "가 답변을 준비하고 있어요…")
        );
      }
    }
    return card;
  }

  function relayBadge(item, speaker) {
    var row = el("div", "relay-badge-row");
    var done = item.status === "done";
    var text = done
      ? "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + " 답변 완료"
      : "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + "에게 전달 중";
    row.appendChild(el("span", "relay-badge" + (done ? " done" : ""), text));
    return row;
  }

  // ------------------------------------------------------------------
  // 클릭AI · 버드AI · 제미나이 · ChatGPT 수동 브리지 (프롬프트 복사 → 답변 붙여넣기)
  // ------------------------------------------------------------------
  function buildBridgePrompt(item, speaker) {
    var text = String(item.message || "").trim();
    if (!text) return "";
    if ((item.max_turns || 1) >= 2) return text; // 회의 중계문에 이미 차례 안내가 들어 있음
    return text + "\n\n— " + speaker.name + "(" + speaker.role + ")로서 위 요청에 답해 주세요.";
  }

  function legacyCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.left = "-1000px";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  async function copyPrompt(text, speaker, btn) {
    var ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (e) {
      ok = false;
    }
    if (!ok) ok = legacyCopy(text);
    if (!ok) {
      showToast("복사하지 못했어요. 프롬프트를 길게 눌러 직접 복사해 주세요.");
      return;
    }
    btn.textContent = "✅ 복사됨";
    btn.classList.add("copied");
    showToast(speaker.name + " 앱에 붙여넣을 프롬프트를 복사했어요.");
    window.setTimeout(function () {
      if (btn && btn.isConnected) {
        btn.textContent = "📋 프롬프트 복사";
        btn.classList.remove("copied");
      }
    }, 1800);
  }

  function buildBridgePanel(item, speaker) {
    var box = el("div", "bridge-panel " + speaker.key);
    box.appendChild(
      el(
        "p",
        "bridge-note",
        bridgeIntro(speaker) +
          " 아래 프롬프트를 복사해 " +
          speaker.name +
          " 앱(" +
          speaker.role +
          ")에 붙여넣고, 받은 답변을 여기에 붙여넣어 주세요."
      )
    );

    var promptText = buildBridgePrompt(item, speaker);
    box.appendChild(el("pre", "bridge-prompt", promptText));

    var copyBtn = el("button", "bridge-copy-btn", "📋 프롬프트 복사");
    copyBtn.type = "button";
    copyBtn.setAttribute("aria-label", speaker.name + " 프롬프트 복사");
    copyBtn.addEventListener("click", function () {
      copyPrompt(promptText, speaker, copyBtn);
    });
    box.appendChild(copyBtn);

    var ta = el("textarea", "bridge-answer-input");
    ta.rows = 3;
    ta.maxLength = 20000;
    ta.placeholder = speaker.name + " 답변을 여기에 붙여넣어 주세요";
    ta.setAttribute("aria-label", speaker.name + " 답변 붙여넣기");
    ta.value = state.answerDrafts[item.id] || "";
    ta.addEventListener("input", function () {
      state.answerDrafts[item.id] = ta.value;
    });
    box.appendChild(ta);

    var submitBtn = el("button", "bridge-submit-btn", "답변 제출");
    submitBtn.type = "button";
    if (state.busy.reply[item.id]) {
      submitBtn.disabled = true;
      submitBtn.textContent = "제출 중…";
    }
    submitBtn.addEventListener("click", function () {
      submitPastedAnswer(item, speaker, ta, submitBtn);
    });
    box.appendChild(submitBtn);
    return box;
  }

  function applyReplyResult(updated, next) {
    if (updated) {
      for (var i = 0; i < state.items.length; i++) {
        if (state.items[i].id === updated.id) state.items[i] = updated;
      }
    }
    if (next) {
      var exists = state.items.some(function (it) {
        return it.id === next.id;
      });
      if (!exists) state.items.push(next);
    }
    if (state.activeTab === "instruction") renderInstructionList();
  }

  async function submitPastedAnswer(item, speaker, ta, btn) {
    if (state.busy.reply[item.id]) return;
    var text = String(ta.value || "").trim();
    if (!text) {
      showToast("붙여넣을 답변을 먼저 입력해 주세요.");
      ta.focus();
      return;
    }
    if (!state.session) return;
    state.busy.reply[item.id] = true;
    btn.disabled = true;
    btn.textContent = "제출 중…";
    try {
      var data = await apiFetch("/api/muse-chat/reply", {
        method: "POST",
        body: { id: item.id, reply: text }
      });
      delete state.answerDrafts[item.id];
      var updated = data && data.item;
      var next = data && data.next;
      applyReplyResult(updated || null, next || null);
      showToast(
        speaker.name +
          " 답변을 등록했어요." +
          (next ? " 다음 차례: " + speakerNameBySource(next.source) : "")
      );
      refreshReplies();
      refreshFeed();
    } catch (err) {
      if (!(err instanceof AuthExpiredError)) {
        showToast((err && err.message) || "답변을 제출하지 못했어요.");
      }
      if (state.activeTab === "instruction") renderInstructionList();
    } finally {
      state.busy.reply[item.id] = false;
    }
  }

  // ------------------------------------------------------------------
  // 탭 2: 에이전트 채팅방 — 말풍선 렌더링
  // ------------------------------------------------------------------
  function isNearBottom() {
    var doc = document.documentElement;
    return window.innerHeight + window.scrollY >= doc.scrollHeight - 160;
  }

  function scrollFeedToBottom() {
    window.requestAnimationFrame(function () {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
    });
  }

  function renderFeed(opts) {
    opts = opts || {};
    var list = els.feedList;
    if (!list) return;
    list.innerHTML = "";

    var items = state.feedItems.slice().sort(function (a, b) {
      var t = String(a.created_at || "").localeCompare(String(b.created_at || ""));
      if (t !== 0) return t;
      return (a.turn_index || 0) - (b.turn_index || 0);
    });

    if (state.feedClearedBefore) {
      items = items.filter(function (i) {
        return String(i.created_at || "") > state.feedClearedBefore;
      });
    }
    items = items.filter(itemPassesFilter);

    if (!items.length) {
      var emptyText;
      if (state.roleFilter !== "all") {
        emptyText =
          "‘" +
          speakerNameBySource(state.roleFilter) +
          "’의 대화가 아직 없어요.\n위 필터에서 ‘전체’를 누르면 모든 대화를 볼 수 있어요.";
      } else if (state.feedClearedBefore) {
        emptyText = "정리된 화면이에요.\n‘되돌리기’를 누르면 다시 볼 수 있어요.";
      } else {
        emptyText =
          "아직 에이전트 채팅방에 대화가 없어요.\n‘비서실 지시’에서 질문하거나 자동 회의를 시작해 보세요.";
      }
      list.appendChild(emptyState("💬", emptyText));
    } else {
      var frag = document.createDocumentFragment();
      items.forEach(function (item) {
        buildFeedNodes(item).forEach(function (node) {
          frag.appendChild(node);
        });
      });
      list.appendChild(frag);
    }

    updateClearButtons();
    if (opts.scrollToBottom && opts.forceScroll) scrollFeedToBottom();
  }

  function buildAvatar(speaker) {
    return el("div", "avatar " + speaker.key, speaker.avatar);
  }

  function buildBubbleRow(opts) {
    // opts: { speaker, side: 'me' | 'them', text, time, pending }
    var side = opts.side === "me" ? "me" : "them";
    var row = el("div", "msg-row " + side);

    var wrap = el("div", "bubble-wrap");
    var nameLine = el("div", "name-line");
    nameLine.appendChild(el("span", "name", opts.speaker.name));
    if (opts.time) nameLine.appendChild(el("span", "time", opts.time));
    wrap.appendChild(nameLine);

    var bubbleClass = "bubble " + opts.speaker.key + (opts.pending ? " pending" : "");
    wrap.appendChild(el("div", bubbleClass, opts.text));

    if (side === "me") {
      row.appendChild(wrap);
      row.appendChild(buildAvatar(opts.speaker));
    } else {
      row.appendChild(buildAvatar(opts.speaker));
      row.appendChild(wrap);
    }
    return row;
  }

  function buildFeedNodes(item) {
    var nodes = [];
    var parsed = parseMeetingMessage(item.message);
    var isMeetingItem = (item.max_turns || 1) >= 2;
    var isRelay = isMeetingItem && (item.turn_index || 1) >= 2;
    var speaker = replySpeaker(item);

    if (isRelay) {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지
      nodes.push(relayBadge(item, speaker));
    } else {
      // 나의 말풍선 (오른쪽 노랑) — 1턴 머리말은 떼고 주제 원문만
      var myText = parsed.isMeeting ? parsed.body : item.message;
      nodes.push(
        buildBubbleRow({
          speaker: SPEAKERS.me,
          side: "me",
          text: myText,
          time: formatTime(item.created_at)
        })
      );
    }

    if (item.status === "done" && item.reply) {
      nodes.push(
        buildBubbleRow({
          speaker: speaker,
          side: "them",
          text: item.reply,
          time: formatTime(item.replied_at)
        })
      );
    } else if (item.status === "pending" && !isRelay) {
      nodes.push(
        buildBubbleRow({
          speaker: speaker,
          side: "them",
          text: "답변을 준비하고 있어요…",
          pending: true
        })
      );
    }
    return nodes;
  }

  function updateFeedStatus() {
    if (!els.feedStatus) return;
    if (state.feedSyncFailed) {
      els.feedStatus.textContent = "연결이 끊겼어요. 다시 시도할게요…";
      return;
    }
    if (!state.lastFeedSync) {
      els.feedStatus.textContent = "동기화 준비 중…";
      return;
    }
    var synced = state.lastFeedSync.toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
    els.feedStatus.textContent = "28초마다 자동 동기화 · 마지막 " + synced;
  }

  // ‘정리·되돌리기’ — 화면에서만 적용 (sessionStorage 의 기준 시각만 바꾼다)
  function clearFeedScreen() {
    var latest = null;
    for (var i = 0; i < state.feedItems.length; i++) {
      var ts = state.feedItems[i].created_at || "";
      if (!latest || ts > latest) latest = ts;
    }
    var cutoff = latest || new Date().toISOString();
    state.feedClearedBefore = cutoff;
    ssSet(STORAGE.clearedBefore, cutoff);
    renderFeed({});
    showToast("화면에서만 정리했어요. 서버 기록은 그대로예요.");
  }

  function undoClearFeed() {
    state.feedClearedBefore = null;
    ssRemove(STORAGE.clearedBefore);
    renderFeed({ scrollToBottom: true, forceScroll: true });
    showToast("정리하기 전으로 되돌렸어요.");
  }

  function updateClearButtons() {
    if (!els.clearFeedBtn || !els.undoClearBtn) return;
    var hasVisible = state.feedItems.length > 0 && !state.feedClearedBefore;
    els.clearFeedBtn.hidden = !hasVisible;
    els.undoClearBtn.hidden = !state.feedClearedBefore;
  }

  // ‘전체 비우기’ — 서버의 모든 대화·회의 기록을 삭제 (되돌릴 수 없음)
  async function handleClearAll() {
    if (state.busy.clearAll || !state.session) return;
    var ok = window.confirm(
      "비서실의 모든 대화·회의 내용을 삭제할까요? 되돌릴 수 없습니다."
    );
    if (!ok) return;

    state.busy.clearAll = true;
    if (els.clearAllBtn) {
      els.clearAllBtn.disabled = true;
      els.clearAllBtn.textContent = "비우는 중…";
    }
    try {
      var data = await apiFetch("/api/muse-chat/clear", { method: "POST", body: {} });
      var cleared = data && typeof data.cleared_count === "number" ? data.cleared_count : 0;
      state.items = [];
      state.feedItems = [];
      state.answerDrafts = {};
      state.feedClearedBefore = null;
      state.ackedInFlight.clear();
      ssRemove(STORAGE.clearedBefore);
      if (state.activeTab === "instruction") renderInstructionList();
      else renderFeed({});
      updateFeedStatus();
      showToast("비서실의 모든 내용을 비웠어요. (" + cleared + "건 삭제)");
      refreshReplies({ force: true });
      refreshFeed({ force: true });
    } catch (err) {
      if (!(err instanceof AuthExpiredError)) {
        showToast((err && err.message) || "내용을 비우지 못했어요.");
      }
    } finally {
      state.busy.clearAll = false;
      if (els.clearAllBtn) {
        els.clearAllBtn.disabled = false;
        els.clearAllBtn.textContent = "🗑️ 전체 비우기";
      }
    }
  }

  // ------------------------------------------------------------------
  // 지시 보내기
  // ------------------------------------------------------------------
  function autoGrowInput() {
    var ta = els.instructionInput;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  }

  async function handleSend(event) {
    if (event) event.preventDefault();
    if (state.busy.send || !state.session) return;

    var message = els.instructionInput.value.trim();
    if (!message) {
      showToast("내용을 먼저 적어 주세요.");
      els.instructionInput.focus();
      return;
    }

    var isMeeting = state.mode === "meeting";
    var picked = isMeeting ? selectedParticipants() : null;
    if (isMeeting && picked.length < 2) {
      showToast("회의에는 AI를 2명 이상 체크해 주세요.");
      return;
    }

    var payload = {
      message: message,
      meeting_turns: isMeeting ? state.meetingTurns : 1
    };
    if (isMeeting) payload.participants = picked;
    else payload.target = state.target;

    state.busy.send = true;
    els.sendBtn.disabled = true;
    els.sendBtn.textContent = "보내는 중…";
    try {
      var sent = await apiFetch("/api/muse-chat/send", { method: "POST", body: payload });
      els.instructionInput.value = "";
      autoGrowInput();
      var speaker = speakerForTarget(state.target);
      if (isMeeting) {
        showToast(
          "🤝 " +
            state.meetingTurns +
            "턴 자동 회의를 시작했어요. (" +
            picked.map(speakerNameBySource).join(" → ") +
            ")"
        );
      } else if (state.target === "pickle") {
        showToast("피클AI에게 지시를 보냈어요.");
      } else if (BRIDGE_SOURCES[state.target]) {
        showToast(
          speaker.name +
            "에게 지시를 보냈어요. 프롬프트를 복사해 " +
            speaker.name +
            " 앱에 붙여넣어 주세요."
        );
      } else {
        showToast("메타 뮤즈에게 질문을 보냈어요.");
      }
      if (sent && sent.item) {
        applyReplyResult(sent.item, null);
      }
      refreshReplies({ force: true });
      refreshFeed({ force: true });
    } catch (err) {
      if (!(err instanceof AuthExpiredError)) {
        showToast((err && err.message) || "보내지 못했어요.");
      }
    } finally {
      state.busy.send = false;
      els.sendBtn.disabled = false;
      els.sendBtn.textContent = "보내기";
    }
  }

  // ------------------------------------------------------------------
  // 이벤트 연결 · 시작
  // ------------------------------------------------------------------
  function cacheEls() {
    els = {
      loginView: $("loginView"),
      googleButton: $("googleButton"),
      loginError: $("loginError"),
      appView: $("appView"),
      userEmail: $("userEmail"),
      clearAllBtn: $("clearAllBtn"),
      logoutBtn: $("logoutBtn"),
      tabBtnInstruction: $("tabBtnInstruction"),
      tabBtnRoom: $("tabBtnRoom"),
      tabInstruction: $("tabInstruction"),
      tabRoom: $("tabRoom"),
      instructionList: $("instructionList"),
      instructionForm: $("instructionForm"),
      instructionInput: $("instructionInput"),
      sendBtn: $("sendBtn"),
      composerHint: $("composerHint"),
      modeSingle: $("modeSingle"),
      modeMeeting: $("modeMeeting"),
      targetPicker: $("targetPicker"),
      participantsPicker: $("participantsPicker"),
      turnsPicker: $("turnsPicker"),
      filterBar: $("filterBar"),
      instructionCaption: $("instructionCaption"),
      feedStatus: $("feedStatus"),
      refreshFeedBtn: $("refreshFeedBtn"),
      clearFeedBtn: $("clearFeedBtn"),
      undoClearBtn: $("undoClearBtn"),
      feedList: $("feedList"),
      toast: $("toast")
    };
  }

  function bindEvents() {
    els.tabBtnInstruction.addEventListener("click", function () {
      switchTab("instruction");
    });
    els.tabBtnRoom.addEventListener("click", function () {
      switchTab("room");
    });

    els.modeSingle.addEventListener("click", function () {
      state.mode = "single";
      ssSet(STORAGE.mode, state.mode);
      applyModeUI();
    });
    els.modeMeeting.addEventListener("click", function () {
      state.mode = "meeting";
      ssSet(STORAGE.mode, state.mode);
      applyModeUI();
    });

    els.targetPicker.addEventListener("click", function (event) {
      var btn = event.target.closest ? event.target.closest(".target-btn") : null;
      if (!btn) return;
      var target = btn.getAttribute("data-target");
      state.target = TARGET_KEYS.indexOf(target) >= 0 ? target : "agent-room";
      ssSet(STORAGE.target, state.target);
      applyModeUI();
    });

    els.participantsPicker.addEventListener("change", function (event) {
      var input = event.target;
      if (!input || input.getAttribute("data-participant") === null) return;
      var source = input.getAttribute("data-participant");
      var next = state.participants.slice();
      var idx = next.indexOf(source);
      if (input.checked && idx < 0) next.push(source);
      if (!input.checked && idx >= 0) next.splice(idx, 1);
      // 항상 정규 순서(메타 뮤즈 → 피클 → 클릭AI → 버드AI → 제미나이 → ChatGPT)
      state.participants = PARTICIPANT_ORDER.filter(function (p) {
        return next.indexOf(p) >= 0;
      });
      ssSet(STORAGE.participants, JSON.stringify(state.participants));
      applyModeUI();
    });

    // 체크박스에서 Enter 를 눌러도 지시가 전송되지 않게 한다
    els.participantsPicker.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && event.target && event.target.tagName === "INPUT") {
        event.preventDefault();
      }
    });

    els.filterBar.addEventListener("click", function (event) {
      var btn = event.target.closest ? event.target.closest(".filter-chip") : null;
      if (!btn) return;
      var filter = btn.getAttribute("data-filter");
      if (ROLE_FILTERS.indexOf(filter) < 0) return;
      state.roleFilter = filter;
      ssSet(STORAGE.roleFilter, state.roleFilter);
      applyFilterUI();
      if (state.activeTab === "instruction") renderInstructionList();
      else renderFeed({});
    });

    els.turnsPicker.addEventListener("click", function (event) {
      var btn = event.target.closest ? event.target.closest(".turn-btn") : null;
      if (!btn) return;
      var turns = parseInt(btn.getAttribute("data-turns"), 10);
      if (TURN_OPTIONS.indexOf(turns) < 0) return;
      state.meetingTurns = turns;
      ssSet(STORAGE.turns, state.meetingTurns);
      applyModeUI();
    });

    els.instructionForm.addEventListener("submit", handleSend);
    els.instructionInput.addEventListener("input", autoGrowInput);
    els.instructionInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (typeof els.instructionForm.requestSubmit === "function") {
          els.instructionForm.requestSubmit();
        } else {
          handleSend(event);
        }
      }
    });

    els.logoutBtn.addEventListener("click", handleLogout);
    if (els.clearAllBtn) els.clearAllBtn.addEventListener("click", handleClearAll);

    els.refreshFeedBtn.addEventListener("click", function () {
      refreshFeed({ force: true });
    });
    els.clearFeedBtn.addEventListener("click", clearFeedScreen);
    els.undoClearBtn.addEventListener("click", undoClearFeed);

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible" || !state.session) return;
      if (state.activeTab === "instruction") {
        refreshReplies({ force: true });
      } else {
        refreshFeed({ force: true });
      }
    });
  }

  // Google Identity Services 스크립트가 준비되면 로그인 버튼을 그린다
  window.onGoogleLibraryLoad = function () {
    if (els.loginView && !els.loginView.hidden) renderGoogleButton();
    else if (!state.session) renderGoogleButton();
  };

  function boot() {
    cacheEls();
    bindEvents();
    loadPrefs();
    state.session = loadSession();
    if (state.session) {
      enterApp();
    } else {
      showLogin("", "error");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
