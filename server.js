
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

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!GEMINI_API_KEY) {
  console.error("ERREUR : GEMINI_API_KEY manquante sur Render.");
}

if (!SESSION_SECRET) {
  console.error("ERREUR : SESSION_SECRET manquante sur Render.");
}

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const imageLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

async function callGemini(model, body) {
  if (!GEMINI_API_KEY) {
    throw new Error("L'IA n'est pas configurée sur le serveur.");
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_API_KEY
    },
    body: JSON.stringify(body)
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("Erreur Gemini :", data);
    throw new Error(
      data.error?.message || "Erreur lors de la communication avec Gemini."
    );
  }

  return data;
}

function getTextFromGemini(data) {
  const parts = data.candidates?.[0]?.content?.parts || [];

  return parts
    .filter(part => typeof part.text === "string")
    .map(part => part.text)
    .join("\n")
    .trim();
}

function authenticateDeveloper(req, res, next) {
  if (!SESSION_SECRET) {
    return sendError(res, 500, "Authentification non configurée.");
  }

  const token = req.cookies?.versogpt_dev;

  if (!token) {
    return sendError(res, 401, "Connexion développeur requise.");
  }

  try {
    req.developer = jwt.verify(token, SESSION_SECRET);
    next();
  } catch {
    res.clearCookie("versogpt_dev");
    return sendError(res, 401, "Session développeur expirée.");
  }
}

function cleanHistory(messages) {
  if (!Array.isArray(messages)) return [];

  return messages.slice(-12).map(message => {
    const role = message.role === "assistant" ? "model" : "user";
    const parts = [];

    const content = String(
      message.content || message.text || ""
    ).slice(0, 6000);

    if (content) {
      parts.push({ text: content });
    }

    if (
      typeof message.image === "string" &&
      /^data:image\/(png|jpeg|webp);base64,/.test(message.image)
    ) {
      const match = message.image.match(
        /^data:image\/(png|jpeg|webp);base64,(.+)$/
      );

      if (match) {
        parts.push({
          inline_data: {
            mime_type: `image/${match[1]}`,
            data: match[2]
          }
        });
      }
    }

    return { role, parts };
  }).filter(message => message.parts.length > 0);
}

/* ---------------- CHAT IA ---------------- */

app.post("/api/chat", chatLimiter, async (req, res) => {
  try {
    const history = cleanHistory(req.body.messages);

    if (!history.length) {
      return sendError(res, 400, "Écris un message pour commencer.");
    }

    const systemInstruction = {
      parts: [{
        text:
          "Tu es VersoGPT, un assistant IA polyvalent qui parle naturellement français. " +
          "Tu comprends les fautes, le langage SMS, les abréviations, l'humour et le second degré. " +
          "Adapte la longueur de tes réponses à la question. " +
          "Pour les messages courts comme 'cv', 'oe' ou 'tkl', réponds naturellement et brièvement. " +
          "Sois utile, clair, respectueux et honnête. " +
          "Ne prétends jamais avoir effectué une action que tu n'as pas effectuée."
      }]
    };

    const data = await callGemini(CHAT_MODEL, {
      system_instruction: systemInstruction,
      contents: history,
      generationConfig: {
        temperature: 0.8,
        maxOutputTokens: 2048
      }
    });

    const reply = getTextFromGemini(data);

    if (!reply) {
      return sendError(res, 502, "Gemini n'a pas renvoyé de réponse.");
    }

    res.json({ reply });

  } catch (error) {
    console.error("Erreur /api/chat :", error.message);
    sendError(res, 500, error.message || "Erreur IA.");
  }
});

/* ---------------- GÉNÉRATION D'IMAGES ---------------- */

