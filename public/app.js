(function () {
  "use strict";

  var state = {
    session: false,
    jobs: [],
    summary: {},
    scheduler: { active: false, last_tick: null },
    telegramConfigured: false,
    filter: "all",
    query: "",
    pollTimer: null,
    loading: false,
    lastLoadedAt: 0,
    modal: null,
  };

  var $ = function (selector, root) {
    return (root || document).querySelector(selector);
  };

  var $$ = function (selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  };

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function ApiFailure(message, status, code) {
    this.name = "ApiFailure";
    this.message = message;
    this.status = status;
    this.code = code;
  }
  ApiFailure.prototype = Object.create(Error.prototype);
  ApiFailure.prototype.constructor = ApiFailure;

  async function api(path, options) {
    options = options || {};
    var method = (options.method || "GET").toUpperCase();
    var headers = { accept: "application/json" };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (method !== "GET" && method !== "HEAD") {
      headers["x-requested-with"] = "toolnet-cron";
    }
    var response;
    try {
      response = await fetch("/api" + path, {
        method: method,
        credentials: "same-origin",
        headers: headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        cache: "no-store",
      });
    } catch (error) {
      throw new ApiFailure("Không kết nối được máy chủ. Vui lòng thử lại.", 0, "network_error");
    }
    var payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }
    if (!response.ok) {
      throw new ApiFailure(
        (payload && payload.error) || "Yêu cầu thất bại (" + response.status + ").",
        response.status,
        payload && payload.code
      );
    }
    return payload || {};
  }

  function formatDateTime(epochMs) {
    if (!epochMs) return "—";
    try {
      return new Intl.DateTimeFormat("vi-VN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date(epochMs));
    } catch (error) {
      return new Date(epochMs).toISOString();
    }
  }

  function formatTime(epochMs) {
    if (!epochMs) return "—";
    try {
      return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(new Date(epochMs));
    } catch (error) {
      return new Date(epochMs).toISOString();
    }
  }

  function formatDurationShort(ms) {
    var seconds = Math.max(0, Math.round(Math.abs(ms) / 1000));
    if (seconds < 60) return seconds + " giây";
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + " phút";
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + " giờ " + (minutes % 60) + " phút";
    var days = Math.floor(hours / 24);
    return days + " ngày " + (hours % 24) + " giờ";
  }

  function relativeTime(epochMs) {
    if (!epochMs) return "—";
    var diff = epochMs - Date.now();
    var abs = Math.abs(diff);
    if (abs < 15000) return diff > 0 ? "ngay bây giờ" : "vừa xong";
    if (diff > 0) return "sau " + formatDurationShort(diff);
    return formatDurationShort(diff) + " trước";
  }

  function formatResponse(ms) {
    if (ms === null || ms === undefined) return "—";
    return ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : ms + "ms";
  }

  function percent(value) {
    if (value === null || value === undefined) return "—";
    return Number(value).toFixed(1) + "%";
  }

  function jobState(job) {
    if (!job.enabled) return "paused";
    if (job.status === "down") return "down";
    if (!job.total_runs) return "pending";
    return "up";
  }

  function statusLabel(key) {
    return {
      up: "Hoạt động",
      down: "Sự cố",
      paused: "Tạm dừng",
      pending: "Chờ chạy",
    }[key] || key;
  }

  function toast(message, type, timeout) {
    var root = $("#toast-root");
    if (!root) return;
    var node = document.createElement("div");
    node.className = "toast " + (type || "info");
    node.setAttribute("role", "status");
    node.textContent = message;
    root.appendChild(node);
    while (root.children.length > 4) {
      root.removeChild(root.firstElementChild);
    }
    window.setTimeout(function () {
      node.style.opacity = "0";
      node.style.transform = "translateY(6px)";
      window.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 180);
    }, timeout || 4200);
  }

  function showLogin(message) {
    state.session = false;
    stopPolling();
    closeModal();
    $("#app").classList.add("is-hidden");
    $("#login-view").classList.remove("is-hidden");
    var error = $("#login-error");
    if (message) {
      error.textContent = message;
      error.classList.remove("is-hidden");
    } else {
      error.textContent = "";
      error.classList.add("is-hidden");
    }
    window.setTimeout(function () {
      var input = $("#login-token");
      if (input) input.focus();
    }, 50);
  }

  function showApp() {
    $("#login-view").classList.add("is-hidden");
    $("#app").classList.remove("is-hidden");
    state.session = true;
    startPolling();
  }

  async function boot() {
    renderLoading();
    try {
      await api("/session");
      showApp();
      await loadOverview(false);
    } catch (error) {
      if (error.status === 401) {
        showLogin();
      } else {
        showLogin(error.message || "Không thể kiểm tra phiên đăng nhập.");
      }
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = window.setInterval(function () {
      if (!document.hidden && state.session) {
        loadOverview(true);
      }
    }, 30000);
  }

  function stopPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderLoading() {
    var grid = $("#jobs-grid");
    if (grid) {
      grid.innerHTML = '<div class="loading-row"><span class="spinner" aria-hidden="true"></span> Đang tải dữ liệu…</div>';
    }
  }

  async function loadOverview(silent) {
    if (state.loading && silent) return;
    state.loading = true;
    var refresh = $("#refresh-btn");
    if (refresh) refresh.classList.add("is-spinning");
    try {
      var data = await api("/overview");
      state.jobs = data.jobs || [];
      state.summary = data.summary || {};
      state.scheduler = data.scheduler || { active: false, last_tick: null };
      state.telegramConfigured = Boolean(data.telegram_configured);
      state.lastLoadedAt = Date.now();
      renderStats();
      renderScheduler();
      renderJobs();
      var sync = $("#last-sync");
      if (sync) sync.textContent = "Đồng bộ " + formatTime(state.lastLoadedAt);
      var telegramBtn = $("#telegram-test-btn");
      if (telegramBtn) {
        telegramBtn.disabled = !state.telegramConfigured;
        telegramBtn.title = state.telegramConfigured
          ? "Gửi tin nhắn Telegram thử"
          : "Telegram chưa được cấu hình";
      }
    } catch (error) {
      if (error.status === 401) {
        showLogin("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
        return;
      }
      if (!silent || state.jobs.length === 0) {
        renderLoadError(error.message || "Không tải được dữ liệu.");
      }
      if (silent) {
        toast(error.message || "Không thể cập nhật dữ liệu.", "error");
      }
    } finally {
      state.loading = false;
      if (refresh) refresh.classList.remove("is-spinning");
    }
  }

  function renderLoadError(message) {
    var grid = $("#jobs-grid");
    if (!grid) return;
    grid.innerHTML =
      '<div class="empty-state">' +
      '<div class="empty-icon">' + iconAlert() + "</div>" +
      "<h3>Không tải được dữ liệu</h3>" +
      "<p>" + esc(message) + "</p>" +
      '<button class="btn btn-ghost btn-sm" data-action="reload" type="button">Thử lại</button>' +
      "</div>";
  }

  function renderStats() {
    var grid = $("#stats-grid");
    if (!grid) return;
    var s = state.summary;
    var uptime = s.uptime_pct === null || s.uptime_pct === undefined ? "—" : Number(s.uptime_pct).toFixed(1) + "%";
    var avg = s.avg_response_ms === null || s.avg_response_ms === undefined ? "—" : formatResponse(s.avg_response_ms);
    var down = s.down || 0;

    grid.innerHTML =
      '<article class="stat-card">' +
        '<div class="stat-top"><span class="stat-label">Tổng job</span><span class="stat-icon">' + iconLayers() + "</span></div>" +
        '<div class="stat-value">' + esc(s.total || 0) + "</div>" +
        '<div class="stat-foot"><strong class="neutral">' + esc(s.enabled || 0) + "</strong> đang bật · " + esc(s.paused || 0) + " tạm dừng</div>" +
      "</article>" +
      '<article class="stat-card accent-cyan">' +
        '<div class="stat-top"><span class="stat-label">Đang giám sát</span><span class="stat-icon">' + iconPulse() + "</span></div>" +
        '<div class="stat-value">' + esc(s.enabled || 0) + "</div>" +
        '<div class="stat-foot">Phản hồi TB <strong class="neutral">' + esc(avg) + "</strong></div>" +
      "</article>" +
      '<article class="stat-card accent-red">' +
        '<div class="stat-top"><span class="stat-label">Sự cố</span><span class="stat-icon">' + iconAlert() + "</span></div>" +
        '<div class="stat-value">' + esc(down) + "</div>" +
        '<div class="stat-foot">' + (down > 0 ? '<strong class="bad">Cần kiểm tra ngay</strong>' : '<strong class="neutral">Không có sự cố</strong>') + "</div>" +
      "</article>" +
      '<article class="stat-card accent-amber">' +
        '<div class="stat-top"><span class="stat-label">Uptime tổng</span><span class="stat-icon">' + iconShield() + "</span></div>" +
        '<div class="stat-value">' + esc(uptime) + "</div>" +
        '<div class="stat-foot">' + esc(s.total_runs || 0) + " lần chạy · " + esc(s.success_runs || 0) + " thành công</div>" +
      "</article>";
  }

  function renderScheduler() {
    var pill = $("#scheduler-pill");
    var text = $("#scheduler-text");
    var telegramPill = $("#telegram-pill");
    var telegramText = $("#telegram-text");
    if (!pill || !text) return;

    pill.className = "status-pill";
    if (state.scheduler.active) {
      pill.classList.add("good");
      text.textContent = "Scheduler · " + relativeTime(state.scheduler.last_tick);
    } else if (state.scheduler.last_tick) {
      pill.classList.add("bad");
      text.textContent = "Scheduler trễ · " + relativeTime(state.scheduler.last_tick);
    } else {
      text.textContent = "Chờ tín hiệu scheduler";
    }

    if (telegramPill && telegramText) {
      telegramPill.className = "status-pill " + (state.telegramConfigured ? "good" : "muted");
      telegramText.textContent = state.telegramConfigured ? "Telegram sẵn sàng" : "Telegram chưa cấu hình";
    }
  }

  function renderJobs() {
    var grid = $("#jobs-grid");
    if (!grid) return;
    var counts = { all: state.jobs.length, active: 0, down: 0, paused: 0 };
    var jobs = state.jobs.filter(function (job) {
      var st = jobState(job);
      if (st === "paused") counts.paused += 1;
      if (job.enabled) counts.active += 1;
      if (job.enabled && st === "down") counts.down += 1;
      if (state.filter === "active" && !job.enabled) return false;
      if (state.filter === "down" && !(job.enabled && st === "down")) return false;
      if (state.filter === "paused" && job.enabled) return false;
      if (state.query) {
        var haystack = (job.name + " " + job.url).toLowerCase();
        if (haystack.indexOf(state.query.toLowerCase()) === -1) return false;
      }
      return true;
    });

    var countBadge = $("#job-count");
    if (countBadge) countBadge.textContent = String(state.jobs.length);
    var caption = $("#jobs-caption");
    if (caption) {
      caption.textContent = state.jobs.length
        ? counts.active + " đang bật · " + counts.down + " sự cố · " + counts.paused + " tạm dừng"
        : "Chưa có job nào. Tạo job đầu tiên để bắt đầu giám sát.";
    }

    if (jobs.length === 0) {
      if (state.jobs.length === 0) {
        grid.innerHTML =
          '<div class="empty-state">' +
          '<div class="empty-icon">' + iconPulse() + "</div>" +
          "<h3>Chưa có job giám sát</h3>" +
          "<p>Thêm một URL công khai để ToolNet Cron ping theo chu kỳ và gửi cảnh báo Telegram khi có sự cố.</p>" +
          '<button class="btn btn-primary btn-sm" data-action="new" type="button">Tạo job đầu tiên</button>' +
          "</div>";
      } else {
        grid.innerHTML =
          '<div class="empty-state">' +
          '<div class="empty-icon">' + iconSearch() + "</div>" +
          "<h3>Không tìm thấy job phù hợp</h3>" +
          "<p>Thử đổi bộ lọc hoặc từ khóa tìm kiếm.</p>" +
          "</div>";
      }
      return;
    }

    grid.innerHTML = jobs.map(renderJobCard).join("");
  }

  function renderJobCard(job) {
    var st = jobState(job);
    var statusCode = job.last_http_status === null || job.last_http_status === undefined ? "—" : String(job.last_http_status);
    var uptime = percent(job.uptime_pct);
    var lastRun = job.last_run_at ? relativeTime(job.last_run_at) : "Chưa chạy";
    var nextRun = !job.enabled
      ? "Đang tạm dừng"
      : job.next_run_at <= Date.now()
        ? "đang chờ chạy"
        : relativeTime(job.next_run_at);
    var toggleIcon = job.enabled ? iconPause() : iconPlay();
    var toggleLabel = job.enabled ? "Tắt" : "Bật";
    var retryBadge = job.retry_count > 0 ? '<span class="badge retry">Retry ' + esc(job.retry_count) + "</span>" : "";
    var errorLine = job.enabled && st === "down" && job.last_error
      ? '<div class="job-error" title="' + esc(job.last_error) + '">' + esc(job.last_error) + "</div>"
      : "";

    return (
      '<article class="job-card" data-state="' + st + '" data-id="' + esc(job.id) + '">' +
        '<div class="job-main">' +
          '<div class="job-top">' +
            '<div class="job-title-row"><h3 title="' + esc(job.name) + '">' + esc(job.name) + "</h3></div>" +
            '<span class="status-badge ' + st + '">' + statusLabel(st) + "</span>" +
          "</div>" +
          '<div class="job-url" title="' + esc(job.url) + '">' + iconLink() + "<span class=\"job-url-text\">" + esc(job.url) + "</span></div>" +
          '<div class="job-badges">' +
            '<span class="badge method">' + esc(job.method) + "</span>" +
            '<span class="badge">' + iconClock() + " mỗi " + esc(job.interval_minutes) + " phút</span>" +
            '<span class="badge">Timeout ' + esc(job.timeout_ms) + "ms</span>" +
            retryBadge +
          "</div>" +
          '<div class="job-metrics">' +
            '<div class="metric"><div class="metric-label">HTTP</div><div class="metric-value mono ' + (job.last_http_status && job.last_http_status >= 400 ? "bad" : job.last_http_status ? "good" : "muted") + '">' + esc(statusCode) + "</div></div>" +
            '<div class="metric"><div class="metric-label">Phản hồi</div><div class="metric-value mono">' + formatResponse(job.response_ms) + "</div></div>" +
            '<div class="metric"><div class="metric-label">Uptime</div><div class="metric-value ' + (job.uptime_pct !== null && job.uptime_pct < 95 ? "bad" : job.uptime_pct !== null ? "good" : "muted") + '">' + esc(uptime) + "</div></div>" +
            '<div class="metric"><div class="metric-label">Lần chạy cuối</div><div class="metric-value" title="' + esc(formatDateTime(job.last_run_at)) + '">' + esc(lastRun) + "</div></div>" +
            '<div class="metric"><div class="metric-label">Tổng lần chạy</div><div class="metric-value mono">' + esc(job.total_runs || 0) + "</div></div>" +
          "</div>" +
          errorLine +
        "</div>" +
        '<div class="job-side">' +
          '<div class="job-actions">' +
            '<button class="action-btn run" data-action="run" type="button" title="Chạy ngay" aria-label="Chạy ngay">' + iconPlay() + "<span>Chạy</span></button>" +
            '<button class="action-btn" data-action="edit" type="button" title="Sửa job" aria-label="Sửa job">' + iconEdit() + "<span>Sửa</span></button>" +
            '<button class="action-btn" data-action="toggle" type="button" title="' + toggleLabel + ' job" aria-label="' + toggleLabel + ' job">' + toggleIcon + "<span>" + toggleLabel + "</span></button>" +
            '<button class="action-btn" data-action="detail" type="button" title="Lịch sử chạy" aria-label="Lịch sử chạy">' + iconHistory() + "<span>Lịch sử</span></button>" +
            '<button class="action-btn danger" data-action="delete" type="button" title="Xóa job" aria-label="Xóa job">' + iconTrash() + "<span>Xóa</span></button>" +
          "</div>" +
          '<div class="next-run">Lần tới · <strong>' + esc(nextRun) + "</strong></div>" +
        "</div>" +
      "</article>"
    );
  }

  async function handleRun(id, button) {
    if (!button) return;
    var original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>Đang chạy</span>';
    try {
      var result = await api("/jobs/" + id + "/run", { method: "POST" });
      var run = result.run || {};
      if (run.success) {
        toast("Ping thành công · HTTP " + (run.http_status || "—") + " · " + formatResponse(run.response_ms), "success");
      } else {
        toast("Ping thất bại · " + (run.error || "Không có phản hồi"), "error", 6000);
      }
      await loadOverview(true);
    } catch (error) {
      toast(error.message || "Không chạy được job.", "error");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
    }
  }

  async function handleToggle(id) {
    var job = state.jobs.find(function (item) { return item.id === id; });
    if (!job) return;
    try {
      await api("/jobs/" + id, { method: "PATCH", body: { enabled: !job.enabled } });
      toast(job.enabled ? "Đã tắt job." : "Đã bật job.", "success");
      await loadOverview(true);
    } catch (error) {
      toast(error.message || "Không đổi được trạng thái job.", "error");
    }
  }

  async function handleDelete(id) {
    var job = state.jobs.find(function (item) { return item.id === id; });
    if (!job) return;
    var confirmed = await askConfirm({
      title: "Xóa job?",
      message: "Job <strong>" + esc(job.name) + "</strong> và toàn bộ lịch sử chạy sẽ bị xóa. Hành động này không thể hoàn tác.",
      confirmLabel: "Xóa job",
    });
    if (!confirmed) return;
    try {
      await api("/jobs/" + id, { method: "DELETE" });
      toast("Đã xóa job và lịch sử.", "success");
      await loadOverview(true);
    } catch (error) {
      toast(error.message || "Không xóa được job.", "error");
    }
  }

  async function handleEdit(id) {
    try {
      var data = await api("/jobs/" + id);
      openEditor(data.job);
    } catch (error) {
      toast(error.message || "Không tải được job.", "error");
    }
  }

  function isSensitiveName(name) {
    return /(^|[-_])(authorization|proxy-authorization|cookie|token|secret|password|credential|api[-_]?key|access[-_]?key|private[-_]?key|admin[-_]?token)([-_]|$)/i.test(String(name || "").trim());
  }

  function findHeaderName(headers, wanted) {
    var lower = wanted.toLowerCase();
    return Object.keys(headers || {}).find(function (name) {
      return name.toLowerCase() === lower;
    }) || "";
  }

  function headerRowMarkup(name, value, masked) {
    var sensitive = isSensitiveName(name);
    return (
      '<div class="header-row" data-header-row>' +
        '<input class="input header-name" maxlength="120" placeholder="X-Admin-Token" value="' + esc(name || "") + '" spellcheck="false">' +
        '<input class="input header-value" type="' + (sensitive ? "password" : "text") + '" maxlength="1024" placeholder="' + (masked ? "•••••• (đã lưu)" : "Giá trị") + '" value="' + esc(masked ? "" : value || "") + '" data-masked="' + (masked ? "1" : "0") + '" spellcheck="false" autocomplete="off">' +
        '<button class="header-remove" type="button" data-remove-header title="Xóa header" aria-label="Xóa header">×</button>' +
      "</div>"
    );
  }

  function shellTokens(input) {
    var tokens = [];
    var current = "";
    var quote = null;
    var escaped = false;
    var started = false;
    for (var i = 0; i < input.length; i += 1) {
      var ch = input.charAt(i);
      if (escaped) {
        current += ch;
        escaped = false;
        started = true;
      } else if (ch === "\\" && quote !== "'") {
        escaped = true;
        started = true;
      } else if (quote) {
        if (ch === quote) quote = null;
        else current += ch;
        started = true;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        started = true;
      } else if (/\s/.test(ch)) {
        if (started) {
          tokens.push(current);
          current = "";
          started = false;
        }
      } else {
        current += ch;
        started = true;
      }
    }
    if (started) tokens.push(current);
    return tokens;
  }

  function parseCurlCommand(text) {
    var tokens = shellTokens(String(text || "").replace(/\\\r?\n/g, " "));
    if (tokens.length === 0 || tokens[0].toLowerCase() !== "curl") {
      throw new Error("Chuỗi cURL phải bắt đầu bằng curl.");
    }
    var result = { url: "", method: "", headers: [], body: null, basicAuth: null, bodyFormat: null };
    var dataParts = [];
    for (var i = 1; i < tokens.length; i += 1) {
      var token = tokens[i];
      if (token === "-X" || token === "--request") {
        result.method = (tokens[++i] || "").toUpperCase();
      } else if (token === "-H" || token === "--header") {
        var header = tokens[++i] || "";
        var colon = header.indexOf(":");
        if (colon > 0) {
          result.headers.push([header.slice(0, colon).trim(), header.slice(colon + 1).trim()]);
        }
      } else if (token === "-d" || token === "--data" || token === "--data-raw" || token === "--data-binary" || token === "--data-urlencode") {
        dataParts.push(tokens[++i] || "");
      } else if (token === "--json") {
        dataParts.push(tokens[++i] || "");
        result.bodyFormat = "json";
      } else if (token === "-u" || token === "--user") {
        var credentials = tokens[++i] || "";
        var split = credentials.indexOf(":");
        result.basicAuth = split === -1
          ? { username: credentials, password: "" }
          : { username: credentials.slice(0, split), password: credentials.slice(split + 1) };
      } else if (token === "--url") {
        result.url = tokens[++i] || "";
      } else if (token === "-b" || token === "--cookie") {
        result.headers.push(["Cookie", tokens[++i] || ""]);
      } else if (token === "-A" || token === "--user-agent") {
        result.headers.push(["User-Agent", tokens[++i] || ""]);
      } else if (token === "-e" || token === "--referer") {
        result.headers.push(["Referer", tokens[++i] || ""]);
      } else if (token === "-L" || token === "--location" || token === "-k" || token === "--insecure" || token === "-s" || token === "--silent" || token === "-S" || token === "--show-error" || token === "-i" || token === "--include" || token === "--compressed") {
        // Flags intentionally ignored: redirects are never followed automatically.
      } else if (token === "--connect-timeout" || token === "--max-time" || token === "-m") {
        i += 1;
      } else if (token.charAt(0) !== "-" && !result.url) {
        result.url = token;
      }
    }
    if (dataParts.length > 0) {
      result.body = dataParts.join("&");
      if (!result.method) result.method = "POST";
      if (result.bodyFormat !== "json" && /^\s*[\{\[]/.test(result.body)) result.bodyFormat = "json";
    }
    if (!result.url) {
      throw new Error("Không tìm thấy URL trong chuỗi cURL.");
    }
    return result;
  }

  function openEditor(job) {
    var editing = Boolean(job);
    var method = job ? job.method : "GET";
    var interval = job ? job.interval_minutes : 5;
    var timeout = job ? job.timeout_ms : 10000;
    var retry = job ? job.retry_count : 0;
    var enabled = job ? job.enabled : true;
    var headers = job && job.headers ? job.headers : {};
    var bodySaved = job ? Boolean(job.body_saved) : false;
    var basic = job && job.basic_auth ? job.basic_auth : null;
    var bodyFormat = job ? job.body_format : "raw";
    var timezone = job ? job.timezone : "Asia/Ho_Chi_Minh";
    var notifications = job ? job.notifications_enabled : true;
    var successOnRedirect = job ? job.success_on_redirect : true;
    var retryUnsafe = job ? job.retry_unsafe_methods : false;
    var authHeader = findHeaderName(headers, "Authorization");
    var authMode = basic ? "basic" : "none";
    if (!basic && authHeader) {
      authMode = /^Bearer\s/i.test(headers[authHeader] || "") ? "bearer" : "authorization";
    } else if (!basic && findHeaderName(headers, "X-Admin-Token")) {
      authMode = "admin";
    } else if (!basic && findHeaderName(headers, "X-API-Key")) {
      authMode = "apikey";
    }

    var headerRows = Object.keys(headers).map(function (name) {
      return headerRowMarkup(name, headers[name], headers[name] === null);
    }).join("");

    var methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
    var zones = ["Asia/Ho_Chi_Minh", "UTC", "Asia/Tokyo", "Asia/Singapore", "Asia/Bangkok", "Europe/London", "America/New_York"];
    if (zones.indexOf(timezone) === -1) zones.push(timezone);

    var modal = openModal(
      '<div class="modal-head">' +
        "<div><h2>" + (editing ? "Sửa job" : "Tạo job mới") + "</h2><p>" + (editing ? "Cập nhật cấu hình request và lịch chạy." : "Cấu hình request, xác thực và lịch chạy.") + "</p></div>" +
        '<button class="modal-close" type="button" data-close aria-label="Đóng">×</button>' +
      "</div>" +
      '<form id="job-form">' +
        '<div class="editor-tabs" role="tablist" aria-label="Cấu hình job">' +
          '<button class="editor-tab is-active" type="button" role="tab" data-editor-tab="general" aria-selected="true">General</button>' +
          '<button class="editor-tab" type="button" role="tab" data-editor-tab="notifications" aria-selected="false">Notifications</button>' +
          '<button class="editor-tab" type="button" role="tab" data-editor-tab="advanced" aria-selected="false">Advanced</button>' +
        "</div>" +
        '<div class="modal-body">' +
          '<div class="editor-panel" data-editor-panel="general">' +
            '<div class="form-grid">' +
              '<label class="field span-2"><span class="field-label">Tên job</span><input class="input" id="job-name" maxlength="80" placeholder="Ví dụ: Scheduler Tick API" value="' + esc(job ? job.name : "") + '" required></label>' +
              '<label class="field span-2"><span class="field-label">URL công khai</span><input class="input" id="job-url" type="url" maxlength="2048" placeholder="https://api.example.com/scheduler/tick" value="' + esc(job ? job.url : "") + '" required><span class="field-hint">Chỉ http/https. Chặn localhost, IP nội bộ và cổng dịch vụ nguy hiểm (SSRF).</span></label>' +
              '<label class="field"><span class="field-label">Phương thức</span><select class="select" id="job-method">' +
                methods.map(function (value) {
                  return '<option value="' + value + '"' + (method === value ? " selected" : "") + ">" + value + "</option>";
                }).join("") +
              "</select></label>" +
              '<label class="field"><span class="field-label">Chu kỳ (phút)</span><input class="input" id="job-interval" type="number" min="1" max="1440" step="1" value="' + esc(interval) + '" required></label>' +
              '<div class="chips span-2">' +
                [1, 5, 10, 15, 30, 60, 360, 1440].map(function (value) {
                  return '<button class="chip" type="button" data-interval="' + value + '">' + (value < 60 ? value + " phút" : value === 60 ? "1 giờ" : value === 360 ? "6 giờ" : value === 1440 ? "24 giờ" : value + " phút") + "</button>";
                }).join("") +
              "</div>" +
              '<label class="field"><span class="field-label">Timezone</span><select class="select" id="job-timezone">' +
                zones.map(function (zone) {
                  return '<option value="' + esc(zone) + '"' + (timezone === zone ? " selected" : "") + ">" + esc(zone) + "</option>";
                }).join("") +
              "</select><span class=\"field-hint\">Mặc định Asia/Ho_Chi_Minh.</span></label>" +
              '<div class="switch-row"><div class="switch-copy"><strong>Bật job ngay</strong><span>Đưa job vào lịch ping tự động.</span></div><label class="switch"><input type="checkbox" id="job-enabled"' + (enabled ? " checked" : "") + '><span class="switch-track"></span></label></div>' +
            "</div>" +
          "</div>" +
          '<div class="editor-panel is-hidden" data-editor-panel="notifications">' +
            '<div class="switch-row"><div class="switch-copy"><strong>Gửi cảnh báo Telegram</strong><span>Offline, phục hồi và bỏ lỡ lịch cho job này.</span></div><label class="switch"><input type="checkbox" id="job-notifications"' + (notifications ? " checked" : "") + '><span class="switch-track"></span></label></div>' +
            '<div class="advanced-note">Tắt thông báo chỉ ảnh hưởng job này. Telegram Secrets và các job khác không thay đổi.</div>' +
          "</div>" +
          '<div class="editor-panel is-hidden" data-editor-panel="advanced">' +
            '<div class="form-grid">' +
              '<label class="field"><span class="field-label">Timeout (ms)</span><input class="input" id="job-timeout" type="number" min="1000" max="15000" step="500" value="' + esc(timeout) + '" required><span class="field-hint">Tối đa 15 giây mỗi lần thử.</span></label>' +
              '<label class="field"><span class="field-label">Retry khi lỗi</span><select class="select" id="job-retry">' +
                [0, 1, 2].map(function (value) {
                  return '<option value="' + value + '"' + (retry === value ? " selected" : "") + ">" + value + " lần</option>";
                }).join("") +
              "</select></label>" +
              '<div class="span-2 option-list">' +
                '<label class="check-row"><input type="checkbox" id="job-success-redirect"' + (successOnRedirect ? " checked" : "") + '><span><strong>HTTP 3xx là thành công</strong><small>Không tự động follow redirect. Request dừng ở response 3xx.</small></span></label>' +
                '<label class="check-row"><input type="checkbox" id="job-retry-unsafe"' + (retryUnsafe ? " checked" : "") + '><span><strong>Cho phép retry request thay đổi dữ liệu</strong><small>Mặc định chỉ GET/HEAD được retry. POST/PUT/PATCH/DELETE không retry nếu chưa bật.</small></span></label>' +
              "</div>" +
              '<div class="form-section span-2">' +
                '<div class="section-label">' + iconSettings() + " Authentication</div>" +
                '<label class="field"><span class="field-label">Kiểu xác thực</span><select class="select" id="job-auth-mode">' +
                  '<option value="none"' + (authMode === "none" ? " selected" : "") + ">Không dùng</option>" +
                  '<option value="basic"' + (authMode === "basic" ? " selected" : "") + ">HTTP Basic Auth</option>" +
                  '<option value="bearer"' + (authMode === "bearer" ? " selected" : "") + ">Bearer Token (Authorization)</option>" +
                  '<option value="authorization"' + (authMode === "authorization" ? " selected" : "") + ">Authorization tùy chỉnh</option>" +
                  '<option value="admin"' + (authMode === "admin" ? " selected" : "") + ">X-Admin-Token</option>" +
                  '<option value="apikey"' + (authMode === "apikey" ? " selected" : "") + ">X-API-Key</option>" +
                  '<option value="content-type"' + (authMode === "content-type" ? " selected" : "") + ">Content-Type</option>" +
                "</select><span class=\"field-hint\">Token, mật khẩu và API key được mã hóa trong D1 và không hiển thị lại.</span></label>" +
                '<div class="auth-box' + (authMode === "basic" ? "" : " is-hidden") + '" id="job-basic-box">' +
                  '<label class="field"><span class="field-label">Basic username</span><input class="input" id="job-basic-user" maxlength="256" autocomplete="off" value="' + esc(basic ? basic.username : "") + '"></label>' +
                  '<label class="field"><span class="field-label">Basic password</span><input class="input" id="job-basic-pass" type="password" maxlength="1024" autocomplete="new-password" placeholder="' + (basic && basic.password === null ? "•••••• (đã lưu)" : "") + '"></label>' +
                "</div>" +
              "</div>" +
              '<div class="form-section span-2">' +
                '<div class="section-label">' + iconSettings() + " Custom headers</div>" +
                '<div class="header-editor" id="job-headers">' + headerRows + "</div>" +
                '<button class="btn btn-ghost btn-sm header-add" type="button" id="job-add-header">+ Thêm header</button>' +
                '<span class="field-hint">Tối đa 20 header. Hỗ trợ Authorization, X-Admin-Token, X-API-Key, Content-Type… Không cho phép Host, Content-Length, Connection.</span>' +
              "</div>" +
              '<div class="form-section span-2" id="job-body-field">' +
                '<div class="section-label">' + iconSettings() + " Request body</div>" +
                '<div class="body-toolbar">' +
                  '<label class="field"><span class="field-label">Định dạng</span><select class="select" id="job-body-format">' +
                    '<option value="raw"' + (bodyFormat === "raw" ? " selected" : "") + ">Raw Text</option>" +
                    '<option value="json"' + (bodyFormat === "json" ? " selected" : "") + ">JSON</option>" +
                  "</select></label>" +
                  (bodySaved ? '<label class="check-row compact"><input type="checkbox" id="job-body-clear"><span>Xóa body đã lưu</span></label>' : "") +
                "</div>" +
                '<textarea class="textarea" id="job-body" spellcheck="false" placeholder="' + (bodySaved ? "Body đã lưu được mã hóa. Để trống để giữ nguyên." : '{"key":"value"}') + '">' + esc(job && job.body ? job.body : "") + "</textarea>" +
                '<span class="field-hint">Chỉ gửi với POST, PUT, PATCH, DELETE, OPTIONS. JSON được kiểm tra hợp lệ và tự thêm Content-Type nếu chưa có.</span>' +
              "</div>" +
              '<div class="form-section span-2">' +
                '<div class="section-label">' + iconSettings() + " Import from cURL</div>" +
                '<textarea class="textarea curl-input" id="job-curl" spellcheck="false" placeholder="curl -X POST https://api.example.com/scheduler/tick \\\n  -H &quot;X-Admin-Token: ...&quot; \\\n  -H &quot;Content-Type: application/json&quot; \\\n  -d &#39;{&quot;task&quot;:&quot;tick&quot;}&#39;"></textarea>' +
                '<button class="btn btn-ghost btn-sm" type="button" id="job-curl-import">Import cURL</button>' +
              "</div>" +
              '<div class="form-section span-2">' +
                '<div class="section-label">' + iconPlay() + " Test Run</div>" +
                '<div class="test-bar"><button class="btn btn-ghost" type="button" id="job-test">Test Run</button><span class="field-hint">Gửi request thật với cấu hình hiện tại, không lưu job và không ghi lịch sử.</span></div>' +
                '<div class="test-result is-hidden" id="job-test-result" role="status"></div>' +
              "</div>" +
            "</div>" +
          "</div>" +
          '<p class="form-error is-hidden" id="job-form-error" role="alert"></p>' +
        "</div>" +
        '<div class="modal-foot">' +
          '<button class="btn btn-ghost" type="button" data-close>Hủy</button>' +
          '<button class="btn btn-primary" id="job-save" type="submit">' + (editing ? "Lưu thay đổi" : "Tạo job") + "</button>" +
        "</div>" +
      "</form>",
      { className: "wide" }
    );

    var form = $("#job-form", modal);
    var methodSelect = $("#job-method", modal);
    var bodyField = $("#job-body-field", modal);
    var errorBox = $("#job-form-error", modal);
    var saveButton = $("#job-save", modal);
    var authModeSelect = $("#job-auth-mode", modal);
    var basicBox = $("#job-basic-box", modal);
    var headersBox = $("#job-headers", modal);
    var testResult = $("#job-test-result", modal);

    function syncBodyVisibility() {
      var sendsBody = methodSelect.value !== "GET" && methodSelect.value !== "HEAD";
      bodyField.classList.toggle("is-hidden", !sendsBody);
    }

    function syncAuthVisibility() {
      basicBox.classList.toggle("is-hidden", authModeSelect.value !== "basic");
    }

    function addHeaderRow(name, value, masked, focus) {
      headersBox.insertAdjacentHTML("beforeend", headerRowMarkup(name || "", value || "", Boolean(masked)));
      if (focus) {
        var rows = $$("[data-header-row]", headersBox);
        var row = rows[rows.length - 1];
        if (row) $(".header-name", row).focus();
      }
    }

    function removeHeaderByName(name) {
      var lower = name.toLowerCase();
      $$("[data-header-row]", headersBox).forEach(function (row) {
        if ($(".header-name", row).value.trim().toLowerCase() === lower) row.remove();
      });
    }

    function ensureHeader(name, value, focus) {
      var lower = name.toLowerCase();
      var found = null;
      $$("[data-header-row]", headersBox).forEach(function (row) {
        if ($(".header-name", row).value.trim().toLowerCase() === lower) found = row;
      });
      if (!found) {
        addHeaderRow(name, value, false, focus);
        return;
      }
      var valueInput = $(".header-value", found);
      if (value && !valueInput.value) valueInput.value = value;
      if (focus) valueInput.focus();
    }

    function collectHeaders() {
      var result = {};
      $$("[data-header-row]", headersBox).forEach(function (row) {
        var name = $(".header-name", row).value.trim();
        if (!name) return;
        var input = $(".header-value", row);
        var value = input.value;
        if (input.getAttribute("data-masked") === "1" && value === "") value = null;
        result[name] = value;
      });
      if (authModeSelect.value === "bearer") {
        var bearerName = findHeaderName(result, "Authorization");
        if (bearerName && result[bearerName] && !/^Bearer\s/i.test(result[bearerName])) {
          result[bearerName] = "Bearer " + result[bearerName];
        }
      }
      return result;
    }

    function collectPayload(forTest) {
      var headers = collectHeaders();
      var bodyValue = $("#job-body", modal).value;
      var sendsBody = methodSelect.value !== "GET" && methodSelect.value !== "HEAD";
      var payload = {
        name: $("#job-name", modal).value.trim(),
        url: $("#job-url", modal).value.trim(),
        method: methodSelect.value,
        interval_minutes: Number($("#job-interval", modal).value),
        timeout_ms: Number($("#job-timeout", modal).value),
        retry_count: Number($("#job-retry", modal).value),
        headers: headers,
        body_format: $("#job-body-format", modal).value,
        timezone: $("#job-timezone", modal).value,
        success_on_redirect: $("#job-success-redirect", modal).checked,
        retry_unsafe_methods: $("#job-retry-unsafe", modal).checked,
        notifications_enabled: $("#job-notifications", modal).checked,
        enabled: $("#job-enabled", modal).checked,
        basic_auth: null,
      };

      if (authModeSelect.value === "basic") {
        var password = $("#job-basic-pass", modal).value;
        payload.basic_auth = {
          username: $("#job-basic-user", modal).value,
          password: password === "" && basic && basic.password === null ? null : password,
        };
      }

      if (sendsBody) {
        var clearBox = $("#job-body-clear", modal);
        if (clearBox && clearBox.checked) {
          payload.body = "";
        } else if (!(bodySaved && bodyValue === "")) {
          payload.body = bodyValue;
        }
      } else {
        payload.body = null;
      }

      if (payload.body_format === "json" && payload.body) {
        try {
          JSON.parse(payload.body);
        } catch (error) {
          throw new Error("Request body không phải JSON hợp lệ.");
        }
      }
      if (forTest && editing) payload.id = job.id;
      return payload;
    }

    function renderTestResult(test) {
      var success = Boolean(test && test.success);
      testResult.className = "test-result " + (success ? "success" : "failure");
      testResult.innerHTML =
        '<div class="test-head">' + (success ? "✓ Test thành công" : "✕ Test thất bại") + "</div>" +
        '<div class="test-metrics">' +
          '<div><span>HTTP Status</span><strong class="mono">' + esc(test && test.http_status !== null && test.http_status !== undefined ? test.http_status : "—") + "</strong></div>" +
          '<div><span>Response Time</span><strong class="mono">' + esc(formatResponse(test && test.response_ms)) + "</strong></div>" +
          '<div><span>Số lần thử</span><strong class="mono">' + esc(test && test.attempts || 0) + "</strong></div>" +
        "</div>" +
        (test && test.error ? '<div class="test-error">' + esc(test.error) + "</div>" : "");
      testResult.classList.remove("is-hidden");
    }

    $$("[data-editor-tab]", modal).forEach(function (tab) {
      tab.addEventListener("click", function () {
        var name = tab.getAttribute("data-editor-tab");
        $$("[data-editor-tab]", modal).forEach(function (item) {
          var active = item === tab;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-selected", active ? "true" : "false");
        });
        $$("[data-editor-panel]", modal).forEach(function (panel) {
          panel.classList.toggle("is-hidden", panel.getAttribute("data-editor-panel") !== name);
        });
      });
    });

    methodSelect.addEventListener("change", syncBodyVisibility);
    syncBodyVisibility();

    authModeSelect.addEventListener("change", function () {
      syncAuthVisibility();
      var mode = authModeSelect.value;
      if (mode === "basic") {
        removeHeaderByName("Authorization");
        removeHeaderByName("X-Admin-Token");
        removeHeaderByName("X-API-Key");
      } else if (mode === "bearer") {
        ensureHeader("Authorization", "", true);
      } else if (mode === "authorization") {
        ensureHeader("Authorization", "", true);
      } else if (mode === "admin") {
        ensureHeader("X-Admin-Token", "", true);
      } else if (mode === "apikey") {
        ensureHeader("X-API-Key", "", true);
      } else if (mode === "content-type") {
        ensureHeader("Content-Type", "application/json", true);
      }
    });
    syncAuthVisibility();

    $("#job-add-header", modal).addEventListener("click", function () {
      addHeaderRow("", "", false, true);
    });

    headersBox.addEventListener("click", function (event) {
      var remove = event.target.closest("[data-remove-header]");
      if (remove) {
        var row = remove.closest("[data-header-row]");
        if (row) row.remove();
      }
    });

    headersBox.addEventListener("input", function (event) {
      if (event.target.classList.contains("header-name")) {
        var row = event.target.closest("[data-header-row]");
        var valueInput = row ? $(".header-value", row) : null;
        if (valueInput) {
          var sensitive = isSensitiveName(event.target.value);
          valueInput.type = sensitive ? "password" : "text";
          if (!sensitive) valueInput.setAttribute("data-masked", "0");
        }
      }
    });

    $$(".chip[data-interval]", modal).forEach(function (chip) {
      chip.addEventListener("click", function () {
        var input = $("#job-interval", modal);
        input.value = chip.getAttribute("data-interval");
        input.focus();
      });
    });

    $("#job-curl-import", modal).addEventListener("click", function () {
      errorBox.classList.add("is-hidden");
      try {
        var parsed = parseCurlCommand($("#job-curl", modal).value);
        $("#job-url", modal).value = parsed.url;
        if (parsed.method) methodSelect.value = parsed.method;
        headersBox.innerHTML = parsed.headers.map(function (pair) {
          return headerRowMarkup(pair[0], pair[1], false);
        }).join("");
        if (parsed.basicAuth) {
          authModeSelect.value = "basic";
          $("#job-basic-user", modal).value = parsed.basicAuth.username;
          $("#job-basic-pass", modal).value = parsed.basicAuth.password;
        }
        if (parsed.body !== null) {
          $("#job-body", modal).value = parsed.body;
          $("#job-body-format", modal).value = parsed.bodyFormat || "raw";
        }
        syncBodyVisibility();
        syncAuthVisibility();
        toast("Đã import cấu hình từ cURL.", "success");
      } catch (error) {
        showFormError(errorBox, error.message || "Không đọc được chuỗi cURL.");
      }
    });

    $("#job-test", modal).addEventListener("click", async function () {
      var button = $("#job-test", modal);
      errorBox.classList.add("is-hidden");
      testResult.classList.add("is-hidden");
      button.disabled = true;
      var original = button.textContent;
      button.textContent = "Đang test…";
      try {
        var result = await api("/jobs/test", { method: "POST", body: collectPayload(true) });
        renderTestResult(result.test || {});
      } catch (error) {
        showFormError(errorBox, error.message || "Test Run thất bại.");
      } finally {
        button.disabled = false;
        button.textContent = original;
      }
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      errorBox.classList.add("is-hidden");
      var payload;
      try {
        payload = collectPayload(false);
      } catch (error) {
        showFormError(errorBox, error.message || "Cấu hình không hợp lệ.");
        return;
      }

      saveButton.disabled = true;
      var original = saveButton.textContent;
      saveButton.textContent = "Đang lưu…";
      try {
        if (editing) {
          await api("/jobs/" + job.id, { method: "PATCH", body: payload });
          toast("Đã cập nhật job.", "success");
        } else {
          await api("/jobs", { method: "POST", body: payload });
          toast("Đã tạo job giám sát.", "success");
        }
        closeModal();
        await loadOverview(true);
      } catch (error) {
        showFormError(errorBox, error.message || "Không lưu được job.");
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = original;
      }
    });
  }

  function showFormError(box, message) {
    box.textContent = message;
    box.classList.remove("is-hidden");
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  async function openDetail(id) {
    try {
      var results = await Promise.all([
        api("/jobs/" + id),
        api("/jobs/" + id + "/runs?limit=30"),
      ]);
      renderDetail(results[0].job, results[1].runs || []);
    } catch (error) {
      toast(error.message || "Không tải được lịch sử job.", "error");
    }
  }

  function renderDetail(job, runs) {
    var st = jobState(job);
    var modal = openModal(
      '<div class="modal-head">' +
        '<div><h2>' + esc(job.name) + '</h2><p>Cập nhật ' + esc(relativeTime(job.updated_at)) + " · Lần chạy cuối " + esc(relativeTime(job.last_run_at)) + "</p></div>" +
        '<button class="modal-close" type="button" data-close aria-label="Đóng">×</button>' +
      "</div>" +
      '<div class="modal-body">' +
        '<div class="detail-url">' + iconLink() + "<span>" + esc(job.method) + " " + esc(job.url) + "</span></div>" +
        '<div class="detail-grid">' +
          '<div class="detail-stat"><span>Trạng thái</span><strong class="' + (st === "up" ? "text-good" : st === "down" ? "text-bad" : "") + '">' + statusLabel(st) + "</strong></div>" +
          '<div class="detail-stat"><span>HTTP</span><strong>' + esc(job.last_http_status === null ? "—" : job.last_http_status) + "</strong></div>" +
          '<div class="detail-stat"><span>Phản hồi</span><strong>' + formatResponse(job.response_ms) + "</strong></div>" +
          '<div class="detail-stat"><span>Uptime</span><strong>' + percent(job.uptime_pct) + "</strong></div>" +
        "</div>" +
        '<div class="job-badges" style="margin:0 0 18px">' +
          '<span class="badge method">' + esc(job.method) + "</span>" +
          '<span class="badge">Mỗi ' + esc(job.interval_minutes) + " phút</span>" +
          '<span class="badge">Timeout ' + esc(job.timeout_ms) + "ms</span>" +
          '<span class="badge">Retry ' + esc(job.retry_count) + "</span>" +
          '<span class="badge">' + esc(job.total_runs || 0) + " lần chạy</span>" +
        "</div>" +
        '<div class="runs-head"><h3>Lịch sử thực thi</h3><span class="field-hint">30 lần gần nhất · tự xóa sau 7 ngày</span></div>' +
        '<div id="runs-container">' + renderRunsTable(runs) + "</div>" +
      "</div>" +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-close>Đóng</button>' +
        '<button class="btn btn-ghost" type="button" data-detail-action="edit" data-id="' + esc(job.id) + '">' + iconEdit() + " Sửa</button>" +
        '<button class="btn btn-primary" type="button" data-detail-action="run" data-id="' + esc(job.id) + '">' + iconPlay() + " Chạy ngay</button>" +
      "</div>",
      { className: "wide" }
    );

    $$("[data-detail-action]", modal).forEach(function (button) {
      button.addEventListener("click", async function () {
        var action = button.getAttribute("data-detail-action");
        var id = Number(button.getAttribute("data-id"));
        if (action === "edit") {
          await handleEdit(id);
          return;
        }
        if (action === "run") {
          button.disabled = true;
          var original = button.innerHTML;
          button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Đang chạy…';
          try {
            var result = await api("/jobs/" + id + "/run", { method: "POST" });
            var run = result.run || {};
            toast(run.success
              ? "Ping thành công · HTTP " + (run.http_status || "—") + " · " + formatResponse(run.response_ms)
              : "Ping thất bại · " + (run.error || "Không có phản hồi"),
              run.success ? "success" : "error",
              6000);
            await loadOverview(true);
            closeModal();
            await openDetail(id);
          } catch (error) {
            toast(error.message || "Không chạy được job.", "error");
            button.disabled = false;
            button.innerHTML = original;
          }
        }
      });
    });
  }

  function renderRunsTable(runs) {
    if (!runs || runs.length === 0) {
      return '<div class="loading-row" style="padding:24px">Chưa có lần chạy nào.</div>';
    }
    var rows = runs.map(function (run) {
      return (
        "<tr>" +
          '<td class="mono" title="' + esc(formatDateTime(run.started_at)) + '">' + esc(formatDateTime(run.started_at)) + "</td>" +
          '<td><span class="run-result ' + (run.success ? "success" : "failure") + '">' + (run.success ? "● Thành công" : "● Thất bại") + "</span></td>" +
          '<td class="mono">' + esc(run.http_status === null ? "—" : run.http_status) + "</td>" +
          '<td class="mono">' + esc(formatResponse(run.response_ms)) + "</td>" +
          '<td class="mono">' + esc(run.attempts || 1) + "</td>" +
          "<td>" + (run.trigger === "manual" ? "Thủ công" : "Hẹn giờ") + "</td>" +
          '<td class="run-error" title="' + esc(run.error || "") + '">' + esc(run.error || "—") + "</td>" +
        "</tr>"
      );
    }).join("");
    return (
      '<div class="runs-wrap"><table class="runs-table"><thead><tr>' +
        "<th>Thời gian</th><th>Kết quả</th><th>HTTP</th><th>Phản hồi</th><th>Thử</th><th>Nguồn</th><th>Lỗi</th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>"
    );
  }

  function askConfirm(options) {
    return new Promise(function (resolve) {
      var confirmed = false;
      openModal(
        '<div class="modal-head">' +
          "<div><h2>" + esc(options.title) + "</h2><p>Xác nhận thao tác</p></div>" +
          '<button class="modal-close" type="button" data-close aria-label="Đóng">×</button>' +
        "</div>" +
        '<div class="modal-body"><p class="confirm-copy">' + options.message + "</p></div>" +
        '<div class="modal-foot"><button class="btn btn-ghost" type="button" data-close>Hủy</button><button class="btn btn-danger" type="button" id="confirm-accept">' + esc(options.confirmLabel || "Xác nhận") + "</button></div>",
        {
          className: "small",
          onClose: function () {
            resolve(confirmed);
          },
        }
      );
      var accept = $("#confirm-accept");
      if (accept) {
        accept.addEventListener("click", function () {
          confirmed = true;
          closeModal();
        });
      }
    });
  }

  function openModal(content, options) {
    options = options || {};
    closeModal();
    var root = $("#modal-root");
    if (!root) return null;
    root.innerHTML = '<div class="modal-backdrop"><div class="modal ' + (options.className || "") + '" role="dialog" aria-modal="true">' + content + "</div></div>";
    var backdrop = root.firstElementChild;
    var previousFocus = document.activeElement;
    state.modal = {
      element: backdrop,
      onClose: options.onClose || null,
      previousFocus: previousFocus,
    };
    backdrop.addEventListener("click", function (event) {
      if (event.target === backdrop) {
        closeModal();
        return;
      }
      if (event.target.closest("[data-close]")) {
        closeModal();
      }
    });
    document.body.style.overflow = "hidden";
    window.requestAnimationFrame(function () {
      var focusable = findFocusable(backdrop);
      if (focusable) focusable.focus();
    });
    return backdrop.querySelector(".modal");
  }

  function findFocusable(root) {
    return root.querySelector("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])");
  }

  function closeModal() {
    if (!state.modal) return;
    var modal = state.modal;
    state.modal = null;
    if (modal.element && modal.element.parentNode) {
      modal.element.parentNode.removeChild(modal.element);
    }
    document.body.style.overflow = "";
    if (modal.previousFocus && document.contains(modal.previousFocus)) {
      try { modal.previousFocus.focus(); } catch (error) { /* ignore */ }
    }
    if (modal.onClose) modal.onClose();
  }

  function trapFocus(event) {
    if (!state.modal) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== "Tab") return;
    var nodes = $$("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])", state.modal.element);
    if (nodes.length === 0) return;
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function handleTelegramTest() {
    var button = $("#telegram-test-btn");
    if (!button) return;
    button.disabled = true;
    var original = button.innerHTML;
    button.innerHTML = '<span class="spinner" aria-hidden="true"></span> Đang gửi';
    try {
      await api("/telegram/test", { method: "POST" });
      toast("Đã gửi tin nhắn thử Telegram.", "success");
    } catch (error) {
      toast(error.message || "Không gửi được Telegram.", "error", 6000);
    } finally {
      button.disabled = !state.telegramConfigured;
      button.innerHTML = original;
    }
  }

  function bindEvents() {
    $("#login-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      var errorBox = $("#login-error");
      var button = $("#login-submit");
      var token = $("#login-token").value.trim();
      errorBox.classList.add("is-hidden");
      if (!token) {
        errorBox.textContent = "Vui lòng nhập ADMIN_TOKEN.";
        errorBox.classList.remove("is-hidden");
        return;
      }
      button.dataset.loading = "true";
      button.disabled = true;
      try {
        await api("/login", { method: "POST", body: { token: token } });
        $("#login-token").value = "";
        showApp();
        await loadOverview(false);
        toast("Đăng nhập thành công.", "success");
      } catch (error) {
        errorBox.textContent = error.message || "Đăng nhập thất bại.";
        errorBox.classList.remove("is-hidden");
      } finally {
        button.dataset.loading = "false";
        button.disabled = false;
      }
    });

    $("#logout-btn").addEventListener("click", async function () {
      try {
        await api("/logout", { method: "POST" });
      } catch (error) {
        // Local state is cleared even if the network call fails.
      }
      state.jobs = [];
      showLogin();
      toast("Đã đăng xuất.", "info");
    });

    $("#new-job-btn").addEventListener("click", function () {
      openEditor(null);
    });

    $("#refresh-btn").addEventListener("click", function () {
      loadOverview(true);
    });

    $("#telegram-test-btn").addEventListener("click", handleTelegramTest);

    $$(".tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        state.filter = tab.getAttribute("data-filter") || "all";
        $$(".tab").forEach(function (item) {
          item.classList.toggle("is-active", item === tab);
          item.setAttribute("aria-selected", item === tab ? "true" : "false");
        });
        renderJobs();
      });
    });

    $("#search-input").addEventListener("input", function (event) {
      state.query = event.target.value.trim();
      renderJobs();
    });

    $("#jobs-grid").addEventListener("click", function (event) {
      var button = event.target.closest("[data-action]");
      if (!button) return;
      var action = button.getAttribute("data-action");
      if (action === "reload") {
        loadOverview(false);
        return;
      }
      if (action === "new") {
        openEditor(null);
        return;
      }
      var card = button.closest("[data-id]");
      if (!card) return;
      var id = Number(card.getAttribute("data-id"));
      if (!Number.isSafeInteger(id)) return;
      if (action === "run") handleRun(id, button);
      if (action === "toggle") handleToggle(id);
      if (action === "delete") handleDelete(id);
      if (action === "edit") handleEdit(id);
      if (action === "detail") openDetail(id);
    });

    document.addEventListener("keydown", trapFocus);

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.session && Date.now() - state.lastLoadedAt > 30000) {
        loadOverview(true);
      }
    });
  }

  /* ---------- Icons ---------- */
  function iconLayers() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m10 3 7 3.7-7 3.6L3 6.7 10 3Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m3 10 7 3.7 7-3.7M3 13.3l7 3.7 7-3.7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function iconPulse() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M2.5 10h3l1.7-4.5 3.6 9 1.7-4.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function iconAlert() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.5 17 16H3l7-12.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M10 8v3.3M10 13.6v.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  }
  function iconShield() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 2.8 16 5v4.4c0 3.7-2.5 6.4-6 7.8-3.5-1.4-6-4.1-6-7.8V5l6-2.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m7.4 9.7 1.7 1.7 3.5-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function iconLink() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8.2 11.8 11.8 8.2M7.1 13l-1.3 1.3a2.8 2.8 0 0 1-4-4L4 8.2a2.8 2.8 0 0 1 4 0M12.9 7 14.2 5.7a2.8 2.8 0 0 1 4 4L16 12a2.8 2.8 0 0 1-4 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  }
  function iconClock() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="6.5" stroke="currentColor" stroke-width="1.3"/><path d="M10 6.5v3.8l2.4 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  }
  function iconPlay() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7 4.8 15 10l-8 5.2V4.8Z" fill="currentColor"/></svg>';
  }
  function iconPause() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="5.5" y="4.5" width="3" height="11" rx="1" fill="currentColor"/><rect x="11.5" y="4.5" width="3" height="11" rx="1" fill="currentColor"/></svg>';
  }
  function iconEdit() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m4 14.5-.7 2.2 2.2-.7L15 6.5 13.5 5 4 14.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m12.1 6.4 1.5 1.5" stroke="currentColor" stroke-width="1.4"/></svg>';
  }
  function iconHistory() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.2 7.2A6.5 6.5 0 1 1 3.5 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M4 3.8v3.6h3.6M10 6.6v3.6l2.4 1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function iconTrash() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 6h11M8 3.8h4M6 6l.7 10h6.6L14 6M8.4 9v4.2M11.6 9v4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  }
  function iconSearch() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.6"/><path d="m13.2 13.2 3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  }
  function iconSettings() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="2.5" stroke="currentColor" stroke-width="1.3"/><path d="M10 3.2v1.5M10 15.3v1.5M3.2 10h1.5M15.3 10h1.5M5.2 5.2l1.1 1.1M13.7 13.7l1.1 1.1M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  }

  bindEvents();
  boot();
})();
