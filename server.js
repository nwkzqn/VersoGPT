/* =========================================================
   VERSOGPT V1.2
   Serveur principal
   Express + SQLite + Gemini + Socket.IO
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
const cookie = require("cookie");

/* =========================================================
   CONFIGURATION
========================================================= */

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET;
const DEV_PASSWORD = process.env.DEV_PASSWORD || "";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error("ERREUR : SESSION_SECRET doit contenir au moins 32 caractères.");
  process.exit(1);
}

const PUBLIC_DIR = path.join(__dirname, "public");

if (!fs.existsSync(PUBLIC_DIR)) {
  console.error("ERREUR : dossier public introuvable.");
  process.exit(1);
}

/* =========================================================
   BASE DE DONNÉES
========================================================= */

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "versogpt.db");

const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    badges TEXT NOT NULL DEFAULT '[]',
    display_name TEXT,
    bio TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'Nouvelle discussion',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS community_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_conversations_user
  ON conversations(user_id, updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_messages_conversation
  ON messages(conversation_id, created_at);

  CREATE INDEX IF NOT EXISTS idx_community_created
  ON community_messages(created_at DESC);
`);

/* Migrations pour les anciennes bases */

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn("users", "display_name", "TEXT");
ensureColumn("users", "bio", "TEXT NOT NULL DEFAULT ''");
ensureColumn("users", "avatar", "TEXT NOT NULL DEFAULT ''");

/* =========================================================
   REQUÊTES SQL
========================================================= */

const statements = {
  userById: db.prepare("SELECT * FROM users WHERE id = ?"),
  userByName: db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE"),

  createUser: db.prepare(`
    INSERT INTO users (
      id, username, password, role, badges,
      display_name, bio, avatar, created_at
    )
    VALUES (?, ?, ?, 'member', '[]', ?, '', '', ?)
  `),

  conversations: db.prepare(`
    SELECT id, title, created_at, updated_at
    FROM conversations
    WHERE user_id = ?
    ORDER BY updated_at DESC
  `),

  conversation: db.prepare(`
    SELECT * FROM conversations
    WHERE id = ? AND user_id = ?
  `),

  createConversation: db.prepare(`
    INSERT INTO conversations (id, user_id, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `),

  updateConversation: db.prepare(`
    UPDATE conversations SET title = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `),

  messages: db.prepare(`
    SELECT id, role, content, created_at
    FROM messages
    WHERE conversation_id = ?
    ORDER BY created_at ASC
  `),

  createMessage: db.prepare(`
    INSERT INTO messages (id, conversation_id, user_id, role, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `),

  communityMessages: db.prepare(`
    SELECT
      m.id,
      m.content,
      m.created_at,
      u.id AS user_id,
      u.username,
      u.display_name,
      u.role,
      u.badges,
      u.avatar
    FROM community_messages m
    JOIN users u ON u.id = m.user_id
    ORDER BY m.created_at DESC
    LIMIT 100
  `)
};

/* =========================================================
   OUTILS
========================================================= */

function makeId() {
  return crypto.randomUUID();
}

function now() {
  return new Date().toISOString();
}

function parseBadges(value) {
  try {
    const badges = JSON.parse(value || "[]");
    return Array.isArray(badges) ? badges : [];
  } catch {
    return [];
  }
}

function publicUser(user) {
  if (!user) return null;

  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    display_name: user.display_name || user.username,
    bio: user.bio || "",
    avatar: user.avatar || "",
    role: user.role,
    badges: parseBadges(user.badges),
    created_at: user.created_at
  };
}

function safeText(value, maxLength = 2000) {
  return String(value || "").trim().slice(0, maxLength);
}

function setSession(res, user) {
  const token = jwt.sign(
    { userId: user.id },
    SESSION_SECRET,
    { expiresIn: "30d" }
  );

  res.cookie("versogpt_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function clearSession(res) {
  res.clearCookie("versogpt_session", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/* =========================================================
   MIDDLEWARE
========================================================= */

app.disable("x-powered-by");

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

app.use(compression());

app.use(express.json({ limit: "30kb" }));
app.use(express.urlencoded({ extended: false, limit: "30kb" }));
app.use(cookieParser());

app.use(express.static(PUBLIC_DIR, {
  index: false,
  maxAge: process.env.NODE_ENV === "production" ? "1h" : 0
}));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 100,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Trop de requêtes. Réessaie dans une minute." }
});

app.use("/api", apiLimiter);

/* =========================================================
   AUTHENTIFICATION
========================================================= */

function requireAuth(req, res, next) {
  const token = req.cookies?.versogpt_session;

  if (!token) {
    return res.status(401).json({ error: "Connexion requise." });
  }

  try {
    const decoded = jwt.verify(token, SESSION_SECRET);
    const user = statements.userById.get(decoded.userId);

    if (!user) {
      clearSession(res);
      return res.status(401).json({ error: "Session invalide." });
    }

    req.user = user;
    next();
  } catch {
    clearSession(res);
    return res.status(401).json({ error: "Session expirée." });
  }
}

function requireDeveloper(req, res, next) {
  if (!req.user || req.user.role !== "developer") {
    return res.status(403).json({ error: "Accès développeur refusé." });
  }

  next();
}

app.post("/api/register", asyncRoute(async (req, res) => {
  const username = safeText(req.body.username, 24);
  const password = String(req.body.password || "");

  if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
    return res.status(400).json({
      error: "Le pseudo doit contenir 3 à 24 caractères : lettres, chiffres, _ ou -."
    });
  }

  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({
      error: "Le mot de passe doit contenir entre 8 et 128 caractères."
    });
  }

  if (statements.userByName.get(username)) {
    return res.status(409).json({ error: "Ce pseudo est déjà utilisé." });
  }

  const id = makeId();
  const createdAt = now();
  const passwordHash = await bcrypt.hash(password, 12);

  try {
    statements.createUser.run(
      id,
      username,
      passwordHash,
      username,
      createdAt
    );
  } catch (error) {
    if (String(error.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "Ce pseudo est déjà utilisé." });
    }
    throw error;
  }

  const user = statements.userById.get(id);

  // L'inscription connecte directement le nouvel utilisateur.
  setSession(res, user);

  res.status(201).json({
    success: true,
    user: publicUser(user)
  });
}));

app.post("/api/login", asyncRoute(async (req, res) => {
  const username = safeText(req.body.username, 24);
  const password = String(req.body.password || "");

  const user = statements.userByName.get(username);

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: "Identifiants incorrects." });
  }

  setSession(res, user);

  res.json({
    success: true,
    user: publicUser(user)
  });
}));

app.post("/api/logout", (req, res) => {
  clearSession(res);
  res.json({ success: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/* =========================================================
   PROFIL
========================================================= */

app.patch("/api/profile", requireAuth, (req, res) => {
  const displayName = safeText(req.body.displayName ?? req.body.display_name, 24);
  const bio = safeText(req.body.bio, 160);
  const avatar = safeText(req.body.avatar, 500);

  if (displayName && displayName.length < 2) {
    return res.status(400).json({
      error: "Le nom affiché doit contenir au moins 2 caractères."
    });
  }

  if (avatar && !/^https:\/\/|^data:image\/(png|jpeg|webp);base64,/i.test(avatar)) {
    return res.status(400).json({
      error: "Format d'avatar non accepté."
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

  const updatedUser = statements.userById.get(req.user.id);

  res.json({
    success: true,
    user: publicUser(updatedUser)
  });
});

/* =========================================================
   CONVERSATIONS
========================================================= */

app.get("/api/conversations", requireAuth, (req, res) => {
  res.json({
    conversations: statements.conversations.all(req.user.id)
  });
});

app.post("/api/conversations", requireAuth, (req, res) => {
  const id = makeId();
  const date = now();
  const title = safeText(req.body.title, 80) || "Nouvelle discussion";

  statements.createConversation.run(
    id,
    req.user.id,
    title,
    date,
    date
  );

  res.status(201).json({
    conversation: {
      id,
      title,
      created_at: date,
      updated_at: date
    }
  });
});

app.get("/api/conversations/:id", requireAuth, (req, res) => {
  const conversation = statements.conversation.get(
    req.params.id,
    req.user.id
  );

  if (!conversation) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  res.json({
    conversation,
    messages: statements.messages.all(conversation.id)
  });
});

app.delete("/api/conversations/:id", requireAuth, (req, res) => {
  const result = db.prepare(`
    DELETE FROM conversations WHERE id = ? AND user_id = ?
  `).run(req.params.id, req.user.id);

  if (!result.changes) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  res.json({ success: true });
});

/* =========================================================
   GEMINI
========================================================= */

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Tu envoies trop de messages. Attends un peu." }
});

async function generateAIResponse(history, message) {
  if (!GEMINI_API_KEY) {
    throw new Error("L'API Gemini n'est pas configurée sur le serveur.");
  }

  const contents = [
    ...history.map((item) => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{ text: item.content }]
    })),
    {
      role: "user",
      parts: [{ text: message }]
    }
  ];

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_API_KEY
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: "Tu es VersoGPT, un assistant utile, clair, précis et respectueux. Réponds dans la langue utilisée par l'utilisateur."
        }]
      },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 4096
      }
    }),
    signal: AbortSignal.timeout(60000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.error("Erreur Gemini :", data);
    throw new Error(
      data.error?.message || "Le service IA est momentanément indisponible."
    );
  }

  const answer = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text || "")
    .join("")
    .trim();

  if (!answer) {
    throw new Error("L'IA n'a pas renvoyé de réponse.");
  }

  return answer;
}

app.post("/api/chat", requireAuth, chatLimiter, asyncRoute(async (req, res) => {
  const message = safeText(req.body.message, 12000);
  let conversationId = safeText(req.body.conversationId, 80);

  if (!message) {
    return res.status(400).json({ error: "Message vide." });
  }

  let conversation = conversationId
    ? statements.conversation.get(conversationId, req.user.id)
    : null;

  if (conversationId && !conversation) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  if (!conversation) {
    conversationId = makeId();
    const date = now();

    statements.createConversation.run(
      conversationId,
      req.user.id,
      message.slice(0, 60),
      date,
      date
    );

    conversation = statements.conversation.get(
      conversationId,
      req.user.id
    );
  }

  const previousMessages = statements.messages.all(conversationId);
  const history = previousMessages.slice(-12);

  const answer = await generateAIResponse(history, message);
  const date = now();

  const saveMessages = db.transaction(() => {
    statements.createMessage.run(
      makeId(),
      conversationId,
      req.user.id,
      "user",
      message,
      date
    );

    statements.createMessage.run(
      makeId(),
      conversationId,
      req.user.id,
      "assistant",
      answer,
      date
    );

    statements.updateConversation.run(
      conversation.title === "Nouvelle discussion"
        ? message.slice(0, 60)
        : conversation.title,
      date,
      conversationId,
      req.user.id
    );
  });

  saveMessages();

  res.json({
    success: true,
    conversationId,
    reply: answer,
    message: answer
  });
}));

/* =========================================================
   COMMUNAUTÉ
========================================================= */

function formatCommunityMessage(row) {
  return {
    id: row.id,
    content: row.content,
    created_at: row.created_at,
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name || row.username,
      role: row.role,
      badges: parseBadges(row.badges),
      avatar: row.avatar || ""
    }
  };
}

function getCommunityMessages() {
  return statements.communityMessages.all()
    .reverse()
    .map(formatCommunityMessage);
}

app.get("/api/community/messages", requireAuth, (req, res) => {
  res.json({ messages: getCommunityMessages() });
});

app.post("/api/community/messages", requireAuth, (req, res) => {
  const content = safeText(req.body.content ?? req.body.message, 2000);

  if (!content) {
    return res.status(400).json({ error: "Message vide." });
  }

  const id = makeId();
  const createdAt = now();

  db.prepare(`
    INSERT INTO community_messages (id, user_id, content, created_at)
    VALUES (?, ?, ?, ?)
  `).run(id, req.user.id, content, createdAt);

  const row = db.prepare(`
    SELECT
      m.id, m.content, m.created_at,
      u.id AS user_id, u.username, u.display_name,
      u.role, u.badges, u.avatar
    FROM community_messages m
    JOIN users u ON u.id = m.user_id
    WHERE m.id = ?
  `).get(id);

  const formatted = formatCommunityMessage(row);

  io.emit("community:message", formatted);

  res.status(201).json({
    success: true,
    message: formatted
  });
});

/* =========================================================
   DÉVELOPPEUR : AUTHENTIFICATION
========================================================= */

const devLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.post("/api/dev/login", requireAuth, devLoginLimiter, (req, res) => {
  if (!DEV_PASSWORD) {
    return res.status(503).json({
      error: "Le mot de passe développeur n'est pas configuré."
    });
  }

  const supplied = crypto
    .createHash("sha256")
    .update(String(req.body.password || ""))
    .digest();

  const expected = crypto
    .createHash("sha256")
    .update(DEV_PASSWORD)
    .digest();

  if (!crypto.timingSafeEqual(supplied, expected)) {
    return res.status(403).json({
      error: "Mot de passe développeur incorrect."
    });
  }

  db.prepare(`
    UPDATE users SET role = 'developer' WHERE id = ?
  `).run(req.user.id);

  const updatedUser = statements.userById.get(req.user.id);

  res.json({
    success: true,
    user: publicUser(updatedUser)
  });
});

/* =========================================================
   DÉVELOPPEUR : STATISTIQUES
========================================================= */

app.get("/api/dev/stats", requireAuth, requireDeveloper, (req, res) => {
  const users = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  const messages = db.prepare("SELECT COUNT(*) AS count FROM messages").get().count;
  const communityMessages = db.prepare(
    "SELECT COUNT(*) AS count FROM community_messages"
  ).get().count;
  const conversations = db.prepare(
    "SELECT COUNT(*) AS count FROM conversations"
  ).get().count;

  res.json({
    users,
    messages: messages + communityMessages,
    conversations,
    online: onlineUsers.size
  });
});

/* =========================================================
   DÉVELOPPEUR : UTILISATEURS
========================================================= */

app.get("/api/users", requireAuth, requireDeveloper, (req, res) => {
  const users = db.prepare(`
    SELECT id, username, role, badges, display_name, bio, avatar, created_at
    FROM users
    ORDER BY created_at DESC
  `).all();

  res.json({
    users: users.map((user) => ({
      ...user,
      displayName: user.display_name || user.username,
      badges: parseBadges(user.badges)
    }))
  });
});

app.post(
  "/api/dev/users/:id/role",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const allowedRoles = ["member", "moderator", "premium", "developer"];
    const role = safeText(req.body.role, 20);

    if (!allowedRoles.includes(role)) {
      return res.status(400).json({ error: "Rôle invalide." });
    }

    const target = statements.userById.get(req.params.id);

    if (!target) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    db.prepare("UPDATE users SET role = ? WHERE id = ?")
      .run(role, target.id);

    const updated = statements.userById.get(target.id);

    res.json({
      success: true,
      user: publicUser(updated)
    });
  }
);

app.post(
  "/api/dev/users/:id/badges",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const allowedBadges = [
      "verified",
      "premium",
      "developer",
      "moderator",
      "early"
    ];

    const badge = safeText(req.body.badge, 30);

    if (!allowedBadges.includes(badge)) {
      return res.status(400).json({ error: "Badge invalide." });
    }

    const target = statements.userById.get(req.params.id);

    if (!target) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    const badges = parseBadges(target.badges);

    if (!badges.includes(badge)) {
      badges.push(badge);
    }

    db.prepare("UPDATE users SET badges = ? WHERE id = ?")
      .run(JSON.stringify(badges), target.id);

    res.json({
      success: true,
      badges
    });
  }
);

app.delete(
  "/api/dev/users/:id/badges/:badge",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const target = statements.userById.get(req.params.id);

    if (!target) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    const badges = parseBadges(target.badges)
      .filter((badge) => badge !== req.params.badge);

    db.prepare("UPDATE users SET badges = ? WHERE id = ?")
      .run(JSON.stringify(badges), target.id);

    res.json({ success: true, badges });
  }
);

/* =========================================================
   COMMANDES DÉVELOPPEUR
========================================================= */

app.post(
  "/api/dev/command",
  requireAuth,
  requireDeveloper,
  (req, res) => {
    const command = safeText(req.body.command, 500);
    const parts = command.trim().split(/\s+/);
    const name = (parts.shift() || "").toLowerCase();

    const commands = {
      "/help": () => ({
        output: [
          "Commandes VersoGPT :",
          "/help : afficher les commandes",
          "/stats : statistiques du site",
          "/status : état du serveur",
          "/users : nombre de comptes",
          "/announce <message> : annonce publique"
        ].join("\n")
      }),

      "/stats": () => {
        const users = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
        const messages = db.prepare("SELECT COUNT(*) AS n FROM messages").get().n;
        const discussions = db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n;

        return {
          output: `Utilisateurs : ${users}\nMessages : ${messages}\nDiscussions : ${discussions}\nEn ligne : ${onlineUsers.size}`
        };
      },

      "/users": () => {
        const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
        return { output: `Nombre de comptes : ${count}` };
      },

      "/status": () => ({
        output: `VersoGPT V1.2 opérationnel.\nUptime : ${Math.floor(process.uptime())} secondes.\nUtilisateurs en ligne : ${onlineUsers.size}`
      }),

      "/announce": () => {
        const message = parts.join(" ").trim();

        if (!message) {
          return { error: "Utilisation : /announce ton message" };
        }

        io.emit("community:announcement", {
          content: message,
          created_at: now()
        });

        return { output: "Annonce envoyée à la communauté." };
      }
    };

    const handler = commands[name];

    if (!handler) {
      return res.status(400).json({
        error: "Commande inconnue. Utilise /help."
      });
    }

    const result = handler();

    if (result.error) {
      return res.status(400).json(result);
    }

    res.json({
      success: true,
      ...result
    });
  }
);

/* =========================================================
   SOCKET.IO : AUTHENTIFICATION ET PRÉSENCE
========================================================= */

const onlineUsers = new Map();

io.use((socket, next) => {
  try {
    const cookies = cookie.parse(socket.handshake.headers.cookie || "");
    const token = cookies.versogpt_session;

    if (!token) {
      return next(new Error("Authentification requise."));
    }

    const decoded = jwt.verify(token, SESSION_SECRET);
    const user = statements.userById.get(decoded.userId);

    if (!user) {
      return next(new Error("Utilisateur introuvable."));
    }

    socket.user = publicUser(user);
    next();
  } catch {
    next(new Error("Session invalide."));
  }
});

function broadcastOnlineCount() {
  io.emit("community:online", onlineUsers.size);
}

io.on("connection", (socket) => {
  const userId = socket.user.id;

  onlineUsers.set(userId, (onlineUsers.get(userId) || 0) + 1);
  broadcastOnlineCount();

  socket.on("disconnect", () => {
    const count = onlineUsers.get(userId) || 0;

    if (count <= 1) {
      onlineUsers.delete(userId);
    } else {
      onlineUsers.set(userId, count - 1);
    }

    broadcastOnlineCount();
  });
});

/* =========================================================
   SANTÉ DU SERVEUR
========================================================= */

app.get("/api/status", (req, res) => {
  res.json({
    success: true,
    name: "VersoGPT",
    version: "1.2",
    status: "online",
    uptime: Math.floor(process.uptime())
  });
});

/* =========================================================
   ROUTE FRONTEND
========================================================= */

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return next();
  }

  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

/* =========================================================
   ERREURS
========================================================= */

app.use((req, res) => {
  res.status(404).json({ error: "Route introuvable." });
});

app.use((error, req, res, next) => {
  console.error("Erreur serveur :", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(error.status || 500).json({
    error: process.env.NODE_ENV === "production"
      ? "Une erreur serveur est survenue."
      : error.message
  });
});

/* =========================================================
   DÉMARRAGE
========================================================= */

server.listen(PORT, () => {
  console.log("-----------------------------------");
  console.log(" VersoGPT V1.2");
  console.log(` Serveur actif sur le port ${PORT}`);
  console.log(` Modèle Gemini : ${GEMINI_MODEL}`);
  console.log("-----------------------------------");
});

/* =========================================================
   ARRÊT PROPRE
========================================================= */

function shutdown() {
  console.log("Arrêt de VersoGPT...");

  server.close(() => {
    try {
      db.close();
    } catch (error) {
      console.error("Erreur fermeture SQLite :", error);
    }

    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);



