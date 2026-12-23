
"use strict";

require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const compression = require("compression");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

const START_TIME = Date.now();

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));

app.use(compression());
app.use(express.json({ limit: "8mb" }));
app.use(cookieParser());

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.use("/api", apiLimiter);

const SYSTEM_PROMPT = `
Tu es VersoGPT, un assistant IA francophone polyvalent.

Tu comprends le français courant, les fautes,
les abréviations et le langage SMS.

Tu réponds naturellement, précisément et avec bienveillance.

Tu aides à apprendre, programmer, rédiger,
raisonner et analyser les images fournies.

Tu n'inventes pas de faits, de sources
ou de résultats d'outils.

Tu adaptes la longueur de tes réponses
à la demande de l'utilisateur.
`;

function requireApiKey() {
  if (!API_KEY) {
    const error = new Error("Clé Gemini non configurée.");
    error.status = 503;
    throw error;
  }
}

function normalizeHistory(input) {
  if (!Array.isArray(input)) {
    const error = new Error("Historique invalide.");
    error.status = 400;
    throw error;
  }

  const output = [];

  for (const item of input.slice(-16)) {
    if (!item || typeof item.content !== "string") continue;

    const role =
      item.role === "assistant" || item.role === "model"
        ? "model"
        : "user";

    const parts = [];
    const content = item.content.trim().slice(0, 12000);

    if (content) {
      parts.push({ text: content });
    }

    if (role === "user" && typeof item.image === "string") {
      const match = item.image.match(
        /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/
      );

      if (match && match[2].length <= 6000000) {
        parts.push({
          inlineData: {
            mimeType: match[1],
            data: match[2].replace(/\s/g, "")
          }
        });
      }
    }

    if (!parts.length) continue;

    if (output.length && output[output.length - 1].role === role) {
      output[output.length - 1].parts.push(...parts);
    } else {
      output.push({ role, parts });
    }
  }

  while (output.length && output[0].role !== "user") {
    output.shift();
  }

  if (!output.length || output[output.length - 1].role !== "user") {
    const error = new Error("Dernier message utilisateur invalide.");
    error.status = 400;
    throw error;
  }

  return output;
}

async function callGemini(model, body) {
  requireApiKey();

  const endpoint =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": API_KEY
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.error(
      "Gemini API:",
      response.status,
      data?.error?.message || "Erreur inconnue"
    );

    const error = new Error("Service Gemini indisponible.");
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }

  return data;
}

function verifyDeveloper(req, res, next) {
  if (!SESSION_SECRET) {
    return res.status(503).json({
      error: "Session développeur non configurée."
    });
  }

  try {
    const token = req.cookies.verso_dev;

    if (!token) throw new Error("Session absente");

    const payload = jwt.verify(token, SESSION_SECRET);

    if (payload.role !== "developer") {
      throw new Error("Rôle invalide");
    }

    req.developer = payload;
    next();
  } catch {
    res.status(401).json({
      error: "Accès développeur refusé."
    });
  }
}

app.use(express.static(path.join(__dirname, "public"), {
  index: false,
  maxAge: process.env.NODE_ENV === "production" ? "1h" : 0
}));

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    version: "90.0.0",
    uptimeSeconds: Math.floor((Date.now() - START_TIME) / 1000)
  });
});

app.get("/api/config", (req, res) => {
  res.set("Cache-Control", "no-store");

  res.json({
    version: "90.0.0",
    chatConfigured: Boolean(API_KEY),
    imageConfigured: Boolean(API_KEY),
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL
  });
});

app.get("/api/me", (req, res) => {
  res.set("Cache-Control", "no-store");

  try {
    if (!SESSION_SECRET) throw new Error("Session absente");

    const payload = jwt.verify(
      req.cookies.verso_dev,
      SESSION_SECRET
    );

    res.json({
      authenticated: payload.role === "developer",
      role: payload.role
    });
  } catch {
    res.json({
      authenticated: false,
      role: "player"
    });
  }
});

app.post("/api/chat", async (req, res) => {
  try {
    const contents = normalizeHistory(req.body?.messages);

    const result = await callGemini(CHAT_MODEL, {
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }]
      },
      contents,
      generationConfig: {
        temperature: 0.8,
        topP: 0.95,
        maxOutputTokens: 4096
      }
    });

    const answer = result.candidates?.[0]?.content?.parts
      ?.filter(part => typeof part.text === "string")
      .map(part => part.text)
      .join("\n")
      .trim();

    if (!answer) {
      throw new Error("Réponse vide de Gemini.");
    }

    res.json({
      success: true,
      reply: answer,
      model: CHAT_MODEL
    });

  } catch (error) {
    console.error("Chat:", error.message);

    res.status(error.status || 500).json({
      error: error.status === 400
        ? error.message
        : "VersoGPT rencontre un problème. Réessaie."
    });
  }
});

