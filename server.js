// VersoGPT - serveur avec réponses locales gratuites (sans clé API).
// Les réponses sont basées sur des règles simples : ce n'est pas un modèle d'IA générative.

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

const sessions = new Map();
const premiumPlayers = new Set();
const DEV_PASSWORD = process.env.DEV_PASSWORD || "";
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const SESSION_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW = 5 * 60 * 1000;

function parseCookies(req) {
  const result = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > -1) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}
function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("hex");
}
function getPlayerId(req) {
  const raw = parseCookies(req).versogpt_session;
  if (!raw) return null;
  const index = raw.lastIndexOf(".");
  if (index < 1) return null;
  const id = raw.slice(0, index);
  return sign(id) === raw.slice(index + 1) ? id : null;
}
function ensurePlayer(req, res, next) {
  let id = getPlayerId(req);
  if (!id) {
    id = crypto.randomUUID();
    res.cookie("versogpt_session", `${id}.${sign(id)}`, {
      httpOnly: true, secure: process.env.NODE_ENV === "production",
      sameSite: "lax", maxAge: SESSION_MAX_AGE, path: "/"
    });
  }
  const old = sessions.get(id) || {};
  sessions.set(id, { lastSeen: Date.now(), premium: !!old.premium });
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
  for (const data of sessions.values()) if (data.lastSeen >= cutoff && data.premium) count++;
  return count;
}
function isDev(req) {
  const cookie = parseCookies(req).versogpt_dev;
  return !!DEV_PASSWORD && cookie === sign(`dev:${DEV_PASSWORD}`);
}
function requireDev(req, res, next) {
  if (!isDev(req)) return res.status(401).json({ error: "Accès développeur refusé. Connecte-toi au mode développeur." });
  next();
}

