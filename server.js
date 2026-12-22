// VersoGPT - server.js
// Version serveur avec statistiques joueurs, Premium et outils développeur.
// Dépendances utilisées : express, helmet, express-rate-limit, multer, openai.

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const OpenAI = require("openai");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });

const sessions = new Map();
const premiumPlayers = new Set();
const DEV_PASSWORD = process.env.DEV_PASSWORD || "";
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const SESSION_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW = 5 * 60 * 1000;

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const result = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > -1) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("hex");
}

function getPlayerId(req) {
  const cookies = parseCookies(req);
  const raw = cookies.versogpt_session;
  if (!raw) return null;
  const splitAt = raw.lastIndexOf(".");
  if (splitAt < 1) return null;
  const id = raw.slice(0, splitAt);
  const signature = raw.slice(splitAt + 1);
  if (sign(id) !== signature) return null;
  return id;
}

function ensurePlayer(req, res, next) {
  let id = getPlayerId(req);
  if (!id) {
    id = crypto.randomUUID();
    const value = `${id}.${sign(id)}`;
    res.cookie("versogpt_session", value, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: SESSION_MAX_AGE,
      path: "/"
    });
  }
  const previous = sessions.get(id) || {};
  sessions.set(id, { lastSeen: Date.now(), premium: premiumPlayers.has(id) || !!previous.premium });
  req.playerId = id;
  next();
}

function activePlayers() {
  const cutoff = Date.now() - ACTIVE_WINDOW;
  let count = 0;
  for (const data of sessions.values()) if (data.lastSeen >= cutoff) count++;
  return count;
}

function activePremiumPlayers() {
  const cutoff = Date.now() - ACTIVE_WINDOW;
  let count = 0;
  for (const data of sessions.values()) {
    if (data.lastSeen >= cutoff && (data.premium || premiumPlayers.has(data.id))) count++;
  }
  return count;
}

function requireDev(req, res, next) {
  if (!req.cookiesDev) req.cookiesDev = parseCookies(req).versogpt_dev;
  const expected = sign(`dev:${DEV_PASSWORD}`);
  if (!DEV_PASSWORD || req.cookiesDev !== expected) {
    return res.status(401).json({ error: "Accès développeur refusé." });
  }
  next();
}

app.use(ensurePlayer);

// Commandes de base utilisables par l'interface via /api/commands.
const commands = [
  { command: "/joueur", description: "Affiche le nombre de joueurs actifs." },
  { command: "/premium", description: "Affiche le nombre de joueurs Premium actifs." },
  { command: "/dev", description: "Affiche les statistiques développeur (accès développeur requis)." }
];

app.get("/api/commands", (req, res) => res.json({ commands }));

app.get("/api/stats", (req, res) => {
  res.json({ players: activePlayers(), premium: activePremiumPlayers() });
});

app.get("/api/premium/status", (req, res) => {
  res.json({ premium: premiumPlayers.has(req.playerId) });
});

app.post("/api/dev/login", (req, res) => {
  const password = String(req.body?.password || "");
  if (!DEV_PASSWORD || password !== DEV_PASSWORD) {
    return res.status(401).json({ error: "Mot de passe incorrect." });
  }
  res.cookie("versogpt_dev", sign(`dev:${DEV_PASSWORD}`), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 12 * 60 * 60 * 1000,
    path: "/"
  });
  res.json({ success: true });
});

app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("versogpt_dev", { path: "/" });
  res.json({ success: true });
});

app.get("/api/dev/stats", requireDev, (req, res) => {
  res.json({
    players: activePlayers(),
    premium: activePremiumPlayers(),
    totalSessions: sessions.size
  });
});

app.get("/api/dev/sessions", requireDev, (req, res) => {
  const cutoff = Date.now() - ACTIVE_WINDOW;
  const players = [];
  for (const [id, data] of sessions.entries()) {
    if (data.lastSeen >= cutoff) {
      players.push({ id: id.slice(0, 8), premium: !!data.premium, lastSeen: data.lastSeen });
    }
  }
  res.json({ players });
});

app.post("/api/dev/premium", requireDev, (req, res) => {
  const playerId = String(req.body?.playerId || "");
  const enabled = req.body?.enabled !== false;
  const sessionEntry = sessions.get(playerId);
  if (!sessionEntry) return res.status(404).json({ error: "Joueur introuvable." });
  sessionEntry.premium = enabled;
  sessions.set(playerId, sessionEntry);
  if (enabled) premiumPlayers.add(playerId);
  else premiumPlayers.delete(playerId);
  res.json({ success: true, premium: enabled });
});

// Ces commandes peuvent aussi être traitées côté interface.
app.post("/api/command", (req, res) => {
  const command = String(req.body?.command || "").trim().toLowerCase();
  if (command === "/joueur") return res.json({ reply: `Joueurs actifs : ${activePlayers()}` });
  if (command === "/premium") return res.json({ reply: `Joueurs Premium actifs : ${activePremiumPlayers()}` });
  if (command === "/dev") {
    const cookies = parseCookies(req);
    if (!DEV_PASSWORD || cookies.versogpt_dev !== sign(`dev:${DEV_PASSWORD}`)) {
      return res.status(401).json({ error: "Active d'abord le mode développeur." });
    }
    return res.json({ reply: `Stats développeur — joueurs : ${activePlayers()} ; Premium : ${activePremiumPlayers()} ; sessions : ${sessions.size}` });
  }
  res.status(404).json({ error: "Commande inconnue." });
});

app.post("/api/chat", chatLimiter, upload.none(), async (req, res) => {
  try {
    const message = String(req.body?.message || req.body?.prompt || "").trim();
    if (!message) return res.status(400).json({ error: "Message vide." });

    const command = message.toLowerCase();
    if (command === "/joueur") return res.json({ reply: `Joueurs actifs : ${activePlayers()}` });
    if (command === "/premium") return res.json({ reply: `Joueurs Premium actifs : ${activePremiumPlayers()}` });
    if (command === "/dev") {
      const cookies = parseCookies(req);
      if (!DEV_PASSWORD || cookies.versogpt_dev !== sign(`dev:${DEV_PASSWORD}`)) {
        return res.status(401).json({ error: "Active d'abord le mode développeur." });
      }
      return res.json({ reply: `Stats développeur — joueurs : ${activePlayers()} ; Premium : ${activePremiumPlayers()} ; sessions : ${sessions.size}` });
    }

    if (!openai) {
      return res.status(503).json({
        error: "OPENAI_API_KEY manquante. Ajoute une clé API dans les variables d'environnement Render pour activer les réponses IA."
      });
    }

    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "Tu es VersoGPT, un assistant utile, clair et respectueux." },
        { role: "user", content: message }
      ]
    });
    const reply = completion.choices?.[0]?.message?.content || "Je n'ai pas pu générer de réponse.";
    res.json({ reply });
  } catch (error) {
    console.error("Erreur /api/chat :", error);
    res.status(500).json({ error: "Une erreur est survenue pendant la réponse." });
  }
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`VersoGPT lancé sur le port ${PORT}`));
