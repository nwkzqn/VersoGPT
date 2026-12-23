/* =========================================================
   VERSOGPT V1.3
   Serveur Express + SQLite + Gemini + Socket.IO
========================================================= */

require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const Database = require("better-sqlite3");
const { Server } = require("socket.io");

/* =========================================================
   CONFIGURATION
========================================================= */

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || "development";

const SESSION_SECRET = process.env.SESSION_SECRET || "";
const DEV_PASSWORD = process.env.DEV_PASSWORD || "";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

if (SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET doit contenir au moins 32 caractères.");
  process.exit(1);
}

/* =========================================================
   SQLITE
========================================================= */

// Render : configure DB_PATH=/var/data/versogpt.db
// Sans DB_PATH, la base sera dans ./data/versogpt.db.

const DB_PATH = process.env.DB_PATH ||
  path.join(__dirname, "data", "versogpt.db");

// CORRECTION RENDER : créer le dossier avant SQLite.
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    display_name TEXT,
    bio TEXT DEFAULT '',
    avatar TEXT DEFAULT '',
    banned INTEGER NOT NULL DEFAULT 0,
    muted_until INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS badges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    badge TEXT NOT NULL,
    UNIQUE(user_id, badge),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT 'Nouvelle discussion',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id)
      ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS community_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

// Compatibilité avec les anciennes bases.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn("users", "display_name", "TEXT");
ensureColumn("users", "bio", "TEXT DEFAULT ''");
ensureColumn("users", "avatar", "TEXT DEFAULT ''");
ensureColumn("users", "banned", "INTEGER DEFAULT 0");
ensureColumn("users", "muted_until", "INTEGER DEFAULT 0");

/* =========================================================
   EXPRESS
========================================================= */

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use(express.static(path.join(__dirname, "public")));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api", apiLimiter);

/* =========================================================
   AUTHENTIFICATION
========================================================= */

const COOKIE_NAME = "versogpt_session";

function createToken(user) {
  return jwt.sign(
    { id: user.id },
    SESSION_SECRET,
    { expiresIn: "7d" }
  );
}

function setSessionCookie(res, user) {
  res.cookie(COOKIE_NAME, createToken(user), {
    httpOnly: true,
    secure: NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });
}

function getBadges(userId) {
  return db.prepare(
    "SELECT badge FROM badges WHERE user_id = ?"
  ).all(userId).map((item) => item.badge);
}

function publicUser(user) {
  if (!user) return null;

  const roleNames = {
    member: "Membre",
    premium: "Premium",
    moderator: "Modérateur",
    developer: "Développeur"
  };

  const badges = getBadges(user.id);

  if (!badges.includes("member") && user.role === "member") {
    badges.push("member");
  }

  if (user.role === "premium" && !badges.includes("premium")) {
    badges.push("premium");
  }

  if (user.role === "developer" && !badges.includes("developer")) {
    badges.push("developer");
  }

  if (user.role === "moderator" && !badges.includes("moderator")) {
    badges.push("moderator");
  }

  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    bio: user.bio || "",
    avatar: user.avatar || "",
    role: user.role,
    roleLabel: roleNames[user.role] || "Membre",
    badges,
    createdAt: user.created_at
  };
}

function requireAuth(req, res, next) {
  try {
    const token = req.cookies[COOKIE_NAME];

    if (!token) {
      return res.status(401).json({ error: "Connexion requise." });
    }

    const decoded = jwt.verify(token, SESSION_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user) {
      clearSessionCookie(res);
      return res.status(401).json({ error: "Session invalide." });
    }

    if (user.banned) {
      clearSessionCookie(res);
      return res.status(403).json({ error: "Ce compte est suspendu." });
    }

    req.user = user;
    next();
  } catch {
    clearSessionCookie(res);
    return res.status(401).json({ error: "Session expirée." });
  }
}

function requireDeveloper(req, res, next) {
  if (!req.user || req.user.role !== "developer") {
    return res.status(403).json({
      error: "Accès développeur réservé."
    });
  }

  next();
}