// Petit moteur local : aucune clé API et aucun appel payant.
function localReply(message) {
  const text = message.trim();
  const lower = text.toLocaleLowerCase("fr");

  if (/^(salut|bonjour|bonsoir|coucou|hello|yo)\b/.test(lower)) {
    return "Salut ! 👋 Je suis VersoGPT. Comment puis-je t'aider ?";
  }
  if (/\b(qui es-tu|tu es qui|ton nom|présente[- ]toi)\b/.test(lower)) {
    return "Je suis VersoGPT, un assistant intégré à ce site. Pour le moment, je fonctionne avec un petit moteur local gratuit : je reconnais quelques types de questions, mais je ne peux pas encore répondre à tout comme un grand modèle d'IA.";
  }
  if (/\b(aide|commandes|que peux-tu faire|que sais-tu faire)\b/.test(lower)) {
    return "Je peux répondre à quelques salutations et questions simples. Commandes disponibles : /help, /joueur, /premium et /dev (mode développeur requis).";
  }
  if (/\b(merci|thanks)\b/.test(lower)) {
    return "Avec plaisir ! 😊";
  }
  if (/\b(heure|date|quel jour)\b/.test(lower)) {
    return "Je ne peux pas consulter l'heure ou la date en direct pour le moment. Regarde l'horloge de ton appareil.";
  }
  if (/\b(météo|temps qu'il fait)\b/.test(lower)) {
    return "Je n'ai pas accès à la météo en direct. Consulte une application météo pour ta ville.";
  }
  if (/\b(versogpt|projet)\b/.test(lower)) {
    return "VersoGPT est ton projet d'assistant en ligne. Cette version utilise des réponses locales gratuites, sans clé API.";
  }
  if (/^[0-9\s()+\-*/.,]+$/.test(text) && /[+\-*/]/.test(text)) {
    try {
      // Calcul limité aux caractères mathématiques autorisés.
      const normalized = text.replace(/,/g, ".");
      if (/^[0-9\s()+\-*/.]+$/.test(normalized)) {
        const result = Function(`"use strict"; return (${normalized});`)();
        if (Number.isFinite(result)) return `Résultat : ${result}`;
      }
    } catch {}
  }
  return "Je suis encore en version locale simple, donc je ne sais pas répondre à toutes les questions. Essaie de reformuler ou demande-moi quelque chose de simple. Pour avoir de vraies réponses génératives, il faudra connecter un modèle d'IA.";
}

const commands = [
  { command: "/help", description: "Affiche les commandes disponibles." },
  { command: "/clear", description: "Efface la conversation à l'écran." },
  { command: "/joueur", description: "Affiche le nombre de joueurs actifs." },
  { command: "/premium", description: "Affiche le nombre de joueurs Premium actifs." },
  { command: "/dev", description: "Affiche les statistiques développeur (connexion développeur requise)." }
];

app.use(ensurePlayer);

app.get("/api/commands", (req, res) => res.json({ commands }));
app.get("/api/stats", (req, res) => res.json({ players: activePlayers(), premium: activePremiumPlayers() }));
app.get("/api/premium/status", (req, res) => res.json({ premium: !!sessions.get(req.playerId)?.premium }));

app.post("/api/dev/login", (req, res) => {
  const password = String(req.body?.password || "");
  if (!DEV_PASSWORD || password !== DEV_PASSWORD) return res.status(401).json({ error: "Mot de passe incorrect." });
  res.cookie("versogpt_dev", sign(`dev:${DEV_PASSWORD}`), {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", maxAge: 12 * 60 * 60 * 1000, path: "/"
  });
  res.json({ success: true });
});
app.post("/api/dev/logout", (req, res) => {
  res.clearCookie("versogpt_dev", { path: "/" });
  res.json({ success: true });
});
app.get("/api/dev/stats", requireDev, (req, res) => {
  res.json({ players: activePlayers(), premium: activePremiumPlayers(), totalSessions: sessions.size });
});
app.get("/api/dev/sessions", requireDev, (req, res) => {
  const cutoff = Date.now() - ACTIVE_WINDOW;
  const players = [];
  for (const [id, data] of sessions.entries()) {
    if (data.lastSeen >= cutoff) players.push({ id: id.slice(0, 8), premium: !!data.premium, lastSeen: data.lastSeen });
  }
  res.json({ players });
});
app.post("/api/dev/premium", requireDev, (req, res) => {
  const playerId = String(req.body?.playerId || "");
  const enabled = req.body?.enabled !== false;
  const player = sessions.get(playerId);
  if (!player) return res.status(404).json({ error: "Joueur introuvable." });
  player.premium = enabled;
  sessions.set(playerId, player);
  res.json({ success: true, premium: enabled });
});

app.post("/api/command", (req, res) => {
  const command = String(req.body?.command || "").trim().toLowerCase();
  if (command === "/joueur") return res.json({ reply: `Joueurs actifs : ${activePlayers()}` });
  if (command === "/premium") return res.json({ reply: `Joueurs Premium actifs : ${activePremiumPlayers()}` });
  if (command === "/dev") {
    if (!isDev(req)) return res.status(401).json({ error: "Active d'abord le mode développeur." });
    return res.json({ reply: `Stats développeur — joueurs : ${activePlayers()} ; Premium : ${activePremiumPlayers()} ; sessions : ${sessions.size}` });
  }
  return res.status(404).json({ error: "Commande inconnue." });
});

app.post("/api/chat", chatLimiter, upload.none(), (req, res) => {
  const message = String(req.body?.message || req.body?.prompt || "").trim();
  if (!message) return res.status(400).json({ error: "Écris un message avant d'envoyer." });

  const command = message.toLowerCase();
  if (command === "/joueur") return res.json({ reply: `Joueurs actifs : ${activePlayers()}` });
  if (command === "/premium") return res.json({ reply: `Joueurs Premium actifs : ${activePremiumPlayers()}` });
  if (command === "/dev") {
    if (!isDev(req)) return res.status(401).json({ error: "Active d'abord le mode développeur." });
    return res.json({ reply: `Stats développeur — joueurs : ${activePlayers()} ; Premium : ${activePremiumPlayers()} ; sessions : ${sessions.size}` });
  }
  if (command === "/help") return res.json({ reply: commands.map(c => `${c.command} — ${c.description}`).join("\n") });

  return res.json({ reply: localReply(message) });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`VersoGPT lancé sur le port ${PORT} (mode local gratuit)`));
