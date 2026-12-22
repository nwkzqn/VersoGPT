
"use strict";

const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// CONFIGURATION
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use("/api/", rateLimit({
  windowMs: 60 * 1000,
  limit: 60
}));

// STOCKAGE TEMPORAIRE
// Attention : les données disparaissent au redémarrage.
const players = new Map();
const sessions = new Map();
const usedOrders = new Set();

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function getToken(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ")
    ? header.slice(7)
    : "";
}

function getPlayer(req) {
  const id = sessions.get(getToken(req));
  return id ? players.get(id) : null;
}

function requireLogin(req, res, next) {
  const player = getPlayer(req);

  if (!player) {
    return res.status(401).json({
      error: "Connexion requise."
    });
  }

  req.player = player;
  next();
}

function requireDev(req, res, next) {
  if (!req.player.dev) {
    return res.status(403).json({
      error: "Accès développeur interdit."
    });
  }

  next();
}

// -------------------------------------
// CONNEXION
// -------------------------------------

app.post("/api/login", (req, res) => {
  const nickname = String(
    req.body.nickname || req.body.name || ""
  ).trim();

  if (nickname.length < 2 || nickname.length > 24) {
    return res.status(400).json({
      error: "Le pseudo doit contenir entre 2 et 24 caractères."
    });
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
      nickname,
      dev: false,
      premium: false
    }
  });
});

// -------------------------------------
// MODE DÉVELOPPEUR
// -------------------------------------

app.post("/api/dev/command", requireLogin, (req, res) => {
  const secret = process.env.DEV_PASSWORD;
  const command = String(req.body.command || "");

  if (!secret || command !== secret) {
    return res.status(403).json({
      error: "Commande développeur incorrecte."
    });
  }

  req.player.dev = true;
  req.player.premium = true;

  res.json({
    success: true,
    player: {
      nickname: req.player.nickname,
      dev: true,
      premium: true
    }
  });
});

// -------------------------------------
// COMPTE
// -------------------------------------

app.get("/api/me", requireLogin, (req, res) => {
  res.json({
    player: {
      nickname: req.player.nickname,
      dev: req.player.dev,
      premium: req.player.premium
    }
  });
});

// -------------------------------------
// JOUEURS
// -------------------------------------

app.get(
  "/api/dev/players",
  requireLogin,
  requireDev,
  (req, res) => {
    res.json({
      players: [...players.values()].map(player => ({
        id: player.id,
        nickname: player.nickname,
        premium: player.premium,
        dev: player.dev
      }))
    });
  }
);

// -------------------------------------
// PREMIUM MANUEL
// -------------------------------------

app.post(
  "/api/dev/premium",
  requireLogin,
  requireDev,
  (req, res) => {
    const playerId = String(req.body.playerId || "");
    const target = players.get(playerId);

    if (!target || target.dev) {
      return res.status(404).json({
        error: "Joueur introuvable."
      });
    }

    target.premium = req.body.enabled === true;

    res.json({
      success: true,
      premium: target.premium
    });
  }
);

// -------------------------------------
// PAYPAL
// -------------------------------------

async function paypalAccessToken() {
  const client = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  const base = process.env.PAYPAL_BASE_URL ||
    "https://api-m.sandbox.paypal.com";

  if (!client || !secret) {
    throw new Error("PayPal n'est pas configuré.");
  }

  const credentials = Buffer
    .from(`${client}:${secret}`)
    .toString("base64");

  const response = await fetch(
    `${base}/v1/oauth2/token`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: "grant_type=client_credentials"
    }
  );

  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error("Authentification PayPal impossible.");
  }

  return {
    token: data.access_token,
    base
  };
}

app.post(
  "/api/paypal/create-order",
  requireLogin,
  async (req, res) => {
    try {
      if (req.player.dev || req.player.premium) {
        return res.status(400).json({
          error: "Premium est déjà actif."
        });
      }

      const { token, base } = await paypalAccessToken();

      const response = await fetch(
        `${base}/v2/checkout/orders`,
        {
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
              description: "VersoGPT Premium",
              amount: {
                currency_code: "EUR",
                value: "0.99"
              }
            }]
          })
        }
      );

      const order = await response.json();

      if (!response.ok || !order.id) {
        throw new Error("Création de commande impossible.");
      }

      res.json({ id: order.id });

    } catch (error) {
      console.error("PayPal create :", error.message);

      res.status(500).json({
        error: "Impossible de créer la commande PayPal."
      });
    }
  }
);

app.post(
  "/api/paypal/capture-order",
  requireLogin,
  async (req, res) => {
    try {
      const orderId = String(req.body.orderId || "");

      if (!orderId || usedOrders.has(orderId)) {
        return res.status(400).json({
          error: "Commande invalide ou déjà utilisée."
        });
      }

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

      if (!response.ok) {
        throw new Error("Capture PayPal impossible.");
      }

      const purchase = result.purchase_units?.[0];
      const capture = purchase?.payments?.captures?.[0];

      if (
        result.status !== "COMPLETED" ||
        purchase?.custom_id !== req.player.id ||
        capture?.status !== "COMPLETED" ||
        capture?.amount?.currency_code !== "EUR" ||
        capture?.amount?.value !== "0.99"
      ) {
        return res.status(400).json({
          error: "Paiement non confirmé."
        });
      }

      usedOrders.add(orderId);
      req.player.premium = true;

      res.json({
        success: true,
        premium: true
      });

    } catch (error) {
      console.error("PayPal capture :", error.message);

      res.status(500).json({
        error: "Impossible de confirmer le paiement."
      });
    }
  }
);

// -------------------------------------
// OPENAI - CHAT
// -------------------------------------

app.post("/api/chat", requireLogin, async (req, res) => {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.OPENAI_MODEL || "gpt-4o-mini";

    if (!apiKey) {
      return res.status(503).json({
        error: "OPENAI_API_KEY absente dans Render."
      });
    }

    const messages = Array.isArray(req.body.messages)
      ? req.body.messages
      : [];

    const validMessages = messages
      .filter(message =>
        message &&
        ["user", "assistant"].includes(message.role) &&
        typeof message.content === "string"
      )
      .slice(-20);

    if (!validMessages.length) {
      return res.status(400).json({
        error: "Message manquant."
      });
    }

    const response = await fetch(
      "https://api.openai.com/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content:
                "Tu es VersoGPT, un assistant intelligent, utile et précis. " +
                "Réponds en français lorsque l'utilisateur parle français. " +
                "Comprends le contexte et les fautes d'orthographe."
            },
            ...validMessages
          ],
          temperature: 0.7
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Erreur OpenAI :", data);

      return res.status(502).json({
        error: "Erreur OpenAI. Vérifie la clé API, le modèle et la facturation."
      });
    }

    const reply = data.choices?.[0]?.message?.content;

    if (!reply) {
      return res.status(502).json({
        error: "OpenAI n'a renvoyé aucune réponse."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("Erreur OpenAI :", error.message);

    res.status(500).json({
      error: "Impossible de contacter OpenAI."
    });
  }
});

// -------------------------------------
// DÉCONNEXION
// -------------------------------------

app.post("/api/logout", requireLogin, (req, res) => {
  const token = getToken(req);

  sessions.delete(token);
  players.delete(req.player.id);

  res.json({ success: true });
});

// -------------------------------------
// PAGE PRINCIPALE
// -------------------------------------

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// -------------------------------------
// DÉMARRAGE
// -------------------------------------

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
