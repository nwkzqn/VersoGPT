
require("dotenv").config();

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const path = require("path");
const fs = require("fs");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);

app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const CHAT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

const PREMIUM_PRICE = "0.99";
const PREMIUM_CURRENCY = "EUR";

const DATA_FILE = path.join(__dirname, "commands.json");
const clients = new Map();

let commands = [];

try {
  commands = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  if (!Array.isArray(commands)) commands = [];
} catch {
  commands = [];
}

function saveCommands() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(commands, null, 2));
}

function geminiUrl(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
}

function tokenPayload(req, cookie) {
  try {
    if (!process.env.SESSION_SECRET) return null;
    return jwt.verify(req.cookies[cookie] || "", process.env.SESSION_SECRET);
  } catch {
    return null;
  }
}

function isPremium(req) {
  return tokenPayload(req, "versogpt_premium")?.premium === true;
}

function isDev(req) {
  return tokenPayload(req, "versogpt_dev")?.dev === true;
}

function requireDev(req, res, next) {
  if (!isDev(req)) {
    return res.status(401).json({ error: "Accès développeur requis." });
  }
  next();
}

function cleanOldClients() {
  for (const [id, time] of clients) {
    if (Date.now() - time > 60000) clients.delete(id);
  }
}

async function callGemini(model, body) {
  if (!GEMINI_KEY) {
    throw new Error("GEMINI_API_KEY manquante sur Render.");
  }

  const response = await fetch(geminiUrl(model), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("Gemini API:", data);
    throw new Error(
      data.error?.message || "Erreur du service Gemini."
    );
  }

  return data;
}

// LIMITATION DES REQUÊTES
const imageLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false
});

// CONFIGURATION
app.get("/api/config", (req, res) => {
  res.json({
    paypalClientId: process.env.PAYPAL_CLIENT_ID || "",
    devAvailable: !!process.env.DEV_PASSWORD
  });
});

app.get("/api/me", (req, res) => {
  res.json({
    premium: isPremium(req),
    developer: isDev(req)
  });
});

// DÉVELOPPEUR
app.post("/api/dev/login", (req, res) => {
  if (!process.env.DEV_PASSWORD || !process.env.SESSION_SECRET) {
    return res.status(503).json({
      error: "Configuration développeur manquante sur Render."
    });
  }

  if (
    typeof req.body.password !== "string" ||
    req.body.password !== process.env.DEV_PASSWORD
  ) {
    return res.status(401).json({
      error: "Mot de passe développeur incorrect."
    });
  }

  const token = jwt.sign(
    { dev: true },
    process.env.SESSION_SECRET,
    { expiresIn: "12h" }
  );

  res.cookie("versogpt_dev", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 12 * 60 * 60 * 1000,
    path: "/"
  });

  res.json({ ok: true });
});

app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("versogpt_dev", { path: "/" });
  res.json({ ok: true });
});

app.post("/api/dev/heartbeat", (req, res) => {
  const id = String(req.body.id || "").slice(0, 80);

  if (id) clients.set(id, Date.now());

  cleanOldClients();

  res.json({ ok: true });
});

app.get("/api/dev/stats", requireDev, (req, res) => {
  cleanOldClients();

  res.json({
    online: clients.size,
    uptime: Math.floor(process.uptime()),
    model: CHAT_MODEL,
    imageModel: IMAGE_MODEL,
    commands
  });
});

app.post("/api/dev/commands", requireDev, (req, res) => {
  const { name, description, response } = req.body || {};

  const cleanName = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 32);

  if (!cleanName || !response || String(response).length > 3000) {
    return res.status(400).json({
      error: "Nom ou réponse invalide."
    });
  }

  if (commands.some(c => c.name === cleanName)) {
    return res.status(409).json({
      error: "Cette commande existe déjà."
    });
  }

  const item = {
    id: Date.now().toString(36),
    name: cleanName,
    description: String(description || "").slice(0, 120),
    response: String(response).slice(0, 3000)
  };

  commands.push(item);
  saveCommands();

  res.json({ command: item });
});

app.delete("/api/dev/commands/:id", requireDev, (req, res) => {
  commands = commands.filter(c => c.id !== req.params.id);
  saveCommands();
  res.json({ commands });
});

// PAYPAL
async function paypalAccessToken() {
  const id = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;

  if (!id || !secret) {
    throw new Error("PayPal n'est pas configuré.");
  }

  const base = process.env.PAYPAL_ENV === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";

  const response = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error("Authentification PayPal impossible.");
  }

  return { token: data.access_token, base };
}

app.post("/api/paypal/create-order", async (req, res) => {
  try {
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
          description: "VersoGPT Premium",
          amount: {
            currency_code: PREMIUM_CURRENCY,
            value: PREMIUM_PRICE
          }
        }]
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(502).json({
        error: "PayPal n'a pas pu créer le paiement."
      });
    }

    res.json({ id: data.id });

  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});

