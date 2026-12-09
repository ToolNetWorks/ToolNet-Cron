import { APP_VERSION } from "../config";
import { validateCsrf } from "../auth/csrf";
import { hasValidSession } from "../auth/session";
import { assets } from "../ui/assets";
import type { Env } from "../types";
import {
  loginHandler,
  logoutHandler,
  sessionHandler,
  telegramTestHandler,
} from "./auth";
import { ApiError, errorResponse, jsonResponse, methodNotAllowed } from "./errors";
import { healthHandler } from "./health";
import { heartbeatHandler } from "./heartbeat";
import { historyHandler } from "./history";
import { metricsIngestHandler } from "./metrics";
import { resourcesHandler } from "./resources";
import { schedulePreviewHandler } from "./schedule";
import { statisticsHandler } from "./statistics";
import {
  backupExportHandler,
  backupRestoreHandler,
  exportJobsHandler,
  importJobsHandler,
  importPreviewHandler,
} from "./transfer";
import {
  createJobHandler,
  deleteJobHandler,
  getJobHandler,
  listJobsHandler,
  listRunsHandler,
  runJobHandler,
  testJobHandler,
  updateJobHandler,
} from "./jobs";
import { buildOverview } from "./overview";
import { ValidationError } from "../http/validation";
import { HeaderValidationError } from "../http/headers";

const PUBLIC_API = new Set([
  "/api/login",
  "/api/logout",
  "/api/session",
  "/api/health",
  "/api/heartbeat",
  "/api/metrics/ingest",
]);

function staticResponse(
  body: string,
  contentType: string,
  cacheControl: string,
): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": cacheControl,
    },
  });
}

function notFoundHtml(): Response {
  return new Response(
    `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>404 — ToolNet Cron</title><style>body{font-family:system-ui;background:#070b14;color:#e8eefc;display:grid;place-items:center;height:100vh;margin:0}main{text-align:center}h1{font-size:64px;margin:0;color:#3ddc97}a{color:#38bdf8}</style><main><h1>404</h1><p>Trang không tồn tại.</p><a href="/">Về dashboard</a></main></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function routeStatic(pathname: string): Response | null {
  if (pathname === "/" || pathname === "/index.html") {
    return staticResponse(assets.indexHtml, "text/html; charset=utf-8", "no-store");
  }
  if (pathname === "/assets/app.css") {
    return staticResponse(assets.appCss, "text/css; charset=utf-8", "public, max-age=300");
  }
  if (pathname === "/assets/app.js") {
    return staticResponse(assets.appJs, "text/javascript; charset=utf-8", "public, max-age=300");
  }
  if (pathname === "/favicon.svg") {
    return staticResponse(assets.faviconSvg, "image/svg+xml", "public, max-age=86400");
  }
  if (pathname === "/robots.txt") {
    return staticResponse("User-agent: *\nDisallow: /\n", "text/plain; charset=utf-8", "public, max-age=86400");
  }
  return null;
}

async function routeApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  pathname: string,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { allow: "GET, POST, PATCH, DELETE" } });
  }

  const csrfError = validateCsrf(request);
  if (csrfError) {
    throw new ApiError(403, csrfError, "csrf_rejected");
  }

  if (!PUBLIC_API.has(pathname)) {
    const authenticated = await hasValidSession(request, env.ADMIN_TOKEN);
    if (!authenticated) {
      throw new ApiError(401, "Chưa đăng nhập.", "unauthorized");
    }
  }

  if (pathname === "/api/login") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return loginHandler(request, env);
  }
  if (pathname === "/api/logout") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return logoutHandler(request);
  }
  if (pathname === "/api/session") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return sessionHandler(request, env);
  }
  if (pathname === "/api/health") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return healthHandler(env);
  }
  if (pathname === "/api/heartbeat") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return heartbeatHandler(env);
  }
  if (pathname === "/api/metrics/ingest") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return metricsIngestHandler(env, request);
  }
  if (pathname === "/api/stats") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return statisticsHandler(env, request);
  }
  if (pathname === "/api/resources") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return resourcesHandler(env, request);
  }
  if (pathname === "/api/history") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return historyHandler(env, request);
  }
  if (pathname === "/api/schedule/preview") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return schedulePreviewHandler(env, request);
  }
  if (pathname === "/api/jobs/export") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return exportJobsHandler({ env }, request);
  }
  if (pathname === "/api/jobs/import/preview") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return importPreviewHandler({ env }, request);
  }
  if (pathname === "/api/jobs/import") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return importJobsHandler({ env }, request);
  }
  if (pathname === "/api/backup/export") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return backupExportHandler({ env });
  }
  if (pathname === "/api/backup/restore/preview") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return importPreviewHandler({ env }, request);
  }
  if (pathname === "/api/backup/restore") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return backupRestoreHandler({ env }, request);
  }
  if (pathname === "/api/overview") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return jsonResponse(await buildOverview(env, Date.now()));
  }
  if (pathname === "/api/telegram/test") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return telegramTestHandler(env);
  }
  if (pathname === "/api/jobs") {
    if (request.method === "GET") return listJobsHandler({ env, ctx });
    if (request.method === "POST") return createJobHandler({ env, ctx }, request);
    return methodNotAllowed("GET, POST");
  }
  if (pathname === "/api/jobs/test") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return testJobHandler({ env, ctx }, request);
  }

  const match = pathname.match(/^\/api\/jobs\/(\d+)(\/runs|\/run)?$/);
  if (match) {
    const id = Number(match[1]);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ApiError(400, "ID job không hợp lệ.");
    }
    const suffix = match[2];
    if (suffix === "/runs") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return listRunsHandler({ env, ctx }, request, id);
    }
    if (suffix === "/run") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      return runJobHandler({ env, ctx }, id);
    }
    if (request.method === "GET") return getJobHandler({ env, ctx }, id);
    if (request.method === "PATCH") return updateJobHandler({ env, ctx }, request, id);
    if (request.method === "DELETE") return deleteJobHandler({ env, ctx }, id);
    return methodNotAllowed("GET, PATCH, DELETE");
  }

  throw new ApiError(404, "API endpoint không tồn tại.", "not_found");
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  let response: Response;
  try {
    if (url.pathname.startsWith("/api/")) {
      response = await routeApi(request, env, ctx, url.pathname);
    } else {
      response = routeStatic(url.pathname) ?? notFoundHtml();
    }
  } catch (error) {
    if (error instanceof ApiError) {
      response = errorResponse(error);
    } else if (error instanceof ValidationError) {
      response = jsonResponse(
        { ok: false, error: error.message, code: "validation_error" },
        400,
      );
    } else if (error instanceof HeaderValidationError) {
      response = jsonResponse(
        { ok: false, error: error.message, code: "validation_error" },
        400,
      );
    } else {
      console.error(JSON.stringify({
        event: "request_error",
        path: url.pathname,
        name: error instanceof Error ? error.name : "unknown",
        message: error instanceof Error ? error.message.slice(0, 300) : "unknown",
      }));
      response = jsonResponse(
        { ok: false, error: "Đã xảy ra lỗi máy chủ.", code: "internal_error" },
        500,
      );
    }
  }
  return withSecurityHeaders(response, request);
}

function withSecurityHeaders(response: Response, request: Request): Response {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set(
    "content-security-policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  if (new URL(request.url).protocol === "https:") {
    headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  }
  if (new URL(request.url).pathname.startsWith("/assets/")) {
    headers.set("cache-control", "public, max-age=300");
  }
  if (!headers.has("x-app-version")) {
    headers.set("x-app-version", APP_VERSION);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
