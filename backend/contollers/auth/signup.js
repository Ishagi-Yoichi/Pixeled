import { syncVerifiedProfile } from "./profile.js";

export function Signup(req, res) {
  return syncVerifiedProfile(req, res, 201, "User synced with database");
}
