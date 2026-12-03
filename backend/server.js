import express from "express";
import multer from "multer";
import "dotenv/config";
import { clerkMiddleware } from "@clerk/express";
import cors from "cors";
import { Signup } from "./contollers/auth/signup.js";
import { SignIn } from "./contollers/auth/signin.js";
import { requireUserSession } from "./contollers/auth/session.js";
import { Upload } from "./contollers/Images/UploadImage.js";
import { ReadImageStatus } from "./contollers/Images/ReadImageStatus.js";
import { IMAGE_UPLOAD_LIMITS } from "./contollers/Images/imageValidation.js";
import { connectRabbitMQ } from "./utils/rabbitmq.js";
import { episodeRouter } from "./contollers/episodes.js";
import { billingRouter, billingWebhook } from "./contollers/billing.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const frontendOrigins = (process.env.FRONTEND_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
if (frontendOrigins.length === 0) {
  frontendOrigins.push(
    "http://localhost:5173",
    "https://pixeled.nikunjkr1752003.workers.dev",
  );
}

const upload = multer({ dest: "uploads/", limits: IMAGE_UPLOAD_LIMITS });
const clerkSession = clerkMiddleware({ authorizedParties: frontendOrigins });
const authenticated = [clerkSession, requireUserSession];

app.use(cors({ origin: frontendOrigins, credentials: true }));

app.get("/", (_req, res) => {
  res.status(200).json({ message: "Hey" });
});

app.post("/signup", authenticated, express.json(), Signup);
app.post("/signin", authenticated, express.json(), SignIn);
app.post("/upload", authenticated, upload.single("image"), Upload);
app.get("/image/status/:id", authenticated, ReadImageStatus);
app.post("/billing/webhook", express.raw({ type: "application/json", limit: "256kb" }), billingWebhook);
app.use("/billing", authenticated, express.json({ limit: "8kb" }), billingRouter);
app.use("/episodes", authenticated, express.json({ limit: "96kb" }), episodeRouter);

app.get("/video", (_req, res) => {
  res.status(200).json({
    message: "Use /editor/video in the frontend to convert videos in-browser.",
  });
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);

  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "The image exceeds 50 MiB." });
    }
    return res.status(400).json({ error: "Invalid image upload fields." });
  }
  if (error.status === 400 || error.status === 413) {
    return res.status(error.status).json({ error: "Invalid request body." });
  }

  console.error("API request failed:", error.code || error.name);
  return res.status(500).json({ error: "The request could not be completed." });
});

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
  void connectRabbitMQ().catch((error) => {
    console.error("Initial RabbitMQ connection failed:", error.code || error.name);
  });
});
