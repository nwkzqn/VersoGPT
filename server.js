
"use strict";

require("dotenv").config();

const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");

const app = express();

app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "12mb" }));
app.use(cookieParser());

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

const API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const IMAGE_MODEL =
  process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

// ==========================================
// LIMITATION DES REQUETES
// ==========================================

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api/", apiLimiter);

// ==========================================
// APPEL GEMINI
// ==========================================

async function callGemini(model, body, timeout = 90000) {
  if (!API_KEY) {
    throw new Error("GEMINI_API_KEY n'est pas configurée.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": API_KEY
        },
        body: JSON.stringify(body),
        signal: controller.signal
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Erreur Gemini :", data);
      throw new Error(
        data.error?.message || "Erreur du fournisseur Gemini."
      );
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

// ==========================================
// NETTOYAGE DE L'HISTORIQUE
// ==========================================

function cleanHistory(history) {
  if (!Array.isArray(history)) {
    throw new Error("Historique invalide.");
  }

  const result = [];

  for (const message of history.slice(-12)) {
    const role =
      message.role === "assistant" || message.role === "model"
        ? "model"
        : "user";

    const parts = [];
    const content = String(
      message.content || message.text || ""
    ).slice(0, 12000);

    if (content) {
      parts.push({ text: content });
    }

    if (
      message.image &&
      typeof message.image === "string"
    ) {
      const match = message.image.match(
        /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/
      );

      if (match) {
        parts.push({
          inlineData: {
            mimeType: match[1],
            data: match[2]
          }
        });
      }
    }

    if (!parts.length) continue;

    const previous = result[result.length - 1];

    // Gemini attend une alternance entre user et model.
    if (previous && previous.role === role) {
      previous.parts.push(...parts);
    } else {
      result.push({ role, parts });
    }
  }

  // Une conversation Gemini doit commencer par un message utilisateur.
  while (result.length && result[0].role !== "user") {
    result.shift();
  }

  return result;
}

// ==========================================
// CONFIGURATION ET ETAT DU SERVEUR
// ==========================================

app.get("/api/config", (req, res) => {
  res.json({
    imageConfigured: Boolean(API_KEY),
    chatConfigured: Boolean(API_KEY),
    chatModel: CHAT_MODEL
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    aiConfigured: Boolean(API_KEY),
    uptime: Math.floor(process.uptime())
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// ==========================================
// CHAT
// ==========================================

app.post("/api/chat", async (req, res) => {
  try {
    const history = cleanHistory(req.body.messages);

    if (!history.length) {
      return res.status(400).json({
        error: "Écris un message avant de l'envoyer."
      });
    }

    const data = await callGemini(CHAT_MODEL, {
      systemInstruction: {
        parts: [{
          text: `
Tu es VersoGPT, un assistant IA francophone.

TON COMPORTEMENT :
- Comprends les fautes d'orthographe et les abréviations.
- Comprends le langage SMS : cv, oe, tkl, koi, etc.
- Réponds naturellement, sans faire de longs discours inutiles.
- Si l'utilisateur dit "cv", réponds simplement et naturellement.
- Aide pour les devoirs, les sciences, les langues et la programmation.
- Explique clairement les erreurs de code.
- Ne prétends jamais avoir effectué une action que tu n'as pas faite.
- Respecte les utilisateurs et reste honnête.
- Réponds dans la langue utilisée par l'utilisateur.
          `
        }]
      },
      contents: history,
      generationConfig: {
        temperature: 0.8,
        maxOutputTokens: 2048
      }
    });

    const answer = data.candidates?.[0]?.content?.parts
      ?.filter(part => part.text)
      .map(part => part.text)
      .join("\n");

    if (!answer) {
      throw new Error("Gemini n'a renvoyé aucune réponse.");
    }

    res.json({ answer });

  } catch (error) {
    console.error("Erreur chat :", error);

    res.status(500).json({
      error: error.name === "AbortError"
        ? "Le serveur IA met trop de temps à répondre."
        : error.message || "Erreur pendant la réponse."
    });
  }
});

// ==========================================
// GENERATION D'IMAGES
// ==========================================

app.post("/api/image", async (req, res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt) {
      return res.status(400).json({
        error: "Décris l'image que tu veux créer."
      });
    }

    if (prompt.length > 2000) {
      return res.status(400).json({
        error: "La description est trop longue."
      });
    }

    const data = await callGemini(
      IMAGE_MODEL,
      {
        contents: [{
          parts: [{
            text: prompt
          }]
        }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig: {
            imageSize: "2K"
          }
        }
      },
      120000
    );

    const parts =
      data.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find(part =>
      part.inlineData?.data ||
      part.inline_data?.data
    );

    if (!imagePart) {
      throw new Error(
        "Le modèle n'a renvoyé aucune image."
      );
    }

    const imageData =
      imagePart.inlineData || imagePart.inline_data;

    const mimeType =
      imageData.mimeType ||
      imageData.mime_type ||
      "image/png";

    res.json({
      image: `data:${mimeType};base64,${imageData.data}`
    });

  } catch (error) {
    console.error("Erreur image :", error);

    res.status(500).json({
      error: error.name === "AbortError"
        ? "La génération a pris trop de temps."
        : error.message || "Génération d'image impossible."
    });
  }
});

// ==========================================
// AUTHENTIFICATION DEVELOPPEUR
// ==========================================

function createDevToken() {
  if (!SESSION_SECRET) {
    throw new Error("SESSION_SECRET manquant.");
  }

  return jwt.sign(
    { role: "developer" },
    SESSION_SECRET,
    { expiresIn: "12h" }
  );
}

function requireDeveloper(req, res, next) {
  try {
    if (!SESSION_SECRET) {
      return res.status(503).json({
        error: "Configuration développeur manquante."
      });
    }

    const token = req.cookies.dev_session;

    if (!token) {
      return res.status(401).json({
        error: "Connexion développeur nécessaire."
      });
    }

    const session = jwt.verify(token, SESSION_SECRET);

    if (session.role !== "developer") {
      return res.status(403).json({
        error: "Accès interdit."
      });
    }

    next();

  } catch {
    res.status(401).json({
      error: "Session développeur invalide."
    });
  }
}

// Connexion
app.post("/api/dev/login", (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET) {
    return res.status(503).json({
      error: "DEV_PASSWORD ou SESSION_SECRET manquant sur Render."
    });
  }

  if (req.body.password !== DEV_PASSWORD) {
    return res.status(401).json({
      error: "Mot de passe incorrect."
    });
  }

  const token = createDevToken();

  res.cookie("dev_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 12 * 60 * 60 * 1000,
    path: "/"
  });

  res.json({ success: true });
});

// Vérification de session
app.get("/api/me", (req, res) => {
  try {
    const token = req.cookies.dev_session;

    const session = jwt.verify(
      token || "",
      SESSION_SECRET
    );

    res.json({
      developer: session.role === "developer"
    });

  } catch {
    res.json({ developer: false });
  }
});

// Déconnexion
app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("dev_session", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });

  res.json({ success: true });
});

