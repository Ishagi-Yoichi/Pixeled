import { clerkClient } from "@clerk/express";
import prisma from "../../lib/prisma.js";

export async function syncVerifiedProfile(req, res, status, message) {
  const userId = req.clerkUserId;

  try {
    const clerkUser = await clerkClient.users.getUser(userId);
    const email = clerkUser.emailAddresses.find(
      (address) => address.id === clerkUser.primaryEmailAddressId,
    );

    if (!email || email.verification?.status !== "verified") {
      return res.status(403).json({ error: "A verified primary email is required." });
    }

    const user = await prisma.users.upsert({
      where: { clerk_id: userId },
      update: { email: email.emailAddress },
      create: { clerk_id: userId, email: email.emailAddress },
      select: { id: true, clerk_id: true, email: true, createdAt: true },
    });

    return res.status(status).json({ message, user });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({ error: "Unable to link this account. Contact support." });
    }

    console.error("Clerk profile sync failed:", error.code || error.name);
    return res.status(500).json({ error: "Could not sync the user profile." });
  }
}
