
require("dotenv").config();

const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const compression = require("compression");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const IMAGE_MODEL =
  process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

const startedAt = Date.now();

if (!GEMINI_API_KEY) {
  console.error("[CONFIG] GEMINI_API_KEY manquante.");
}

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error("[CONFIG] SESSION_SECRET doit contenir au moins 32 caractères.");
}

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "12mb" }));
app.use(cookieParser());

app.use(express.static(path.join(__dirname, "public")));

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Trop de messages. Réessaie dans une minute." }
});

const imageLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Limite d'images atteinte. Réessaie plus tard." }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Trop de tentatives. Réessaie plus tard." }
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireConfiguration() {
  if (!GEMINI_API_KEY) {
    throw new Error("La clé Gemini n'est pas configurée sur le serveur.");
  }
}

async function callGemini(model, body) {
  requireConfiguration();

  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        data.error?.message ||
        `Gemini a répondu avec le statut HTTP ${response.status}.`;

      console.error("[GEMINI]", response.status, message);

      const error = new Error(message);
      error.status = response.status;
      throw error;
    }

    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function getGeminiParts(data) {
  return data?.candidates?.[0]?.content?.parts || [];
}

function getGeminiText(data) {
  return getGeminiParts(data)
    .filter(part => typeof part.text === "string")
    .map(part => part.text)
    .join("\n")
    .trim();
}

function cleanHistory(messages) {
  if (!Array.isArray(messages)) return [];

  return messages.slice(-12).map(message => {
    const role =
      message.role === "assistant" || message.role === "model"
        ? "model"
        : "user";

    const parts = [];

    const content = String(
      message.content || message.text || ""
    ).slice(0, 6000);

    if (content.trim()) {
      parts.push({ text: content });
    }

    if (typeof message.image === "string") {
      const match = message.image.match(
        /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/
      );

      if (match && match[2].length <= 7_000_000) {
        parts.push({
          inline_data: {
            mime_type: match[1],
            data: match[2]
          }
        });
      }
    }

    return { role, parts };
  }).filter(item => item.parts.length > 0);
}

/* ---------------- AUTHENTIFICATION DÉVELOPPEUR ---------------- */

function authenticateDeveloper(req, res, next) {
  if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
    return sendError(res, 500, "Authentification non configurée.");
  }

  const token = req.cookies?.versogpt_dev;

  if (!token) {
    return sendError(res, 401, "Connexion développeur requise.");
  }

  try {
    const payload = jwt.verify(token, SESSION_SECRET);

    if (payload.role !== "developer") {
      return sendError(res, 403, "Rôle développeur requis.");
    }

    req.developer = payload;
    next();
  } catch {
    res.clearCookie("versogpt_dev", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/"
    });

    return sendError(res, 401, "Session développeur expirée.");
  }
}

const developerCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  maxAge: 8 * 60 * 60 * 1000,
  path: "/"
};

/* ---------------- CHAT IA ---------------- */

app.post("/api/chat", chatLimiter, async (req, res) => {
  try {
    const history = cleanHistory(req.body?.messages);

    if (!history.length) {
      return sendError(res, 400, "Écris un message pour commencer.");
    }

    const systemInstruction = {
      parts: [{
        text:
          "Tu es VersoGPT, un assistant IA polyvalent. " +
          "Tu parles naturellement français. " +
          "Tu comprends les fautes, le langage SMS, les abréviations, " +
          "les expressions familières et l'humour. " +
          "Adapte la longueur de tes réponses à la demande. " +
          "Pour 'cv', 'oe', 'tkl' ou un message très court, " +
          "réponds naturellement et brièvement. " +
          "Pour les demandes complexes, sois structuré et précis. " +
          "N'invente jamais des informations ou des actions effectuées. " +
          "Si tu ne peux pas effectuer une action, explique-le clairement."
      }]
    };

    const data = await callGemini(CHAT_MODEL, {
      system_instruction: systemInstruction,
      contents: history,
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 2048
      }
    });

    const reply = getGeminiText(data);

    if (!reply) {
      return sendError(res, 502, "Gemini n'a pas renvoyé de texte.");
    }

    return res.json({ reply });

  } catch (error) {
    console.error("[CHAT]", error.message);

    return sendError(
      res,
      error.status === 429 ? 429 : 502,
      error.name === "AbortError"
        ? "Gemini met trop de temps à répondre. Réessaie."
        : error.message
    );
  }
});

/* ---------------- GÉNÉRATION D'IMAGES ---------------- */

async function generateImage(prompt) {
  const data = await callGemini(IMAGE_MODEL, {
    contents: [{
      role: "user",
      parts: [{
        text: "Create an image based on this description: " + prompt
      }]
    }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"]
    }
  });

  const parts = getGeminiParts(data);

  const imagePart = parts.find(part => {
    return part.inlineData?.data || part.inline_data?.data;
  });

  if (!imagePart) {
    const explanation = getGeminiText(data);

    throw new Error(
      explanation ||
      "Gemini n'a renvoyé aucune image. Vérifie le modèle et son accès API."
    );
  }

  const imageData =
    imagePart.inlineData || imagePart.inline_data;

  const mimeType =
    imageData.mimeType || imageData.mime_type || "image/png";

  if (!mimeType.startsWith("image/")) {
    throw new Error("Format d'image renvoyé non reconnu.");
  }

  return `data:${mimeType};base64,${imageData.data}`;
}

