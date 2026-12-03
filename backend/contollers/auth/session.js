import { getAuth } from "@clerk/express";

export function requireUserSession(req, res, next) {
  res.set("Cache-Control", "no-store");
  const { userId } = getAuth(req, { acceptsToken: "session_token" });
  if (!userId) {
    return res.status(401).json({ error: "Authentication required." });
  }

  req.clerkUserId = userId;
  return next();
}
