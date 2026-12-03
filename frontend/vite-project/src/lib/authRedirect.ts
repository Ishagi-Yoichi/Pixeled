const internalOrigin = "https://pixeled.local";
const allowed = new Set(["/editor", "/editor/episodes", "/editor/image", "/editor/video", "/pricing"]);

export function afterAuthentication(search: string) {
  const requested = new URLSearchParams(search).get("next");
  if (!requested?.startsWith("/")) return "/editor";
  try {
    const parsed = new URL(requested, internalOrigin);
    if (parsed.origin === internalOrigin && allowed.has(parsed.pathname)) {
      return parsed.pathname + parsed.search;
    }
  } catch {
    return "/editor";
  }
  return "/editor";
}