// ==========================================
// COMMANDES DEVELOPPEUR
// ==========================================

app.get(
  "/api/dev/stats",
  requireDeveloper,
  (req, res) => {
    res.json({
      status: "En ligne",
      uptime: Math.floor(process.uptime()),
      memory: process.memoryUsage().heapUsed,
      database: "Non configurée"
    });
  }
);

app.post(
  "/api/dev/command",
  requireDeveloper,
  (req, res) => {
    const command = String(
      req.body.command || ""
    ).trim();

    const commands = {
      "/dev": {
        message: "Mode développeur actif."
      },

      "/temps": {
        uptime: Math.floor(process.uptime()),
        status: "En ligne"
      },

      "/joueur": {
        error: "Une base de données utilisateurs est nécessaire."
      },

      "/pr": {
        error: "Une base de données Premium est nécessaire."
      },

      "/bypr": {
        error: "Une base de données Premium est nécessaire."
      },

      "/nwmodepr": {
        message: "Commande de test reconnue. Aucun Premium réel n'a été activé."
      }
    };

    if (!commands[command]) {
      return res.status(400).json({
        error: "Commande inconnue."
      });
    }

    res.json(commands[command]);
  }
);

// ==========================================
// PAGE PRINCIPALE
// ==========================================

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// ==========================================
// ERREURS
// ==========================================

app.use((error, req, res, next) => {
  console.error("Erreur serveur :", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    error: "Une erreur interne est survenue."
  });
});

// ==========================================
// DEMARRAGE
// ==========================================

app.listen(PORT, () => {
  console.log("================================");
  console.log("VersoGPT démarré !");
  console.log("Port :", PORT);
  console.log("Chat Gemini :", CHAT_MODEL);
  console.log("Images Gemini :", IMAGE_MODEL);
  console.log("================================");
});
