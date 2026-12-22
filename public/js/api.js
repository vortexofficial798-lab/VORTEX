// Thin client for the VORTEX API. Every call uses the same-origin session cookie.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function api(path, { method = "GET", json, form, signal } = {}) {
  const init = { method, credentials: "same-origin", headers: { Accept: "application/json" }, signal };
  if (json !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json);
  } else if (form) {
    init.body = form;
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch (_err) {
    throw new ApiError("اتصال به سرور برقرار نشد. اینترنت خود را بررسی کنید و دوباره تلاش کنید.", 0);
  }

  const type = res.headers.get("content-type") || "";
  const data = type.includes("application/json") ? await res.json().catch(() => null) : await res.text();

  if (!res.ok) {
    const message = (data && data.error) || "خطای ناشناخته‌ای رخ داد. دوباره تلاش کنید.";
    throw new ApiError(message, res.status);
  }
  return data;
}

export const get = (path, opts) => api(path, { ...opts, method: "GET" });

// For multipart uploads pass { form } and leave json out, so no JSON body is sent.
export const post = (path, json, opts = {}) =>
  api(path, { ...opts, method: "POST", json: opts.form ? undefined : json ?? {} });