/* =========================================================
   OUTILS
========================================================= */

function cleanText(value, maxLength = 2000) {
  return String(value || "").trim().slice(0, maxLength);
}

function findUser(username) {
  return db.prepare(
    "SELECT * FROM users WHERE username = ? COLLATE NOCASE"
  ).get(username);
}

function getOnlineCount() {
  return onlineUsers.size;
}

function isMuted(user) {
  return Number(user.muted_until || 0) > Date.now();
}

/* =========================================================
   UTILISATEURS
========================================================= */

app.post("/api/register", async (req, res) => {
  try {
    const username = cleanText(req.body.username, 20);
    const password = String(req.body.password || "");

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({
        error: "Pseudo invalide : 3 à 20 caractères, lettres, chiffres et _."
      });
    }

    if (password.length < 10 || password.length > 200) {
      return res.status(400).json({
        error: "Le mot de passe doit contenir entre 10 et 200 caractères."
      });
    }

    if (findUser(username)) {
      return res.status(409).json({
        error: "Ce pseudo est déjà utilisé."
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const result = db.prepare(`
      INSERT INTO users (username, password, display_name)
      VALUES (?, ?, ?)
    `).run(username, hashedPassword, username);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(result.lastInsertRowid);

    db.prepare(`
      INSERT OR IGNORE INTO badges (user_id, badge)
      VALUES (?, 'member')
    `).run(user.id);

    setSessionCookie(res, user);

    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    console.error("Register:", error);
    res.status(500).json({ error: "Erreur lors de l'inscription." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const username = cleanText(req.body.username, 20);
    const password = String(req.body.password || "");

    const user = findUser(username);

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: "Pseudo ou mot de passe incorrect."
      });
    }

    if (user.banned) {
      return res.status(403).json({
        error: "Ce compte est suspendu."
      });
    }

    setSessionCookie(res, user);
    res.json({ user: publicUser(user) });
  } catch (error) {
    console.error("Login:", error);
    res.status(500).json({ error: "Erreur de connexion." });
  }
});

app.post("/api/logout", (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/* =========================================================
   PROFIL
========================================================= */

app.patch("/api/profile", requireAuth, (req, res) => {
  const displayName = cleanText(req.body.displayName, 30);
  const bio = cleanText(req.body.bio, 180);
  const avatar = cleanText(req.body.avatar, 500);

  if (avatar && !/^https:\/\/.+/i.test(avatar)) {
    return res.status(400).json({
      error: "L'avatar doit être une URL HTTPS."
    });
  }

  db.prepare(`
    UPDATE users
    SET display_name = ?, bio = ?, avatar = ?
    WHERE id = ?
  `).run(
    displayName || req.user.username,
    bio,
    avatar,
    req.user.id
  );

  const updated = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  res.json({ user: publicUser(updated) });
});

/* =========================================================
   CONVERSATIONS
========================================================= */

app.get("/api/conversations", requireAuth, (req, res) => {
  const conversations = db.prepare(`
    SELECT id, title, created_at AS createdAt
    FROM conversations
    WHERE user_id = ?
    ORDER BY id DESC
  `).all(req.user.id);

  res.json({ conversations });
});

app.post("/api/conversations", requireAuth, (req, res) => {
  const title = cleanText(req.body.title, 80) || "Nouvelle discussion";

  const result = db.prepare(`
    INSERT INTO conversations (user_id, title)
    VALUES (?, ?)
  `).run(req.user.id, title);

  const conversation = db.prepare(`
    SELECT id, title, created_at AS createdAt
    FROM conversations WHERE id = ?
  `).get(result.lastInsertRowid);

  res.status(201).json({ conversation });
});

app.get("/api/conversations/:id", requireAuth, (req, res) => {
  const id = Number(req.params.id);

  const conversation = db.prepare(`
    SELECT id, title, created_at AS createdAt
    FROM conversations
    WHERE id = ? AND user_id = ?
  `).get(id, req.user.id);

  if (!conversation) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  const messages = db.prepare(`
    SELECT id, role, content, created_at AS createdAt
    FROM messages
    WHERE conversation_id = ?
    ORDER BY id ASC
  `).all(id);

  res.json({ conversation, messages });
});

app.delete("/api/conversations/:id", requireAuth, (req, res) => {
  const result = db.prepare(`
    DELETE FROM conversations
    WHERE id = ? AND user_id = ?
  `).run(Number(req.params.id), req.user.id);

  if (!result.changes) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  res.json({ ok: true });
});

/* =========================================================
   GEMINI
========================================================= */

const SYSTEM_PROMPT = `
Tu es VersoGPT, un assistant IA francophone.

Tu réponds naturellement, clairement et avec précision.
Tu comprends le français courant, les abréviations,
les fautes de frappe et les messages courts.

Tu peux utiliser un humour léger quand le contexte s'y prête.
Tu ne prétends jamais avoir réalisé une action que tu n'as pas faite.
Tu reconnais clairement tes limites.
Tu ne prétends pas générer une image si aucun outil d'image
n'est réellement disponible.
Tu aides à programmer, apprendre, créer et résoudre des problèmes.
Tu adaptes la longueur de ta réponse à la demande.
`;

async function askGemini(history, message) {
  if (!GEMINI_API_KEY) {
    throw new Error("La clé GEMINI_API_KEY n'est pas configurée sur Render.");
  }

  const endpoint =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(GEMINI_MODEL)}:generateContent`;

  const contents = history.map((item) => ({
    role: item.role === "assistant" ? "model" : "user",
    parts: [{ text: item.content }]
  }));

  contents.push({
    role: "user",
    parts: [{ text: message }]
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);

  try {
    const response = await fetch(
      `${endpoint}?key=${encodeURIComponent(GEMINI_API_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: SYSTEM_PROMPT }]
          },
          contents,
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 4096
          }
        }),
        signal: controller.signal
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API:", data);
      throw new Error(
        data.error?.message || "Erreur du service Gemini."
      );
    }

    const reply = data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("")
      .trim();

    if (!reply) {
      throw new Error("Gemini n'a pas renvoyé de réponse.");
    }

    return reply;
  } finally {
    clearTimeout(timeout);
  }
}

