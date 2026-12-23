
require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET;
const DEV_PASSWORD = process.env.DEV_PASSWORD;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET doit contenir au moins 32 caractères.");
}

const db = new Database(
  process.env.DB_PATH || path.join(__dirname, "versogpt.db")
);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  badges TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT 'Nouvelle discussion',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS community_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
`);

const statements = {
  userById: db.prepare("SELECT * FROM users WHERE id = ?"),
  userByName: db.prepare("SELECT * FROM users WHERE username = ?"),
  createUser: db.prepare(
    "INSERT INTO users (username, password) VALUES (?, ?)"
  ),
  conversations: db.prepare(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC"
  ),
  conversation: db.prepare(
    "SELECT * FROM conversations WHERE id = ? AND user_id = ?"
  ),
  messages: db.prepare(
    "SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC"
  ),
  createConversation: db.prepare(
    "INSERT INTO conversations (user_id, title) VALUES (?, ?)"
  ),
  createMessage: db.prepare(
    "INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)"
  ),
  updateConversation: db.prepare(
    "UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  )
};

const onlineUsers = new Map();

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(compression());
app.use(express.json({ limit: "30kb" }));
app.use(cookieParser());

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.use("/api", apiLimiter);

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    badges: JSON.parse(user.badges || "[]"),
    created_at: user.created_at
  };
}

function createToken(user) {
  return jwt.sign(
    { id: user.id },
    SESSION_SECRET,
    { expiresIn: "7d" }
  );
}

function setSession(res, user) {
  res.cookie("versogpt_token", createToken(user), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function clearSession(res) {
  res.clearCookie("versogpt_token", {
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production"
  });
}

function authenticate(req, res, next) {
  const token = req.cookies.versogpt_token;

  if (!token) {
    return res.status(401).json({ error: "Connexion requise." });
  }

  try {
    const payload = jwt.verify(token, SESSION_SECRET);
    const user = statements.userById.get(payload.id);

    if (!user) {
      return res.status(401).json({ error: "Compte introuvable." });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: "Session invalide ou expirée." });
  }
}

function requireDeveloper(req, res, next) {
  if (req.user.role !== "developer") {
    return res.status(403).json({ error: "Accès développeur refusé." });
  }

  next();
}

function cleanText(value, maxLength = 4000) {
  if (typeof value !== "string") return "";

  return value.trim().slice(0, maxLength);
}

// AUTHENTIFICATION

app.post("/api/register", async (req, res) => {
  const username = cleanText(req.body.username, 20);
  const password = req.body.password;

  if (!/^[a-zA-Z0-9_-]{3,20}$/.test(username)) {
    return res.status(400).json({
      error: "Nom : 3 à 20 caractères, lettres et chiffres uniquement."
    });
  }

  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  ) {
    return res.status(400).json({
      error: "Le mot de passe doit contenir entre 8 et 128 caractères."
    });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const result = statements.createUser.run(username, hash);
    const user = statements.userById.get(result.lastInsertRowid);

    setSession(res, user);

    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({
        error: "Ce nom d'utilisateur est déjà utilisé."
      });
    }

    console.error(error);
    res.status(500).json({ error: "Erreur lors de l'inscription." });
  }
});

app.post("/api/login", async (req, res) => {
  const username = cleanText(req.body.username, 20);
  const password = req.body.password;

  if (typeof password !== "string") {
    return res.status(400).json({ error: "Identifiants invalides." });
  }

  const user = statements.userByName.get(username);

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({
      error: "Nom d'utilisateur ou mot de passe incorrect."
    });
  }

  setSession(res, user);
  res.json({ user: publicUser(user) });
});

app.post("/api/logout", (req, res) => {
  clearSession(res);
  res.json({ success: true });
});

app.get("/api/me", authenticate, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// HISTORIQUE DES CONVERSATIONS

app.get("/api/conversations", authenticate, (req, res) => {
  res.json(statements.conversations.all(req.user.id));
});

app.get("/api/conversations/:id", authenticate, (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id)) {
    return res.status(400).json({ error: "Identifiant invalide." });
  }

  const conversation = statements.conversation.get(id, req.user.id);

  if (!conversation) {
    return res.status(404).json({ error: "Discussion introuvable." });
  }

  res.json({
    conversation,
    messages: statements.messages.all(id)
  });
});

// ASSISTANT GEMINI

async function generateAIResponse(messages) {
  if (!GEMINI_API_KEY) {
    throw new Error("La clé Gemini n'est pas configurée sur le serveur.");
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const contents = messages.map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }]
  }));

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: "Tu es VersoGPT, un assistant IA utile, clair, respectueux et francophone. Réponds de manière précise et naturelle."
        }]
      },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048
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
    ?.map(part => part.text || "")
    .join("")
    .trim();

  if (!answer) {
    throw new Error("Gemini n'a pas retourné de réponse.");
  }

  return answer;
}

app.post("/api/chat", authenticate, async (req, res) => {
  const message = cleanText(req.body.message, 12000);

  if (!message) {
    return res.status(400).json({ error: "Message vide." });
  }

  let conversationId = Number(req.body.conversationId) || null;
  let conversation;

  if (conversationId) {
    conversation = statements.conversation.get(
      conversationId,
      req.user.id
    );

    if (!conversation) {
      return res.status(404).json({ error: "Discussion introuvable." });
    }
  } else {
    const title = message.slice(0, 60) || "Nouvelle discussion";

    const result = statements.createConversation.run(
      req.user.id,
      title
    );

    conversationId = Number(result.lastInsertRowid);
    conversation = statements.conversation.get(
      conversationId,
      req.user.id
    );
  }

  const history = statements.messages.all(conversationId);

  const context = history.slice(-20).map(item => ({
    role: item.role,
    content: item.content
  }));

  context.push({ role: "user", content: message });

  try {
    const answer = await generateAIResponse(context);

    statements.createMessage.run(conversationId, "user", message);
    statements.createMessage.run(conversationId, "assistant", answer);
    statements.updateConversation.run(conversationId);

    res.json({
      conversationId,
      answer
    });
  } catch (error) {
    console.error("Erreur chat :", error);
    res.status(502).json({ error: error.message });
  }
});

// COMMUNAUTÉ

function getCommunityMessages() {
  return db.prepare(`
    SELECT
      community_messages.id,
      community_messages.content,
      community_messages.created_at,
      users.id AS user_id,
      users.username,
      users.role,
      users.badges
    FROM community_messages
    JOIN users ON users.id = community_messages.user_id
    ORDER BY community_messages.id DESC
    LIMIT 100
  `).all().reverse().map(message => ({
    ...message,
    badges: JSON.parse(message.badges || "[]")
  }));
}

app.get("/api/community/messages", authenticate, (req, res) => {
  res.json(getCommunityMessages());
});

app.post("/api/community/messages", authenticate, (req, res) => {
  const content = cleanText(req.body.content, 1000);

  if (!content) {
    return res.status(400).json({ error: "Message vide." });
  }

  const result = db.prepare(`
    INSERT INTO community_messages (user_id, content)
    VALUES (?, ?)
  `).run(req.user.id, content);

  const message = {
    id: Number(result.lastInsertRowid),
    user_id: req.user.id,
    username: req.user.username,
    role: req.user.role,
    badges: JSON.parse(req.user.badges || "[]"),
    content,
    created_at: new Date().toISOString()
  };

  io.emit("community:message", message);

  res.status(201).json({ message });
});

// DÉVELOPPEUR

app.post("/api/dev/login", authenticate, (req, res) => {
  if (!DEV_PASSWORD) {
    return res.status(503).json({
      error: "Mot de passe développeur non configuré."
    });
  }

  if (
    typeof req.body.password !== "string" ||
    !crypto.timingSafeEqual(
      Buffer.from(crypto.createHash("sha256").update(req.body.password).digest()),
      Buffer.from(crypto.createHash("sha256").update(DEV_PASSWORD).digest())
    )
  ) {
    return res.status(403).json({ error: "Mot de passe incorrect." });
  }

  db.prepare("UPDATE users SET role = 'developer' WHERE id = ?")
    .run(req.user.id);

  const updatedUser = statements.userById.get(req.user.id);

  res.json({ user: publicUser(updatedUser) });
});

app.get("/api/dev/stats", authenticate, requireDeveloper, (req, res) => {
  const users = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  const messages = db.prepare("SELECT COUNT(*) AS count FROM messages").get().count;
  const conversations = db.prepare("SELECT COUNT(*) AS count FROM conversations").get().count;

  res.json({
    users,
    messages,
    conversations,
    online: onlineUsers.size
  });
});

app.get("/api/users", authenticate, requireDeveloper, (req, res) => {
  const users = db.prepare(`
    SELECT id, username, role, badges, created_at
    FROM users
    ORDER BY id DESC
  `).all();

  res.json(users.map(publicUser));
});

app.post(
  "/api/dev/users/:id/role",
  authenticate,
  requireDeveloper,
  (req, res) => {
    const id = Number(req.params.id);
    const role = req.body.role;

    const allowedRoles = [
      "member",
      "moderator",
      "premium",
      "developer"
    ];

    if (!Number.isSafeInteger(id) || !allowedRoles.includes(role)) {
      return res.status(400).json({ error: "Données invalides." });
    }

    const result = db.prepare(
      "UPDATE users SET role = ? WHERE id = ?"
    ).run(role, id);

    if (!result.changes) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    res.json({
      success: true,
      user: publicUser(statements.userById.get(id))
    });
  }
);

app.post(
  "/api/dev/users/:id/badges",
  authenticate,
  requireDeveloper,
  (req, res) => {
    const id = Number(req.params.id);
    const badge = req.body.badge;

    const allowedBadges = [
      "verified",
      "premium",
      "developer",
      "moderator",
      "early"
    ];

    if (!Number.isSafeInteger(id) || !allowedBadges.includes(badge)) {
      return res.status(400).json({ error: "Badge invalide." });
    }

    const user = statements.userById.get(id);

    if (!user) {
      return res.status(404).json({ error: "Utilisateur introuvable." });
    }

    const badges = JSON.parse(user.badges || "[]");

    if (!badges.includes(badge)) badges.push(badge);

    db.prepare("UPDATE users SET badges = ? WHERE id = ?")
      .run(JSON.stringify(badges), id);

    res.json({
      success: true,
      user: publicUser(statements.userById.get(id))
    });
  }
);

// SOCKET.IO

const socketCookieParser = require("cookie");

io.use((socket, next) => {
  try {
    const cookies = socketCookieParser.parse(
      socket.handshake.headers.cookie || ""
    );

    const token = cookies.versogpt_token;

    if (!token) return next(new Error("Non connecté."));

    const payload = jwt.verify(token, SESSION_SECRET);
    const user = statements.userById.get(payload.id);

    if (!user) return next(new Error("Compte introuvable."));

    socket.user = user;
    next();
  } catch {
    next(new Error("Session invalide."));
  }
});

io.on("connection", socket => {
  onlineUsers.set(socket.user.id, socket.id);

  io.emit("community:online", {
    count: onlineUsers.size
  });

  socket.on("disconnect", () => {
    if (onlineUsers.get(socket.user.id) === socket.id) {
      onlineUsers.delete(socket.user.id);
    }

    io.emit("community:online", {
      count: onlineUsers.size
    });
  });
});

// FICHIERS PUBLICS

app.use(express.static(path.join(__dirname, "public")));

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ERREURS

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({
    error: "Une erreur interne est survenue."
  });
});

// DÉMARRAGE

server.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});

function shutdown() {
  console.log("Arrêt de VersoGPT...");
  server.close(() => {
    db.close();
    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
