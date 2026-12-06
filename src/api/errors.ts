export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    message: string,
    code: string = "request_error",
    headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function jsonResponse(
  payload: unknown,
  status: number = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

export function errorResponse(error: ApiError): Response {
  return jsonResponse(
    { ok: false, error: error.message, code: error.code },
    error.status,
    error.headers,
  );
}

export function methodNotAllowed(allow: string): Response {
  return jsonResponse(
    { ok: false, error: "Phương thức không được hỗ trợ.", code: "method_not_allowed" },
    405,
    { allow },
  );
}
