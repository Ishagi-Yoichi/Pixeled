import { syncVerifiedProfile } from "./profile.js";

export function SignIn(req, res) {
  return syncVerifiedProfile(req, res, 200, "Logged in successfully");
}