app.post("/api/paypal/capture-order", async (req, res) => {
  try {
    const id = String(req.body.orderID || "");

    if (!id || id.length > 100) {
      return res.status(400).json({ error: "Commande invalide." });
    }

    const { token, base } = await paypalAccessToken();

    const response = await fetch(
      `${base}/v2/checkout/orders/${encodeURIComponent(id)}/capture`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        }
      }
    );

    const data = await response.json();
    const capture = data.purchase_units?.[0]?.payments?.captures?.[0];

    if (
      !response.ok ||
      capture?.status !== "COMPLETED" ||
      capture.amount?.value !== PREMIUM_PRICE ||
      capture.amount?.currency_code !== PREMIUM_CURRENCY
    ) {
      return res.status(402).json({
        error: "Paiement non confirmé."
      });
    }

    if (!process.env.SESSION_SECRET) {
      return res.status(503).json({
        error: "Session sécurisée non configurée."
      });
    }

    const premiumToken = jwt.sign(
      { premium: true },
      process.env.SESSION_SECRET,
      { expiresIn: "30d" }
    );

    res.cookie("versogpt_premium", premiumToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60 * 1000,
      path: "/"
    });

    res.json({ premium: true });

  } catch (error) {
    res.status(502).json({
      error: error.message || "Impossible de confirmer le paiement."
    });
  }
});

// CHAT GEMINI
app.post("/api/chat", async (req, res) => {
  try {
    const messages = Array.isArray(req.body.messages)
      ? req.body.messages.slice(-16)
      : [];

    if (!messages.length) {
      return res.status(400).json({ error: "Écris un message." });
    }

    const last = messages[messages.length - 1];

    // COMMANDES PERSONNALISÉES
    if (last.role === "user") {
      const raw = String(last.text || "").trim();

      if (/^\/createcommande\b/i.test(raw)) {
        if (!isDev(req)) {
          return res.status(403).json({
            error: "Active le mode développeur pour créer une commande."
          });
        }

        const parts = raw
          .replace(/^\/createcommande\s*/i, "")
          .split("|")
          .map(x => x.trim());

        if (parts.length < 3 || !parts[0] || !parts[2]) {
          return res.json({
            reply: "Format : /createcommande nom | description | réponse"
          });
        }

        const name = parts[0]
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, "")
          .slice(0, 32);

        if (!name) {
          return res.json({ reply: "Choisis un nom valide." });
        }

        if (commands.some(c => c.name === name)) {
          return res.json({
            reply: "Cette commande existe déjà : /" + name
          });
        }

        commands.push({
          id: Date.now().toString(36),
          name,
          description: parts[1].slice(0, 120),
          response: parts.slice(2).join(" | ").slice(0, 3000)
        });

        saveCommands();

        return res.json({
          reply: "Commande /" + name + " créée !"
        });
      }

      const match = raw.match(/^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);

      if (match) {
        const command = commands.find(
          c => c.name === match[1].toLowerCase()
        );

        if (command) {
          return res.json({
            reply: command.response.replaceAll("{texte}", match[2] || "")
          });
        }
      }
    }

    const contents = messages.map(message => {
      const role = message.role === "assistant" ? "model" : "user";
      const parts = [];

      const text = String(message.text || "").slice(0, 6000);

      if (text) parts.push({ text });

      if (
        role === "user" &&
        typeof message.image === "string" &&
        message.image.startsWith("data:image/") &&
        message.image.length < 6_000_000
      ) {
        const match = message.image.match(
          /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/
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

      return { role, parts };
    });

    const result = await callGemini(CHAT_MODEL, {
      systemInstruction: {
        parts: [{
          text:
            "Tu es VersoGPT, un assistant IA utile, naturel et chaleureux. " +
            "Tu comprends le français familier, les abréviations, les fautes " +
            "et le langage SMS. Réponds clairement, naturellement et sans " +
            "faire de longues réponses inutiles. Adapte-toi au contexte."
        }]
      },
      contents,
      generationConfig: {
        temperature: 0.8,
        maxOutputTokens: 2048
      }
    });

    const parts = result.candidates?.[0]?.content?.parts || [];
    const reply = parts
      .filter(part => part.text)
      .map(part => part.text)
      .join("\n");

    res.json({
      reply: reply || "Je n'ai pas réussi à formuler une réponse."
    });

  } catch (error) {
    console.error("Chat error:", error);
    res.status(500).json({
      error: error.message || "La réponse IA a échoué."
    });
  }
});

// GÉNÉRATION D'IMAGES
async function generateImage(req, res) {
  try {
    const prompt = String(req.body.prompt || "").trim();

    if (!prompt || prompt.length > 2000) {
      return res.status(400).json({
        error: "Décris l'image souhaitée (maximum 2000 caractères)."
      });
    }

    const result = await callGemini(IMAGE_MODEL, {
      contents: [{
        role: "user",
        parts: [{
          text: "Generate an image based on this description: " + prompt
        }]
      }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"]
      }
    });

    const parts = result.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find(part => part.inlineData?.data);

    if (!imagePart) {
      return res.status(502).json({
        error: "Gemini n'a retourné aucune image."
      });
    }

    const mimeType = imagePart.inlineData.mimeType || "image/png";

    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
      return res.status(502).json({
        error: "Format d'image non pris en charge."
      });
    }

    res.json({
      image: `data:${mimeType};base64,${imagePart.inlineData.data}`
    });

  } catch (error) {
    console.error("Image error:", error);
    res.status(502).json({
      error: error.message || "La génération d'image a échoué."
    });
  }
}

// On garde les deux noms de route pour compatibilité.
app.post("/api/image", imageLimiter, generateImage);
app.post("/api/images", imageLimiter, generateImage);

// PAGE PRINCIPALE
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`VersoGPT prêt sur le port ${PORT}`);
});
