const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim();
const defaultBase = import.meta.env.DEV
  ? "http://localhost:3000"
  : "https://pixeled.onrender.com";
const apiBase = (configuredBase || defaultBase).replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest(
  path: `/${string}`,
  getToken: () => Promise<string | null>,
  options: RequestInit = {},
) {
  const token = await getToken();
  if (!token) throw new ApiError("Please sign in to continue.", 401);

  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${apiBase}${path}`, { ...options, headers });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error || body?.message || `Request failed (HTTP ${response.status}).`, response.status);
  }
  return response;
}