async function generateImage(prompt) {
  const data = await callGemini(IMAGE_MODEL, {
    contents: [{
      role: "user",
      parts: [{
        text:
          "Génère une image correspondant à cette description : " +
          prompt
      }]
    }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"]
    }
  });

  const parts = data.candidates?.[0]?.content?.parts || [];

  const imagePart = parts.find(part =>
    part.inlineData?.data || part.inline_data?.data
  );

  if (!imagePart) {
    const explanation = getTextFromGemini(data);
    throw new Error(
      explanation || "Gemini n'a pas renvoyé d'image. Réessaie avec une autre description."
    );
  }

  const imageData = imagePart.inlineData || imagePart.inline_data;
  const mimeType = imageData.mimeType || imageData.mime_type || "image/png";

  return `data:${mimeType};base64,${imageData.data}`;
}

app.post("/api/image", imageLimiter, async (req, res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt) {
      return sendError(res, 400, "Décris l'image que tu souhaites créer.");
    }

    if (prompt.length > 1500) {
      return sendError(res, 400, "La description est trop longue.");
    }

    const image = await generateImage(prompt);

    res.json({ image });

  } catch (error) {
    console.error("Erreur génération image :", error.message);
    sendError(res, 500, error.message || "Impossible de générer l'image.");
  }
});

app.post("/api/images", imageLimiter, async (req, res) => {
  req.url = "/api/image";
  app.handle(req, res);
});

/* ---------------- CONFIGURATION ---------------- */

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

    res.json({
      developer: true,
      premium: false,
      pseudo: user.pseudo || "Développeur"
    });
  } catch {
    res.clearCookie("versogpt_dev");

    res.json({
      developer: false,
      premium: false
    });
  }
});

/* ---------------- CONNEXION DÉVELOPPEUR ---------------- */

app.post("/api/dev/login", loginLimiter, (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET) {
    return sendError(res, 500, "Connexion développeur non configurée.");
  }

  const password = String(req.body.password || "");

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

  res.cookie("versogpt_dev", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 8 * 60 * 60 * 1000,
    path: "/"
  });

  res.json({ ok: true });
});

app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("versogpt_dev", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/"
  });

  res.json({ ok: true });
});

/* ---------------- OUTILS DÉVELOPPEUR ---------------- */

const startedAt = Date.now();

app.get("/api/dev/stats", authenticateDeveloper, (req, res) => {
  const uptimeSeconds = Math.floor(
    (Date.now() - startedAt) / 1000
  );

  const memory = process.memoryUsage();

  res.json({
    uptimeSeconds,
    memoryMB: Math.round(memory.rss / 1024 / 1024),
    nodeVersion: process.version,
    status: "online",
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL
  });
});

app.post("/api/dev/command", authenticateDeveloper, (req, res) => {
  const command = String(req.body.command || "").trim().toLowerCase();

  if (command === "/temps" || command === "/dev") {
    const uptimeSeconds = Math.floor(
      (Date.now() - startedAt) / 1000
    );

    return res.json({
      output: `Serveur en ligne depuis ${uptimeSeconds} secondes.`
    });
  }

  if (command === "/nwmodepr") {
    return res.json({
      output: "Mode Premium de test non activé : aucun compte utilisateur ni base de données n'est configuré."
    });
  }

  if (["/joueur", "/pr", "/bypr"].includes(command)) {
    return res.json({
      output: "Ces statistiques nécessitent une base de données utilisateurs et des paiements vérifiés."
    });
  }

  return sendError(res, 400, "Commande inconnue.");
});

app.get("/api/dev/commands", authenticateDeveloper, (req, res) => {
  res.json({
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
  res.json({
    status: "ok",
    service: "VersoGPT"
  });
});

/* ---------------- PAGE PRINCIPALE ---------------- */

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

/* ---------------- ERREURS ---------------- */

app.use((err, req, res, next) => {
  console.error("Erreur serveur :", err);
  res.status(500).json({
    error: "Une erreur interne est survenue."
  });
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
  console.log(`Modèle chat : ${CHAT_MODEL}`);
  console.log(`Modèle image : ${IMAGE_MODEL}`);
});
