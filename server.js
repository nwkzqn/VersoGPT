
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
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "12mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api/", limiter);

async function gemini(model, body, timeout = 90000) {
  if (!API_KEY) throw new Error("Clé Gemini non configurée.");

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
      console.error("Gemini:", data);
      throw new Error(data.error?.message || "Erreur du fournisseur IA.");
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

function cleanHistory(messages) {
  return (Array.isArray(messages) ? messages : [])
    .slice(-12)
    .map(message => {
      const role = message.role === "assistant" || message.role === "model"
        ? "model"
        : "user";

      const parts = [];
      const content = String(message.content || message.text || "").slice(0, 12000);

      if (content) parts.push({ text: content });

      if (message.image && typeof message.image === "string") {
        const match = message.image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);

        if (match) {
          parts.push({
            inlineData: {
              mimeType: match[1],
              data: match[2]
            }
          });
        }
      }

      return { role, parts };
    })
    .filter(message => message.parts.length > 0);
}

app.post("/api/chat", async (req, res) => {
  try {
    const messages = cleanHistory(req.body.messages);

    if (!messages.length) {
      return res.status(400).json({ error: "Message vide." });
    }

    const data = await gemini(CHAT_MODEL, {
      systemInstruction: {
        parts: [{
          text: `Tu es VersoGPT, un assistant francophone naturel, rapide et sympathique.
Comprends les abréviations, les fautes, le langage SMS et le contexte.
Exemples : "cv" signifie "ça va ?", "oe" signifie "oui", "tkl" signifie "tranquille".
Réponds naturellement et brièvement aux messages simples.
Pour les devoirs, explique clairement. Pour le code, sois précis.
Ne prétends jamais avoir effectué une action que tu n'as pas faite.`
        }]
      },
      contents: messages,
      generationConfig: {
        temperature: 0.8,
        maxOutputTokens: 2048
      }
    });

    const answer = data.candidates?.[0]?.content?.parts
      ?.filter(part => part.text)
      .map(part => part.text)
      .join("\n");

    res.json({ answer: answer || "Je n'ai pas réussi à répondre." });
  } catch (error) {
    console.error("Chat:", error);
    res.status(500).json({ error: error.message || "Erreur IA." });
  }
});

// Génération d'images
app.post("/api/image", async (req, res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt) {
      return res.status(400).json({ error: "Décris l'image à créer." });
    }

    if (prompt.length > 2000) {
      return res.status(400).json({ error: "Description trop longue." });
    }

    const data = await gemini(IMAGE_MODEL, {
      contents: [{
        parts: [{ text: prompt }]
      }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { imageSize: "2K" }
      }
    }, 120000);

    const parts = data.candidates?.[0]?.content?.parts || [];
    const image = parts.find(part =>
      part.inlineData?.data || part.inline_data?.data
    );

    if (!image) {
      throw new Error("Aucune image reçue du modèle.");
    }

    const item = image.inlineData || image.inline_data;
    const mime = item.mimeType || item.mime_type || "image/png";

    res.json({
      image: `data:${mime};base64,${item.data}`
    });
  } catch (error) {
    console.error("Image:", error);
    res.status(500).json({ error: error.message });
  }
});

// Configuration publique
app.get("/api/config", (req, res) => {
  res.json({
    imageConfigured: Boolean(API_KEY),
    chatModel: CHAT_MODEL
  });
});

// Vérifier la session développeur
function requireDeveloper(req, res, next) {
  try {
    if (!SESSION_SECRET) throw new Error("Configuration absente");

    const token = req.cookies.dev_session;
    const session = jwt.verify(token || "", SESSION_SECRET);

    if (session.role !== "developer") {
      return res.status(403).json({ error: "Accès refusé." });
    }

    next();
  } catch {
    res.status(401).json({ error: "Connexion développeur nécessaire." });
  }
}

app.post("/api/dev/login", (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET) {
    return res.status(503).json({
      error: "DEV_PASSWORD ou SESSION_SECRET manquant sur Render."
    });
  }

  if (req.body.password !== DEV_PASSWORD) {
    return res.status(401).json({ error: "Mot de passe incorrect." });
  }

  const token = jwt.sign(
    { role: "developer" },
    SESSION_SECRET,
    { expiresIn: "12h" }
  );

  res.cookie("dev_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 12 * 60 * 60 * 1000
  });

  res.json({ success: true });
});

app.get("/api/me", (req, res) => {
  try {
    const session = jwt.verify(
      req.cookies.dev_session || "",
      SESSION_SECRET
    );

    res.json({ developer: session.role === "developer" });
  } catch {
    res.json({ developer: false });
  }
});

app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("dev_session");
  res.json({ success: true });
});

app.get("/api/dev/stats", requireDeveloper, (req, res) => {
  res.json({
    uptime: Math.floor(process.uptime()),
    status: "En ligne",
    database: "Non configurée"
  });
});

app.post("/api/dev/command", requireDeveloper, (req, res) => {
  const command = String(req.body.command || "").trim();

  const commands = {
    "/temps": {
      uptime: Math.floor(process.uptime()),
      status: "En ligne"
    },
    "/dev": { developer: true },
    "/joueur": { message: "Base de données nécessaire." },
    "/pr": { message: "Base de données nécessaire." },
    "/bypr": { message: "Base de données nécessaire." },
    "/nwmodepr": { message: "Commande de test reconnue." }
  };

  if (!commands[command]) {
    return res.status(400).json({ error: "Commande inconnue." });
  }

  res.json(commands[command]);
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