app.post("/api/image", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || "").trim();

    if (!prompt || prompt.length > 2000) {
      return res.status(400).json({
        error: "Description invalide."
      });
    }

    const result = await callGemini(IMAGE_MODEL, {
      contents: [{
        role: "user",
        parts: [{
          text: "Generate an image for this description: " + prompt
        }]
      }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"]
      }
    });

    const parts = result.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find(part =>
      part.inlineData?.data || part.inline_data?.data
    );

    const image = imagePart?.inlineData || imagePart?.inline_data;

    if (!image?.data) {
      throw new Error("Aucune image reçue.");
    }

    const mime = image.mimeType || image.mime_type || "image/png";

    if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) {
      throw new Error("Format d'image non pris en charge.");
    }

    res.json({
      success: true,
      image: `data:${mime};base64,${image.data}`
    });

  } catch (error) {
    console.error("Image:", error.message);

    res.status(error.status || 503).json({
      error: "La génération d'images rencontre un problème. Vérifie l'accès au modèle image."
    });
  }
});

app.post("/api/dev/login", loginLimiter, (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET) {
    return res.status(503).json({
      error: "Accès développeur non configuré dans Render."
    });
  }

  const supplied = String(req.body?.password || "");
  const expectedBuffer = Buffer.from(DEV_PASSWORD);
  const suppliedBuffer = Buffer.from(supplied);

  const valid =
    expectedBuffer.length === suppliedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);

  if (!valid) {
    return res.status(401).json({
      error: "Mot de passe incorrect."
    });
  }

  const token = jwt.sign(
    { role: "developer" },
    SESSION_SECRET,
    { expiresIn: "4h" }
  );

  res.cookie("verso_dev", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 4 * 60 * 60 * 1000,
    path: "/"
  });

  res.json({ success: true });
});

app.post("/api/dev/logout", verifyDeveloper, (req, res) => {
  res.clearCookie("verso_dev", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/"
  });

  res.json({ success: true });
});

app.get("/api/dev/stats", verifyDeveloper, (req, res) => {
  const memory = process.memoryUsage();

  res.json({
    version: "90.0.0",
    uptimeSeconds: Math.floor((Date.now() - START_TIME) / 1000),
    memoryMb: Math.round(memory.heapUsed / 1024 / 1024),
    apiConfigured: Boolean(API_KEY),
    databaseConfigured: false,
    registeredUsers: null,
    premiumUsers: null,
    note: "Les statistiques de comptes nécessitent une base de données."
  });
});

app.post("/api/dev/command", verifyDeveloper, (req, res) => {
  const command = String(req.body?.command || "")
    .trim()
    .toLowerCase();

  const uptime = Math.floor((Date.now() - START_TIME) / 1000);

  const commands = {
    "/dev": "Session développeur vérifiée. VersoGPT V90.0 actif.",
    "/temps": `Serveur actif depuis ${uptime} secondes.`,
    "/joueur": "Indisponible : aucun système de comptes connecté.",
    "/pr": "Indisponible : aucun système Premium connecté.",
    "/bypr": "Indisponible : aucune base de données des abonnements.",
    "/nwmodepr": "Aperçu Premium uniquement. Aucun privilège accordé.",
    "/status": `V90.0 en ligne. Gemini : ${API_KEY ? "configuré" : "non configuré"}.`,
    "/help": "Commandes : /dev, /temps, /joueur, /pr, /bypr, /nwmodepr, /status, /help."
  };

  if (!Object.hasOwn(commands, command)) {
    return res.status(400).json({
      error: "Commande inconnue. Utilise /help."
    });
  }

  res.json({
    success: true,
    result: commands[command]
  });
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({
      error: "Route API introuvable."
    });
  }

  res.status(404).send("Page introuvable.");
});

app.use((error, req, res, next) => {
  console.error("Erreur serveur:", error.message);

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "Erreur interne du serveur."
  });
});

app.listen(PORT, () => {
  console.log(`VersoGPT V90.0 lancé sur le port ${PORT}`);
});