async function imageHandler(req, res) {
  try {
    const prompt = String(req.body?.prompt || "").trim();

    if (!prompt) {
      return sendError(res, 400, "Décris l'image à créer.");
    }

    if (prompt.length > 1500) {
      return sendError(res, 400, "La description est trop longue.");
    }

    const image = await generateImage(prompt);

    return res.json({ image });

  } catch (error) {
    console.error("[IMAGE]", error.message);

    return sendError(
      res,
      error.status === 429 ? 429 : 502,
      error.name === "AbortError"
        ? "La génération a pris trop de temps."
        : error.message
    );
  }
}

app.post("/api/image", imageLimiter, imageHandler);
app.post("/api/images", imageLimiter, imageHandler);

/* ---------------- CONFIGURATION ET PROFIL ---------------- */

app.get("/api/config", (req, res) => {
  res.json({
    chatConfigured: Boolean(GEMINI_API_KEY),
    imageConfigured: Boolean(GEMINI_API_KEY),
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL
  });
});

app.get("/api/me", (req, res) => {
  const token = req.cookies?.versogpt_dev;

  if (!token || !SESSION_SECRET) {
    return res.json({
      developer: false,
      premium: false
    });
  }

  try {
    const user = jwt.verify(token, SESSION_SECRET);

    return res.json({
      developer: user.role === "developer",
      premium: false,
      pseudo: user.pseudo || "Développeur"
    });
  } catch {
    res.clearCookie("versogpt_dev", developerCookieOptions);

    return res.json({
      developer: false,
      premium: false
    });
  }
});

/* ---------------- CONNEXION DÉVELOPPEUR ---------------- */

app.post("/api/dev/login", loginLimiter, (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET || SESSION_SECRET.length < 32) {
    return sendError(res, 500, "Connexion développeur non configurée.");
  }

  const password = String(req.body?.password || "");

  if (password !== DEV_PASSWORD) {
    return sendError(res, 401, "Mot de passe incorrect.");
  }

  const token = jwt.sign(
    {
      role: "developer",
      pseudo: "Développeur"
    },
    SESSION_SECRET,
    { expiresIn: "8h" }
  );

  res.cookie("versogpt_dev", token, developerCookieOptions);

  return res.json({ ok: true });
});

app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("versogpt_dev", developerCookieOptions);
  return res.json({ ok: true });
});

/* ---------------- OUTILS DÉVELOPPEUR ---------------- */

app.get("/api/dev/stats", authenticateDeveloper, (req, res) => {
  const memory = process.memoryUsage();

  return res.json({
    status: "online",
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    memoryMB: Math.round(memory.rss / 1024 / 1024),
    nodeVersion: process.version,
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL
  });
});

app.post("/api/dev/command", authenticateDeveloper, (req, res) => {
  const command = String(req.body?.command || "")
    .trim()
    .toLowerCase();

  if (command === "/temps" || command === "/dev") {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);

    return res.json({
      output:
        `Serveur en ligne.\n` +
        `Temps de fonctionnement : ${seconds} secondes.\n` +
        `Modèle chat : ${CHAT_MODEL}\n` +
        `Modèle image : ${IMAGE_MODEL}`
    });
  }

  if (command === "/nwmodepr") {
    return res.json({
      output:
        "Mode de test Premium non disponible : " +
        "aucun système de comptes et de rôles persistants n'est installé."
    });
  }

  if (command === "/joueur" || command === "/pr" || command === "/bypr") {
    return res.json({
      output:
        "Statistiques indisponibles : une base de données utilisateurs " +
        "et une vérification des paiements sont nécessaires."
    });
  }

  return sendError(res, 400, "Commande inconnue.");
});

app.get("/api/dev/commands", authenticateDeveloper, (req, res) => {
  return res.json({
    commands: [
      "/clear",
      "/temps",
      "/dev",
      "/nwmodepr",
      "/joueur",
      "/pr",
      "/bypr"
    ]
  });
});

/* ---------------- SANTÉ DU SERVEUR ---------------- */

app.get("/health", (req, res) => {
  return res.json({
    status: "ok",
    service: "VersoGPT",
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000)
  });
});

/* ---------------- ERREURS ET PAGE PRINCIPALE ---------------- */

app.use((err, req, res, next) => {
  console.error("[SERVER]", err.message);

  if (res.headersSent) return next(err);

  return res.status(500).json({
    error: "Une erreur interne est survenue."
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log("--------------------------------");
  console.log("VersoGPT 4.0 démarré");
  console.log("Port :", PORT);
  console.log("Chat :", CHAT_MODEL);
  console.log("Images :", IMAGE_MODEL);
  console.log("Gemini configuré :", Boolean(GEMINI_API_KEY));
  console.log("--------------------------------");
});