app.post("/api/chat", requireAuth, async (req, res) => {
  try {
    const message = cleanText(req.body.message, 12000);

    if (!message) {
      return res.status(400).json({ error: "Message vide." });
    }

    let conversationId = Number(req.body.conversationId);

    let conversation = conversationId
      ? db.prepare(`
          SELECT * FROM conversations
          WHERE id = ? AND user_id = ?
        `).get(conversationId, req.user.id)
      : null;

    if (!conversation) {
      const title = message.slice(0, 60);

      const result = db.prepare(`
        INSERT INTO conversations (user_id, title)
        VALUES (?, ?)
      `).run(req.user.id, title);

      conversationId = Number(result.lastInsertRowid);
    }

    const history = db.prepare(`
      SELECT role, content
      FROM messages
      WHERE conversation_id = ?
      ORDER BY id DESC
      LIMIT 20
    `).all(conversationId).reverse();

    const reply = await askGemini(history, message);

    const saveMessage = db.prepare(`
      INSERT INTO messages (conversation_id, role, content)
      VALUES (?, ?, ?)
    `);

    const saveBoth = db.transaction(() => {
      saveMessage.run(conversationId, "user", message);
      saveMessage.run(conversationId, "assistant", reply);
    });

    saveBoth();

    res.json({
      reply,
      conversationId
    });
  } catch (error) {
    console.error("Chat:", error);

    res.status(500).json({
      error: error.name === "AbortError"
        ? "VersoGPT met trop de temps à répondre."
        : error.message || "Erreur pendant la réponse."
    });
  }
});

/* =========================================================
   COMMUNAUTÉ
========================================================= */

const onlineUsers = new Map();

function formatCommunityMessage(row) {
  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(row.user_id);

  if (!user) return null;

  return {
    id: row.id,
    content: row.content,
    createdAt: row.created_at,
    user: publicUser(user)
  };
}

