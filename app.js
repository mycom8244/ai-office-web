/* AI 비서실 대시보드 — GitHub Pages 정적 앱
 *
 * - Google Identity Services 로그인 → POST /api/auth/google → 24시간 세션 토큰
 * - 세션 토큰은 sessionStorage 에만 저장, API 가 401 을 주면 로그아웃 화면으로 전환
 * - 탭 1 비서실 지시: 대상 선택(뮤즈/피클) · 1회 질문 / 자동 회의(4·6·8턴) · 25초 폴링 · 화면에 보이면 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초마다 피드 동기화 · 3인 말풍선(나 노랑, 피클 민트, 뮤즈 연보라)
 *   · 2턴 이후 중계문은 가운데 한 줄 배지로 · ‘정리·되돌리기’는 화면에서만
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
    clearedBefore: "ai_office_feed_cleared_before"
  };

  var SPEAKERS = {
    me: { key: "me", name: "나", avatar: "나" },
    muse: { key: "muse", name: "메타 뮤즈", avatar: "뮤" },
    pickle: { key: "pickle", name: "피클AI", avatar: "피" }
  };

  var state = {
    session: null,
    activeTab: "instruction",
    mode: "single", // single | meeting
    target: "muse", // muse | pickle
    meetingTurns: 4,
    items: [], // /api/muse-chat/replies 결과
    feedItems: [], // /api/agent-chat/feed 결과
    feedClearedBefore: null,
    lastFeedSync: null,
    feedSyncFailed: false,
    busy: { replies: false, feed: false, send: false },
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
    return item && item.source === "pickle" ? SPEAKERS.pickle : SPEAKERS.muse;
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
    switchTab(state.activeTab || "instruction");
    startPolling();
  }

  // ------------------------------------------------------------------
  // 환경설정(모드 · 대상 · 턴 수) — sessionStorage 에만 저장
  // ------------------------------------------------------------------
  function loadPrefs() {
    var mode = ssGet(STORAGE.mode, "single");
    state.mode = mode === "meeting" ? "meeting" : "single";

    var target = ssGet(STORAGE.target, "muse");
    state.target = target === "pickle" ? "pickle" : "muse";

    var turns = parseInt(ssGet(STORAGE.turns, "4"), 10);
    state.meetingTurns = TURN_OPTIONS.indexOf(turns) >= 0 ? turns : 4;

    var cleared = ssGet(STORAGE.clearedBefore, "");
    state.feedClearedBefore = cleared || null;
  }

  function applyModeUI() {
    var isMeeting = state.mode === "meeting";

    els.modeSingle.classList.toggle("active", !isMeeting);
    els.modeMeeting.classList.toggle("active", isMeeting);

    els.targetPicker.hidden = isMeeting;
    els.turnsPicker.hidden = !isMeeting;

    Array.prototype.forEach.call(els.targetPicker.querySelectorAll(".target-btn"), function (btn) {
      var active = btn.getAttribute("data-target") === state.target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    Array.prototype.forEach.call(els.turnsPicker.querySelectorAll(".turn-btn"), function (btn) {
      var active = parseInt(btn.getAttribute("data-turns"), 10) === state.meetingTurns;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    updateComposerText();
  }

  function updateComposerText() {
    if (state.mode === "meeting") {
      els.instructionInput.placeholder = "자동 회의 주제를 적어 주세요";
      els.composerHint.textContent =
        "메타 뮤즈와 피클AI가 " +
        state.meetingTurns +
        "턴 동안 번갈아 답해요. (메타 뮤즈 → 피클AI → …)";
    } else if (state.target === "pickle") {
      els.instructionInput.placeholder = "피클AI에게 맡길 일을 적어 주세요";
      els.composerHint.textContent = "보내면 피클AI가 답해요. 답장은 25초마다 자동으로 확인해요.";
    } else {
      els.instructionInput.placeholder = "메타 뮤즈에게 물어볼 내용을 적어 주세요";
      els.composerHint.textContent = "보내면 메타 뮤즈가 답해요. 답장은 25초마다 자동으로 확인해요.";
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

  function renderInstructionList() {
    var list = els.instructionList;
    if (!list) return;
    list.innerHTML = "";

    var items = state.items.slice().sort(function (a, b) {
      var t = String(b.created_at || "").localeCompare(String(a.created_at || ""));
      if (t !== 0) return t;
      return (b.turn_index || 0) - (a.turn_index || 0);
    });

    if (!items.length) {
      list.appendChild(
        emptyState(
          "📋",
          "아직 비서실에 보낸 지시가 없어요.\n아래 입력창에서 1회 질문이나 자동 회의를 시작해 보세요."
        )
      );
      return;
    }

    var frag = document.createDocumentFragment();
    items.forEach(function (item) {
      frag.appendChild(buildInstructionCard(item));
    });
    list.appendChild(frag);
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
      head.appendChild(el("span", "chip meeting", "🤝 자동 회의 " + item.turn_index + "/" + item.max_turns));
    } else if (item.source === "pickle") {
      head.appendChild(el("span", "chip pickle", "💬 피클AI에게"));
    } else {
      head.appendChild(el("span", "chip muse", "💬 메타 뮤즈에게"));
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
      card.appendChild(
        el("div", "card-waiting " + speaker.key, speaker.name + "가 답변을 준비하고 있어요…")
      );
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

    if (!items.length) {
      list.appendChild(
        emptyState(
          "💬",
          state.feedClearedBefore
            ? "정리된 화면이에요.\n‘되돌리기’를 누르면 다시 볼 수 있어요."
            : "아직 에이전트 채팅방에 대화가 없어요.\n‘비서실 지시’에서 질문하거나 자동 회의를 시작해 보세요."
        )
      );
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

    var payload = {
      message: message,
      meeting_turns: state.mode === "meeting" ? state.meetingTurns : 1
    };
    if (state.mode !== "meeting") payload.target = state.target;

    state.busy.send = true;
    els.sendBtn.disabled = true;
    els.sendBtn.textContent = "보내는 중…";
    try {
      await apiFetch("/api/muse-chat/send", { method: "POST", body: payload });
      els.instructionInput.value = "";
      autoGrowInput();
      showToast(
        state.mode === "meeting"
          ? "🤝 " + state.meetingTurns + "턴 자동 회의를 시작했어요."
          : state.mode === "single" && state.target === "pickle"
            ? "피클AI에게 지시를 보냈어요."
            : "메타 뮤즈에게 질문을 보냈어요."
      );
      refreshReplies();
      refreshFeed();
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
      turnsPicker: $("turnsPicker"),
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
      state.target = btn.getAttribute("data-target") === "pickle" ? "pickle" : "muse";
      ssSet(STORAGE.target, state.target);
      applyModeUI();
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
