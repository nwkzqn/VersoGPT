
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const players = new Map();
const sessions = new Map();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use("/api", rateLimit({
  windowMs: 60 * 1000,
  limit: 60
}));

function getPlayer(req) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  return sessions.get(token);
}

function requirePlayer(req, res, next) {
  const player = getPlayer(req);

  if (!player) {
    return res.status(401).json({ error: "Connexion nécessaire." });
  }

  req.player = player;
  next();
}

function requireDev(req, res, next) {
  if (!req.player.dev) {
    return res.status(403).json({ error: "Accès refusé." });
  }

  next();
}

function createSession(player) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, player);
  return token;
}

app.post("/api/login", (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 24);

  if (name.length < 2) {
    return res.status(400).json({ error: "Pseudo trop court." });
  }

  const player = {
    id: crypto.randomUUID(),
    name,
    premium: false,
    dev: false
  };

  players.set(player.id, player);

  res.json({
    token: createSession(player),
    player
  });
});

app.post("/api/dev/login", (req, res) => {
  if (!process.env.DEV_PASSWORD ||
      req.body.password !== process.env.DEV_PASSWORD) {
    return res.status(403).json({ error: "Mot de passe incorrect." });
  }

  const player = {
    id: crypto.randomUUID(),
    name: "Développeur",
    premium: true,
    dev: true
  };

  players.set(player.id, player);

  res.json({
    token: createSession(player),
    player
  });
});

app.get("/api/me", requirePlayer, (req, res) => {
  res.json({ player: req.player });
});

app.post("/api/chat", requirePlayer, async (req, res) => {
  const messages = Array.isArray(req.body.messages)
    ? req.body.messages.slice(-20)
    : [];

  if (!process.env.AI_API_KEY || !process.env.AI_CHAT_MODEL) {
    return res.status(503).json({
      error: "IA non configurée sur le serveur."
    });
  }

  try {
    const response = await fetch(
      (process.env.AI_BASE_URL || "https://api.openai.com/v1") +
      "/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.AI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: process.env.AI_CHAT_MODEL,
          messages: [
            {
              role: "system",
              content: "Tu es VersoGPT, un assistant utile qui répond en français."
            },
            ...messages
          ]
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(502).json({
        error: "Erreur du fournisseur IA."
      });
    }

    res.json({
      reply: data.choices?.[0]?.message?.content || "Aucune réponse."
    });

  } catch {
    res.status(500).json({
      error: "Impossible de contacter l'IA."
    });
  }
});

app.get("/api/players", requirePlayer, (req, res) => {
  res.json({
    players: [...players.values()].filter(p => !p.dev)
  });
});

app.get("/api/premium/players", requirePlayer, (req, res) => {
  res.json({
    players: [...players.values()].filter(p => p.premium && !p.dev)
  });
});

app.get("/api/dev/stats", requirePlayer, requireDev, (req, res) => {
  res.json({
    players: [...players.values()].filter(p => !p.dev)
  });
});

app.post("/api/dev/premium/:id", requirePlayer, requireDev, (req, res) => {
  const player = players.get(req.params.id);

  if (!player || player.dev) {
    return res.status(404).json({ error: "Joueur introuvable." });
  }

  player.premium = req.body.enabled === true;

  res.json({ player });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log("VersoGPT lancé sur le port " + PORT);
});
