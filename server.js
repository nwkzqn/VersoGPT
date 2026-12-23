
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const DEV_SECRET = process.env.DEV_SECRET;

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "6mb" }));
app.use(express.static(path.join(__dirname, "public")));

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const devLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const devSessions = new Map();

const SYSTEM_PROMPT = `
Tu es VersoGPT, un assistant IA polyvalent qui parle naturellement français.

Règles :
- Réponds directement, sans introduction inutile.
- Adapte ton ton à celui de l'utilisateur.
- Comprends les abréviations, fautes et expressions familières.
- Utilise un langage naturel et fluide.
- Évite les listes et les emojis inutiles.
- Ne prétends jamais avoir réalisé une action que tu n'as pas faite.
- Si une fonctionnalité n'est pas disponible, explique-le honnêtement.
- Aide pour les cours, les sciences, la programmation et les questions générales.
`;

function cleanText(value, maxLength = 4000) {
  return typeof value === "string"
    ? value.slice(0, maxLength)
    : "";
}

function getSession(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  const session = devSessions.get(token);

  if (!session || session.expiresAt < Date.now()) {
    if (token) devSessions.delete(token);
    return null;
  }

  return session;
}

app.get("/api/status", (req, res) => {
  res.json({
    online: true,
    aiConfigured: Boolean(GEMINI_API_KEY),
    model: GEMINI_MODEL
  });
});

app.post("/api/chat", chatLimiter, async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: "L'IA n'est pas configurée sur le serveur."
      });
    }

    const messages = Array.isArray(req.body.messages)
      ? req.body.messages.slice(-12)
      : [];

    if (!messages.length) {
      return res.status(400).json({
        error: "Aucun message reçu."
      });
    }

    const contents = [];

    for (const message of messages) {
      if (!message || !["user", "assistant"].includes(message.role)) {
        continue;
      }

      const parts = [];
      const content = message.content;

      if (typeof content === "string") {
        const text = cleanText(content);
        if (text) parts.push({ text });
      } else if (Array.isArray(content)) {
        for (const item of content) {
          if (item.type === "text" && typeof item.text === "string") {
            parts.push({ text: cleanText(item.text) });
          }

          if (
            item.type === "image_url" &&
            item.image_url &&
            typeof item.image_url.url === "string"
          ) {
            const match = item.image_url.url.match(
              /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/
            );

            if (match) {
              parts.push({
                inline_data: {
                  mime_type: match[1],
                  data: match[2]
                }
              });
            }
          }
        }
      }

      if (parts.length) {
        contents.push({
          role: message.role === "assistant" ? "model" : "user",
          parts
        });
      }
    }

    if (!contents.length) {
      return res.status(400).json({
        error: "Le contenu du message est vide."
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: SYSTEM_PROMPT }]
          },
          contents,
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 1200
          }
        }),
        signal: AbortSignal.timeout(45000)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API error:", data.error?.message || response.status);

      return res.status(502).json({
        error: "Gemini n'a pas pu répondre. Réessaie dans un instant."
      });
    }

    const reply = (data.candidates?.[0]?.content?.parts || [])
      .map(part => part.text || "")
      .join("")
      .trim();

    if (!reply) {
      return res.status(502).json({
        error: "Gemini a renvoyé une réponse vide."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("Chat error:", error.message);

    res.status(500).json({
      error: "Une erreur est survenue pendant la réponse."
    });
  }
});

// Activation du mode développeur
app.post("/api/dev/unlock", devLimiter, (req, res) => {
  if (!DEV_SECRET) {
    return res.status(503).json({
      error: "Le mode développeur n'est pas configuré."
    });
  }

  const code = cleanText(req.body.code, 200);

  const expected = Buffer.from(DEV_SECRET);
  const received = Buffer.from(code);

  if (
    expected.length !== received.length ||
    !crypto.timingSafeEqual(expected, received)
  ) {
    return res.status(403).json({
      error: "Code développeur incorrect."
    });
  }

  const token = crypto.randomBytes(32).toString("hex");

  devSessions.set(token, {
    expiresAt: Date.now() + 2 * 60 * 60 * 1000
  });

  res.json({
    success: true,
    token,
    expiresIn: 7200
  });
});

// Vérification de l'accès développeur
app.get("/api/dev/stats", (req, res) => {
  if (!getSession(req)) {
    return res.status(401).json({
      error: "Accès développeur requis."
    });
  }

  res.json({
    status: "online",
    ai: GEMINI_API_KEY ? "connectée" : "non configurée",
    model: GEMINI_MODEL,
    uptime: Math.floor(process.uptime()),
    memory: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
    platform: process.platform,
    node: process.version
  });
});

// Commandes développeur autorisées
app.post("/api/dev/command", (req, res) => {
  if (!getSession(req)) {
    return res.status(401).json({
      error: "Accès développeur requis."
    });
  }

  const command = cleanText(req.body.command, 100)
    .trim()
    .toLowerCase();

  const commands = {
    "/help": "Commandes disponibles : /help, /status, /stats",
    "/status": `Serveur en ligne. Gemini : ${GEMINI_API_KEY ? "connecté" : "non configuré"}. Modèle : ${GEMINI_MODEL}.`,
    "/stats": `Temps actif : ${Math.floor(process.uptime())} secondes. Mémoire utilisée : ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} Mo.`
  };

  res.json({
    success: true,
    output: commands[command] || "Commande inconnue. Tape /help."
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
  console.log(`Modèle Gemini : ${GEMINI_MODEL}`);
});
