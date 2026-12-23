
"use strict";

require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: false },
  maxHttpBufferSize: 1e5
});

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_IMAGE_MODEL =
  process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET doit contenir au moins 32 caractères.");
}

app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "5mb" }));
app.use(cookieParser());

app.use(express.static(path.join(__dirname, "public")));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.use("/api", limiter);

/* =====================================
   USERS / SESSIONS
===================================== */

// Démonstration temporaire : les comptes doivent
// être reliés à une vraie base de données.

const users = new Map();
const onlineUsers = new Map();
const communityMessages = [];

function getUserFromRequest(req) {
  try {
    const token = req.cookies.vg_session;
    if (!token) return null;

    return jwt.verify(token, SESSION_SECRET);
  } catch {
    return null;
  }
}

function requireUser(req, res, next) {
  const session = getUserFromRequest(req);

  if (!session) {
    return res.status(401).json({ error: "Connexion requise." });
  }

  req.user = session;
  next();
}

function requireDeveloper(req, res, next) {
  if (!req.user || req.user.role !== "developer") {
    return res.status(403).json({ error: "Accès développeur refusé." });
  }

  next();
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role
  };
}

app.post("/api/dev/login", async (req, res) => {
  if (!DEV_PASSWORD) {
    return res.status(503).json({
      error: "Développeur non configuré."
    });
  }

  const password = String(req.body.password || "");

  const supplied = Buffer.from(password);
  const expected = Buffer.from(DEV_PASSWORD);

  const valid =
    supplied.length === expected.length &&
    crypto.timingSafeEqual(supplied, expected);

  if (!valid) {
    return res.status(401).json({
      error: "Mot de passe incorrect."
    });
  }

  const token = jwt.sign({
    id: "developer",
    username: "Développeur",
    role: "developer"
  }, SESSION_SECRET, { expiresIn: "12h" });

  res.cookie("vg_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 12 * 60 * 60 * 1000
  });

  res.json({ success: true });
});

app.post("/api/logout", (req, res) => {
  res.clearCookie("vg_session");
  res.json({ success: true });
});

app.get("/api/me", (req, res) => {
  const session = getUserFromRequest(req);

  if (!session) {
    return res.status(401).json({ error: "Non connecté." });
  }

  res.json({ user: session });
});

/* =====================================
   GEMINI
===================================== */

async function gemini(contents, options = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY manquante.");
  }

  const model = options.model || GEMINI_MODEL;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents,
        ...(options.systemInstruction
          ? { systemInstruction: {
              parts: [{ text: options.systemInstruction }]
            }}
          : {}),
        ...(options.modalities
          ? { generationConfig: {
              responseModalities: options.modalities
            }}
          : {})
      }),
      signal: AbortSignal.timeout(90000)
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message || "Erreur du service Gemini."
    );
  }

  return data;
}

app.post("/api/chat", async (req, res) => {
  try {
    const history = Array.isArray(req.body.messages)
      ? req.body.messages.slice(-20)
      : [];

    const contents = history
      .filter(message =>
        ["user", "assistant", "model"].includes(message.role) &&
        typeof message.content === "string"
      )
      .map(message => ({
        role: message.role === "user" ? "user" : "model",
        parts: [{ text: message.content.slice(0, 12000) }]
      }));

    if (!contents.length) {
      return res.status(400).json({
        error: "Message manquant."
      });
    }

    const result = await gemini(contents, {
      systemInstruction:
        "Tu es VersoGPT, un assistant utile, naturel et respectueux."
    });

    const reply = result.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("");

    if (!reply) {
      throw new Error("Gemini n'a renvoyé aucun texte.");
    }

    res.json({ reply });
  } catch (error) {
    console.error("Chat Gemini :", error.message);
    res.status(500).json({ error: error.message });
  }
});

/* =====================================
   IMAGE GENERATION
===================================== */

app.post("/api/image", async (req, res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt || prompt.length > 2000) {
      return res.status(400).json({
        error: "Description invalide."
      });
    }

    const result = await gemini(
      [{ role: "user", parts: [{ text: prompt }] }],
      {
        model: GEMINI_IMAGE_MODEL,
        modalities: ["TEXT", "IMAGE"]
      }
    );

    const parts = result.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find(part =>
      part.inlineData?.data || part.inline_data?.data
    );

    if (!imagePart) {
      throw new Error("Aucune image reçue du modèle.");
    }

    const imageData =
      imagePart.inlineData || imagePart.inline_data;

    const mimeType = imageData.mimeType ||
      imageData.mime_type || "image/png";

    res.json({
      image: `data:${mimeType};base64,${imageData.data}`
    });
  } catch (error) {
    console.error("Image Gemini :", error.message);
    res.status(500).json({ error: error.message });
  }
});

/* =====================================
   COMMUNITY
===================================== */

function getCommunityUser(socket) {
  return socket.data.user || null;
}

function broadcastOnline() {
  io.emit("community:online", Array.from(onlineUsers.values()));
}

io.use((socket, next) => {
  try {
    const cookieHeader = socket.handshake.headers.cookie || "";
    const cookie = cookieHeader
      .split(";")
      .map(value => value.trim())
      .find(value => value.startsWith("vg_session="));

    if (!cookie) return next(new Error("Connexion requise."));

    const token = decodeURIComponent(cookie.split("=")[1]);
    socket.data.user = jwt.verify(token, SESSION_SECRET);

    next();
  } catch {
    next(new Error("Session invalide."));
  }
});

io.on("connection", socket => {
  const user = getCommunityUser(socket);

  onlineUsers.set(user.id, publicUser(user));
  broadcastOnline();

  socket.on("community:message", content => {
    if (typeof content !== "string") return;

    const clean = content.trim();

    if (!clean || clean.length > 1000) return;

    const message = {
      id: crypto.randomUUID(),
      username: user.username,
      role: user.role,
      content: clean,
      createdAt: new Date().toISOString()
    };

    communityMessages.push(message);

    if (communityMessages.length > 200) {
      communityMessages.shift();
    }

    io.emit("community:message", message);
  });

  socket.on("disconnect", () => {
    onlineUsers.delete(user.id);
    broadcastOnline();
  });
});

app.get("/api/community", requireUser, (req, res) => {
  res.json({
    messages: communityMessages.slice(-100),
    online: Array.from(onlineUsers.values())
  });
});

/* =====================================
   PREMIUM MANAGEMENT
===================================== */

// Attention : cette Map est temporaire.
// Une base de données est nécessaire pour
// conserver les grades après redémarrage.

app.post(
  "/api/dev/command",
  requireUser,
  requireDeveloper,
  (req, res) => {
    const { command, username } = req.body;

    if (!["addpr", "removepr"].includes(command)) {
      return res.status(400).json({
        error: "Commande inconnue."
      });
    }

    const target = Array.from(users.values())
      .find(user => user.username === username);

    if (!target) {
      return res.status(404).json({
        error: "Membre introuvable."
      });
    }

    target.role = command === "addpr" ? "premium" : "member";

    res.json({
      success: true,
      user: publicUser(target)
    });
  }
);

/* =====================================
   CONFIGURATION
===================================== */

app.get("/api/config", (req, res) => {
  res.json({
    version: "90.0",
    imageConfigured: Boolean(GEMINI_API_KEY),
    communityEnabled: true
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ error: "Erreur interne du serveur." });
});

server.listen(PORT, () => {
  console.log(`VersoGPT V90.0 lancé sur le port ${PORT}`);
});
