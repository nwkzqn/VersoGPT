const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use("/api/", rateLimit({
  windowMs: 60 * 1000,
  limit: 60
}));

// Démonstration : les données sont en mémoire.
// Il faudra ajouter une vraie base de données pour les conserver
// après un redémarrage de Render.
const players = new Map();
const sessions = new Map();

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function getPlayer(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  const id = sessions.get(token);
  return id ? players.get(id) : null;
}

function requireLogin(req, res, next) {
  const player = getPlayer(req);
  if (!player) return res.status(401).json({ error: "Connexion requise." });
  req.player = player;
  next();
}

function requireDev(req, res, next) {
  if (!req.player.dev) {
    return res.status(403).json({ error: "Accès développeur interdit." });
  }
  next();
}

app.post("/api/login", (req, res) => {
  const nickname = String(req.body.nickname || "").trim().slice(0, 24);

  if (nickname.length < 2) {
    return res.status(400).json({ error: "Pseudo trop court." });
  }

  const id = crypto.randomUUID();
  const player = {
    id,
    nickname,
    dev: false,
    premium: false,
    createdAt: Date.now()
  };

  players.set(id, player);
  const token = newToken();
  sessions.set(token, id);

  res.json({
    token,
    player: {
      nickname: player.nickname,
      dev: false,
      premium: false
    }
  });
});

app.post("/api/dev/login", (req, res) => {
  const password = process.env.DEV_PASSWORD;

  if (!password || req.body.password !== password) {
    return res.status(401).json({ error: "Mot de passe incorrect." });
  }

  const id = crypto.randomUUID();
  const player = {
    id,
    nickname: "Développeur",
    dev: true,
    premium: true,
    createdAt: Date.now()
  };

  players.set(id, player);
  const token = newToken();
  sessions.set(token, id);

  res.json({
    token,
    player: {
      nickname: player.nickname,
      dev: true,
      premium: true
    }
  });
});

app.get("/api/me", requireLogin, (req, res) => {
  res.json({
    player: {
      nickname: req.player.nickname,
      dev: req.player.dev,
      premium: req.player.premium
    }
  });
});

// Les listes sont réservées au développeur.
app.get("/api/dev/players", requireLogin, requireDev, (req, res) => {
  res.json({
    players: [...players.values()].map(p => ({
      id: p.id,
      nickname: p.nickname,
      premium: p.premium,
      dev: p.dev
    }))
  });
});

app.post("/api/dev/premium", requireLogin, requireDev, (req, res) => {
  const { playerId, enabled } = req.body;
  const target = players.get(playerId);

  if (!target) return res.status(404).json({ error: "Joueur introuvable." });
  if (target.dev) return res.status(400).json({ error: "Action impossible." });

  target.premium = enabled === true;
  res.json({ success: true, premium: target.premium });
});

// Configuration PayPal : identifiants exclusivement côté serveur.
async function paypalAccessToken() {
  const client = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  const base = process.env.PAYPAL_BASE_URL || "https://api-m.sandbox.paypal.com";

  if (!client || !secret) throw new Error("PayPal n'est pas configuré.");

  const credentials = Buffer.from(`${client}:${secret}`).toString("base64");
  const response = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  const data = await response.json();
  if (!response.ok) throw new Error("Authentification PayPal impossible.");

  return { token: data.access_token, base };
}

app.post("/api/paypal/create-order", requireLogin, async (req, res) => {
  try {
    if (req.player.dev || req.player.premium) {
      return res.status(400).json({ error: "Achat non nécessaire." });
    }

    const { token, base } = await paypalAccessToken();

    const response = await fetch(`${base}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: req.player.id,
          custom_id: req.player.id,
          description: "VersoGPT Premium - Offre de Noël",
          amount: {
            currency_code: "EUR",
            value: "0.99"
          }
        }]
      })
    });

    const order = await response.json();
    if (!response.ok) throw new Error("Création de commande PayPal impossible.");

    res.json({ id: order.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/paypal/capture-order", requireLogin, async (req, res) => {
  try {
    const orderId = String(req.body.orderId || "");
    if (!orderId) return res.status(400).json({ error: "Commande manquante." });

    const { token, base } = await paypalAccessToken();

    const response = await fetch(
      `${base}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        }
      }
    );

    const result = await response.json();
    if (!response.ok) throw new Error("Capture PayPal impossible.");

    const purchase = result.purchase_units?.[0];
    const capture = purchase?.payments?.captures?.[0];

    if (
      result.status !== "COMPLETED" ||
      purchase?.custom_id !== req.player.id ||
      capture?.status !== "COMPLETED" ||
      capture?.amount?.currency_code !== "EUR" ||
      capture?.amount?.value !== "0.99"
    ) {
      return res.status(400).json({ error: "Paiement non confirmé." });
    }

    req.player.premium = true;
    res.json({ success: true, premium: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Chat IA : API compatible OpenAI, configurée sur Render.
app.post("/api/chat", requireLogin, async (req, res) => {
  try {
    if (!process.env.AI_API_KEY || !process.env.AI_BASE_URL) {
      return res.status(503).json({ error: "IA non configurée sur le serveur." });
    }

    const messages = Array.isArray(req.body.messages)
      ? req.body.messages.slice(-20)
      : [];

    if (!messages.length) {
      return res.status(400).json({ error: "Message manquant." });
    }

    const response = await fetch(
      `${process.env.AI_BASE_URL.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.AI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: process.env.AI_CHAT_MODEL,
          messages,
          temperature: 0.7
        })
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(502).json({ error: "Le fournisseur IA a refusé la demande." });
    }

    res.json({ reply: data.choices?.[0]?.message?.content || "Aucune réponse." });
  } catch {
    res.status(500).json({ error: "Erreur de connexion à l'IA." });
  }
});

app.post("/api/logout", requireLogin, (req, res) => {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  sessions.delete(token);
  players.delete(req.player.id);
  res.json({ success: true });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