app.get("/api/community/messages", requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM community_messages
    ORDER BY id DESC
    LIMIT 100
  `).all().reverse();

  res.json({
    messages: rows.map(formatCommunityMessage).filter(Boolean)
  });
});

app.post("/api/community/messages", requireAuth, (req, res) => {
  if (isMuted(req.user)) {
    return res.status(403).json({
      error: "Tu es temporairement muet."
    });
  }

  const content = cleanText(req.body.content, 2000);

  if (!content) {
    return res.status(400).json({ error: "Message vide." });
  }

  const result = db.prepare(`
    INSERT INTO community_messages (user_id, content)
    VALUES (?, ?)
  `).run(req.user.id, content);

  const row = db.prepare(
    "SELECT * FROM community_messages WHERE id = ?"
  ).get(result.lastInsertRowid);

  const message = formatCommunityMessage(row);

  io.emit("community:message", message);

  res.status(201).json({ message });
});

/* =========================================================
   SOCKET.IO
========================================================= */

io.use((socket, next) => {
  try {
    const cookieHeader = socket.handshake.headers.cookie || "";
    const tokenPart = cookieHeader
      .split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith(COOKIE_NAME + "="));

    if (!tokenPart) return next(new Error("Non connecté."));

    const token = decodeURIComponent(
      tokenPart.slice(COOKIE_NAME.length + 1)
    );

    const decoded = jwt.verify(token, SESSION_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ? AND banned = 0"
    ).get(decoded.id);

    if (!user) return next(new Error("Compte indisponible."));

    socket.user = user;
    next();
  } catch {
    next(new Error("Session invalide."));
  }
});

io.on("connection", (socket) => {
  onlineUsers.set(socket.user.id, socket.id);

  io.emit("community:online", getOnlineCount());

  socket.on("disconnect", () => {
    if (onlineUsers.get(socket.user.id) === socket.id) {
      onlineUsers.delete(socket.user.id);
    }

    io.emit("community:online", getOnlineCount());
  });
});

/* =========================================================
   ACCÈS DÉVELOPPEUR
========================================================= */

app.post("/api/dev/login", requireAuth, async (req, res) => {
  if (!DEV_PASSWORD) {
    return res.status(503).json({
      error: "DEV_PASSWORD n'est pas configuré sur Render."
    });
  }

  const supplied = String(req.body.password || "");

  const a = Buffer.from(supplied);
  const b = Buffer.from(DEV_PASSWORD);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({
      error: "Mot de passe développeur incorrect."
    });
  }

  db.prepare(`
    UPDATE users SET role = 'developer' WHERE id = ?
  `).run(req.user.id);

  db.prepare(`
    INSERT OR IGNORE INTO badges (user_id, badge)
    VALUES (?, 'developer')
  `).run(req.user.id);

  const updated = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  res.json({
    ok: true,
    user: publicUser(updated)
  });
});

app.get(
  "/api/dev/stats",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const stats = {
      users: db.prepare("SELECT COUNT(*) AS n FROM users").get().n,
      messages: db.prepare("SELECT COUNT(*) AS n FROM messages").get().n,
      conversations: db.prepare(
        "SELECT COUNT(*) AS n FROM conversations"
      ).get().n,
      online: getOnlineCount()
    };

    res.json({ stats });
  }
);

app.get(
  "/api/dev/users",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const users = db.prepare(`
      SELECT * FROM users ORDER BY id DESC LIMIT 500
    `).all().map(publicUser);

    res.json({ users });
  }
);

app.patch(
  "/api/dev/users/:id/role",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const id = Number(req.params.id);
    const role = cleanText(req.body.role, 20);

    const allowed = ["member", "premium", "moderator", "developer"];

    if (!allowed.includes(role)) {
      return res.status(400).json({ error: "Rôle invalide." });
    }

    const target = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    if (!target) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    if (target.role === "developer" && req.user.id !== target.id) {
      return res.status(403).json({
        error: "Modification du rôle développeur non autorisée."
      });
    }

    db.prepare("UPDATE users SET role = ? WHERE id = ?")
      .run(role, id);

    const badgeForRole = {
      member: "member",
      premium: "premium",
      moderator: "moderator",
      developer: "developer"
    };

    if (role !== "member") {
      db.prepare(`
        INSERT OR IGNORE INTO badges (user_id, badge)
        VALUES (?, ?)
      `).run(id, badgeForRole[role]);
    }

    const updated = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    res.json({ user: publicUser(updated) });
  }
);

app.patch(
  "/api/dev/users/:id/badges",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const id = Number(req.params.id);
    const badge = cleanText(req.body.badge, 30);
    const action = cleanText(req.body.action, 10);

    const allowed = [
      "member",
      "premium",
      "developer",
      "moderator",
      "verified",
      "early"
    ];

    if (!allowed.includes(badge)) {
      return res.status(400).json({ error: "Badge invalide." });
    }

    if (!["add", "remove"].includes(action)) {
      return res.status(400).json({ error: "Action invalide." });
    }

    const target = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    if (!target) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    if (action === "add") {
      db.prepare(`
        INSERT OR IGNORE INTO badges (user_id, badge)
        VALUES (?, ?)
      `).run(id, badge);
    } else {
      db.prepare(`
        DELETE FROM badges WHERE user_id = ? AND badge = ?
      `).run(id, badge);
    }

    res.json({
      user: publicUser(
        db.prepare("SELECT * FROM users WHERE id = ?").get(id)
      )
    });
  }
);

/* =========================================================
   COMMANDES DÉVELOPPEUR
========================================================= */

function runDevCommand(command, actor) {
  const parts = cleanText(command, 500).trim().split(/\s+/);
  const action = (parts.shift() || "").toLowerCase();
  const username = parts.shift();
  const rest = parts.join(" ");

  switch (action) {
    case "/help":
      return [
        "Commandes disponibles :",
        "/stats",
        "/online",
        "/temps",
        "/joueur pseudo",
        "/premium pseudo",
        "/unpremium pseudo",
        "/ban pseudo raison",
        "/unban pseudo",
        "/mute pseudo minutes",
        "/unmute pseudo",
        "/role pseudo membre|premium|moderator|developer",
        "/badge pseudo badge",
        "/unbadge pseudo badge",
        "/announce message",
        "/clear"
      ].join("\n");

    case "/stats":
      return JSON.stringify({
        users: db.prepare("SELECT COUNT(*) AS n FROM users").get().n,
        messages: db.prepare("SELECT COUNT(*) AS n FROM messages").get().n,
        conversations: db.prepare(
          "SELECT COUNT(*) AS n FROM conversations"
        ).get().n,
        online: getOnlineCount()
      });

    case "/online":
      return `Utilisateurs en ligne : ${getOnlineCount()}`;

    case "/temps":
      return `Serveur actif depuis ${Math.floor(process.uptime())} secondes.`;

    case "/joueur": {
      if (!username) return "Utilisation : /joueur pseudo";

      const user = findUser(username);
      if (!user) return "Utilisateur introuvable.";

      return JSON.stringify(publicUser(user));
    }

    case "/premium":
    case "/unpremium":
    case "/ban":
    case "/unban":
    case "/mute":
    case "/unmute":
    case "/role":
    case "/badge":
    case "/unbadge": {
      if (!username) return `Utilisation : ${action} pseudo`;

      const user = findUser(username);
      if (!user) return "Utilisateur introuvable.";

      if (user.id === actor.id && action === "/ban") {
        return "Tu ne peux pas bannir ton propre compte.";
      }

      if (user.role === "developer" && user.id !== actor.id) {
        return "Modification d'un autre développeur interdite.";
      }

      if (action === "/premium" || action === "/unpremium") {
        const role = action === "/premium" ? "premium" : "member";

        db.prepare("UPDATE users SET role = ? WHERE id = ?")
          .run(role, user.id);

        if (role === "premium") {
          db.prepare(`
            INSERT OR IGNORE INTO badges (user_id, badge)
            VALUES (?, 'premium')
          `).run(user.id);
        } else {
          db.prepare(`
            DELETE FROM badges WHERE user_id = ? AND badge = 'premium'
          `).run(user.id);
        }

        return `${username} : rôle ${role}.`;
      }

      if (action === "/ban") {
        db.prepare("UPDATE users SET banned = 1 WHERE id = ?")
          .run(user.id);
        return `${username} a été banni. ${rest}`;
      }

      if (action === "/unban") {
        db.prepare("UPDATE users SET banned = 0 WHERE id = ?")
          .run(user.id);
        return `${username} a été débanni.`;
      }

      if (action === "/mute") {
        const minutes = Math.min(
          Math.max(Number(parts.shift()) || 10, 1),
          10080
        );

        db.prepare(`
          UPDATE users SET muted_until = ? WHERE id = ?
        `).run(Date.now() + minutes * 60000, user.id);

        return `${username} est muet pendant ${minutes} minutes.`;
      }

      if (action === "/unmute") {
        db.prepare("UPDATE users SET muted_until = 0 WHERE id = ?")
          .run(user.id);
        return `${username} n'est plus muet.`;
      }

      if (action === "/role") {
        const role = rest.split(/\s+/)[0];
        const allowed = ["member", "premium", "moderator", "developer"];

        if (!allowed.includes(role)) {
          return "Rôle invalide.";
        }

        db.prepare("UPDATE users SET role = ? WHERE id = ?")
          .run(role, user.id);

        return `Rôle de ${username} : ${role}.`;
      }

      if (action === "/badge" || action === "/unbadge") {
        const badge = rest.split(/\s+/)[0];
        const allowed = [
          "member", "premium", "developer",
          "moderator", "verified", "early"
        ];

        if (!allowed.includes(badge)) return "Badge invalide.";

        if (action === "/badge") {
          db.prepare(`
            INSERT OR IGNORE INTO badges (user_id, badge)
            VALUES (?, ?)
          `).run(user.id, badge);
        } else {
          db.prepare(`
            DELETE FROM badges WHERE user_id = ? AND badge = ?
          `).run(user.id, badge);
        }

        return `Badge ${badge} mis à jour pour ${username}.`;
      }

      return "Commande inconnue.";
    }

    case "/announce": {
      const message = [username, rest].filter(Boolean).join(" ");
      if (!message) return "Utilisation : /announce message";

      db.prepare(`
        INSERT INTO announcements (content) VALUES (?)
      `).run(message);

      io.emit("community:announcement", {
        content: message,
        createdAt: new Date().toISOString()
      });

      return "Annonce envoyée.";
    }

    case "/clear":
      return "Commande reçue. Efface l'affichage du chat dans l'interface.";

    default:
      return "Commande inconnue. Utilise /help.";
  }
}

app.post(
  "/api/dev/command",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    try {
      const command = cleanText(req.body.command, 500);

      if (!command.startsWith("/")) {
        return res.status(400).json({
          error: "Une commande doit commencer par /."
        });
      }

      const result = runDevCommand(command, req.user);

      res.json({ result });
    } catch (error) {
      console.error("Commande développeur:", error);
      res.status(500).json({ error: "Erreur de commande." });
    }
  }
);

/* =========================================================
   PAGE D'ACCUEIL ET ERREURS
========================================================= */

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Route API introuvable." });
});

app.use((error, req, res, next) => {
  console.error("Erreur serveur:", error);

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "Une erreur interne est survenue."
  });
});

/* =========================================================
   DÉMARRAGE
========================================================= */

server.listen(PORT, "0.0.0.0", () => {
  console.log("-------------------------------------");
  console.log("VersoGPT V1.3 démarré");
  console.log("Port :", PORT);
  console.log("Node :", process.version);
  console.log("Base :", DB_PATH);
  console.log("Gemini :", GEMINI_MODEL);
  console.log("-------------------------------------");
});

process.on("SIGTERM", () => {
  console.log("Arrêt du serveur...");
  io.close();
  db.close();
  server.close(() => process.exit(0));
});



