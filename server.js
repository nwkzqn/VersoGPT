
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
const API_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const DEV_PASSWORD = process.env.DEV_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "12mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.use("/api", limiter);

const startTime = Date.now();

function requireDeveloper(req, res, next) {
  if (!SESSION_SECRET) {
    return res.status(503).json({ error: "Authentification non configurée." });
  }

  try {
    const token = req.cookies.verso_dev;
    const data = jwt.verify(token, SESSION_SECRET);

    if (data.role !== "developer") throw new Error("Rôle invalide");

    next();
  } catch {
    res.status(401).json({ error: "Accès développeur refusé." });
  }
}

async function gemini(model, contents, modalities = ["TEXT"]) {
  if (!API_KEY) throw new Error("API Gemini non configurée.");

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": API_KEY
      },
      body: JSON.stringify({
        contents,
        generationConfig: {
          responseModalities: modalities
        }
      }),
      signal: AbortSignal.timeout(90000)
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error("Erreur Gemini:", response.status, data);
    throw new Error(data.error?.message || "Erreur du service Gemini.");
  }

  return data;
}

function cleanHistory(messages) {
  const result = [];

  for (const item of (Array.isArray(messages) ? messages : []).slice(-15)) {
    if (!item || typeof item.content !== "string") continue;

    const role = item.role === "assistant" || item.role === "model"
      ? "model"
      : "user";

    const parts = [];

    if (item.content.trim()) {
      parts.push({ text: item.content.slice(0, 10000) });
    }

    if (
      role === "user" &&
      typeof item.image === "string" &&
      /^data:image\/(png|jpeg|webp);base64,/.test(item.image)
    ) {
      const match = item.image.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);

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

    if (result.length && result[result.length - 1].role === role) {
      result[result.length - 1].parts.push(...parts);
    } else {
      result.push({ role, parts });
    }
  }

  while (result.length && result[0].role !== "user") {
    result.shift();
  }

  return result;
}

app.get("/api/config", (req, res) => {
  res.json({
    configured: Boolean(API_KEY),
    imageConfigured: Boolean(API_KEY),
    imageModel: IMAGE_MODEL
  });
});

app.get("/api/me", (req, res) => {
  try {
    const data = jwt.verify(req.cookies.verso_dev, SESSION_SECRET);
    res.json({
      authenticated: true,
      role: data.role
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
    const history = cleanHistory(req.body.messages);

    if (!history.length) {
      return res.status(400).json({ error: "Message manquant." });
    }

    const systemInstruction = {
      parts: [{
        text:
          "Tu es VersoGPT, un assistant francophone naturel et utile. " +
          "Comprends les abréviations, les fautes et le langage SMS français. " +
          "Réponds naturellement, avec des réponses courtes quand la question est simple. " +
          "Adapte la longueur à la demande. Ne prétends pas avoir des capacités indisponibles."
      }]
    };

    const response = await gemini(CHAT_MODEL, [
      systemInstruction,
      ...history
    ]);

    const answer = response.candidates?.[0]?.content?.parts
      ?.filter(p => p.text)
      .map(p => p.text)
      .join("\n");

    if (!answer) {
      throw new Error("Gemini n'a renvoyé aucune réponse.");
    }

    res.json({ reply: answer });
  } catch (error) {
    console.error("Chat:", error);
    res.status(500).json({
      error: "VersoGPT rencontre momentanément un problème. Réessaie dans un instant."
    });
  }
});

async function imageHandler(req, res) {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt || prompt.length > 2000) {
      return res.status(400).json({ error: "Description d'image invalide." });
    }

    const result = await gemini(
      IMAGE_MODEL,
      [{ role: "user", parts: [{ text: prompt }] }],
      ["TEXT", "IMAGE"]
    );

    const parts = result.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find(part =>
      part.inlineData?.data || part.inline_data?.data
    );

    const imageData = imagePart?.inlineData || imagePart?.inline_data;

    if (!imageData?.data) {
      throw new Error("Aucune image reçue du modèle.");
    }

    const mimeType = imageData.mimeType || imageData.mime_type || "image/png";

    res.json({
      image: `data:${mimeType};base64,${imageData.data}`
    });
  } catch (error) {
    console.error("Génération image:", error);
    res.status(503).json({
      error: "IMAGE_GENERATION_UNAVAILABLE"
    });
  }
}

app.post("/api/image", imageHandler);
app.post("/api/images", imageHandler);

app.post("/api/dev/login", (req, res) => {
  if (!DEV_PASSWORD || !SESSION_SECRET) {
    return res.status(503).json({ error: "Accès développeur non configuré." });
  }

  if (req.body.password !== DEV_PASSWORD) {
    return res.status(401).json({ error: "Mot de passe incorrect." });
  }

  const token = jwt.sign(
    { role: "developer" },
    SESSION_SECRET,
    { expiresIn: "8h" }
  );

  res.cookie("verso_dev", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 8 * 60 * 60 * 1000,
    path: "/"
  });

  res.json({ success: true });
});

app.post("/api/dev/logout", requireDeveloper, (req, res) => {
  res.clearCookie("verso_dev", { path: "/" });
  res.json({ success: true });
});

app.get("/api/dev/stats", requireDeveloper, (req, res) => {
  res.json({
    uptime: Math.floor((Date.now() - startTime) / 1000),
    memory: process.memoryUsage().heapUsed,
    premiumUsers: null,
    registeredUsers: null,
    databaseConfigured: false
  });
});

app.post("/api/dev/command", requireDeveloper, (req, res) => {
  const command = String(req.body.command || "").trim().toLowerCase();

  const commands = {
    "/dev": "Mode développeur actif.",
    "/temps": `Serveur actif depuis ${Math.floor((Date.now() - startTime) / 1000)} secondes.`,
    "/joueur": "Statistiques indisponibles : aucune base de données configurée.",
    "/pr": "Statistiques Premium indisponibles : aucune base de données configurée.",
    "/bypr": "Liste Premium indisponible : aucune base de données configurée.",
    "/nwmodepr": "Prévisualisation Premium développeur uniquement. Aucun compte n'a été modifié."
  };

  if (!commands[command]) {
    return res.status(400).json({ error: "Commande inconnue." });
  }

  res.json({ result: commands[command] });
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
