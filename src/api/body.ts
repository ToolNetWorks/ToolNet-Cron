import { ApiError } from "./errors";

const MAX_JSON_BYTES = 128 * 1024;

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > MAX_JSON_BYTES) {
    throw new ApiError(413, "Dữ liệu gửi lên quá lớn.", "payload_too_large");
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, "Không đọc được dữ liệu gửi lên.");
  }
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) {
    throw new ApiError(413, "Dữ liệu gửi lên quá lớn.", "payload_too_large");
  }
  if (text.trim() === "") {
    throw new ApiError(400, "Thiếu dữ liệu JSON.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, "JSON không hợp lệ.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(400, "Dữ liệu phải là một object JSON.");
  }
  return parsed as Record<string, unknown>;
}
