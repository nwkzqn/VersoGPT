
require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const Database = require("better-sqlite3");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET doit contenir au moins 32 caractères.");
}

const db = new Database("versogpt.db");

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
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

app.use(helmet({
  contentSecurityPolicy: false
}));
app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 40
});

app.use("/api", limiter);

const onlineUsers = new Map();

function getToken(req) {
  return req.cookies.versogpt_session;
}

function authenticate(req, res, next) {
  try {
    const token = getToken(req);

    if (!token) {
      return res.status(401).json({ error: "Connexion requise." });
    }

    const decoded = jwt.verify(token, SESSION_SECRET);
    const user = db.prepare(
      "SELECT id, username, role FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user) {
      return res.status(401).json({ error: "Compte introuvable." });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: "Session invalide." });
  }
}

function requireDeveloper(req, res, next) {
  if (req.user.role !== "developer") {
    return res.status(403).json({ error: "Accès développeur refusé." });
  }

  next();
}

function createToken(user) {
  return jwt.sign(
    { id: user.id },
    SESSION_SECRET,
    { expiresIn: "7d" }
  );
}

function setSession(res, user) {
  res.cookie("versogpt_session", createToken(user), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function getBadges(userId) {
  return db.prepare(
    "SELECT badge FROM badges WHERE user_id = ?"
  ).all(userId).map(row => row.badge);
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    badges: getBadges(user.id),
    online: onlineUsers.has(user.id)
  };
}

app.post("/api/register", async (req, res) => {
  const { username, password } = req.body || {};

  if (
    typeof username !== "string" ||
    !/^[a-zA-Z0-9_]{3,20}$/.test(username)
  ) {
    return res.status(400).json({
      error: "Pseudo : 3 à 20 caractères, lettres, chiffres et _."
    });
  }

  if (typeof password !== "string" || password.length < 10) {
    return res.status(400).json({
      error: "Le mot de passe doit contenir au moins 10 caractères."
    });
  }

  try {
    const hash = await bcrypt.hash(password, 12);

    const result = db.prepare(
      "INSERT INTO users (username, password) VALUES (?, ?)"
    ).run(username, hash);

    const user = db.prepare(
      "SELECT id, username, role FROM users WHERE id = ?"
    ).get(result.lastInsertRowid);

    setSession(res, user);

    res.json({
      success: true,
      user: publicUser(user)
    });
  } catch {
    res.status(409).json({ error: "Ce pseudo est déjà utilisé." });
  }
});

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body || {};

  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Informations invalides." });
  }

  const user = db.prepare(
    "SELECT * FROM users WHERE username = ?"
  ).get(username);

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({
      error: "Pseudo ou mot de passe incorrect."
    });
  }

  setSession(res, user);

  res.json({
    success: true,
    user: publicUser(user)
  });
});

app.post("/api/logout", (req, res) => {
  res.clearCookie("versogpt_session");
  res.json({ success: true });
});

app.get("/api/me", authenticate, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

app.get("/api/users", authenticate, (req, res) => {
  const users = db.prepare(
    "SELECT id, username, role FROM users ORDER BY username"
  ).all();

  res.json(users.map(publicUser));
});

app.post("/api/chat", authenticate, async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      error: "La clé Gemini n'est pas configurée."
    });
  }

  const { conversationId, message } = req.body || {};

  if (
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 12000
  ) {
    return res.status(400).json({ error: "Message invalide." });
  }

  try {
    let conversation;

    if (conversationId) {
      conversation = db.prepare(
        "SELECT * FROM conversations WHERE id = ? AND user_id = ?"
      ).get(conversationId, req.user.id);

      if (!conversation) {
        return res.status(404).json({
          error: "Conversation introuvable."
        });
      }
    } else {
      const result = db.prepare(
        "INSERT INTO conversations (user_id, title) VALUES (?, ?)"
      ).run(req.user.id, message.slice(0, 60));

      conversation = {
        id: result.lastInsertRowid
      };
    }

    const history = db.prepare(`
      SELECT role, content
      FROM messages
      WHERE conversation_id = ?
      ORDER BY id DESC
      LIMIT 20
    `).all(conversation.id).reverse();

    const contents = [
      ...history,
      { role: "user", content: message.trim() }
    ];

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "Tu es VersoGPT, un assistant utile, naturel, précis et chaleureux. Tu comprends le français courant et les fautes de frappe."
            }]
          },
          contents: contents.map(item => ({
            role: item.role === "assistant" ? "model" : "user",
            parts: [{ text: item.content }]
          }))
        }),
        signal: AbortSignal.timeout(90000)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini:", data);
      return res.status(502).json({
        error: "Gemini n'a pas pu répondre."
      });
    }

    const answer = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    if (!answer) {
      return res.status(502).json({
        error: "Réponse vide de Gemini."
      });
    }

    const save = db.prepare(
      "INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)"
    );

    const transaction = db.transaction(() => {
      save.run(conversation.id, "user", message.trim());
      save.run(conversation.id, "assistant", answer);
    });

    transaction();

    res.json({
      success: true,
      conversationId: conversation.id,
      answer
    });
  } catch (error) {
    console.error("Chat:", error);
    res.status(500).json({
      error: "Erreur pendant la génération de la réponse."
    });
  }
});

app.get("/api/conversations", authenticate, (req, res) => {
  const conversations = db.prepare(`
    SELECT id, title, created_at
    FROM conversations
    WHERE user_id = ?
    ORDER BY id DESC
  `).all(req.user.id);

  res.json(conversations);
});

app.get("/api/conversations/:id", authenticate, (req, res) => {
  const conversation = db.prepare(
    "SELECT id, title FROM conversations WHERE id = ? AND user_id = ?"
  ).get(req.params.id, req.user.id);

  if (!conversation) {
    return res.status(404).json({ error: "Conversation introuvable." });
  }

  const messages = db.prepare(`
    SELECT role, content, created_at
    FROM messages
    WHERE conversation_id = ?
    ORDER BY id ASC
  `).all(conversation.id);

  res.json({ conversation, messages });
});

app.delete("/api/conversations/:id", authenticate, (req, res) => {
  const result = db.prepare(
    "DELETE FROM conversations WHERE id = ? AND user_id = ?"
  ).run(req.params.id, req.user.id);

  res.json({ success: result.changes > 0 });
});

app.get("/api/community/messages", authenticate, (req, res) => {
  const messages = db.prepare(`
    SELECT
      m.id, m.content, m.created_at,
      u.id AS user_id,
      u.username, u.role
    FROM community_messages m
    JOIN users u ON u.id = m.user_id
    ORDER BY m.id DESC
    LIMIT 100
  `).all();

  res.json(messages.reverse().map(message => ({
    ...message,
    badges: getBadges(message.user_id)
  })));
});

app.post("/api/community/messages", authenticate, (req, res) => {
  const { content } = req.body || {};

  if (
    typeof content !== "string" ||
    !content.trim() ||
    content.length > 1000
  ) {
    return res.status(400).json({ error: "Message invalide." });
  }

  const result = db.prepare(
    "INSERT INTO community_messages (user_id, content) VALUES (?, ?)"
  ).run(req.user.id, content.trim());

  const message = {
    id: result.lastInsertRowid,
    content: content.trim(),
    username: req.user.username,
    user_id: req.user.id,
    role: req.user.role,
    badges: getBadges(req.user.id),
    created_at: new Date().toISOString()
  };

  io.emit("community:message", message);

  res.json({ success: true, message });
});

app.get("/api/dev/stats", authenticate, requireDeveloper, (req, res) => {
  res.json({
    users: db.prepare("SELECT COUNT(*) AS n FROM users").get().n,
    messages: db.prepare("SELECT COUNT(*) AS n FROM community_messages").get().n,
    conversations: db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n,
    online: onlineUsers.size
  });
});

app.post("/api/dev/users/:id/role", authenticate, requireDeveloper, (req, res) => {
  const allowed = ["member", "moderator", "premium", "developer"];
  const { role } = req.body || {};

  if (!allowed.includes(role)) {
    return res.status(400).json({ error: "Rôle invalide." });
  }

  const result = db.prepare(
    "UPDATE users SET role = ? WHERE id = ?"
  ).run(role, req.params.id);

  res.json({ success: result.changes > 0 });
});

app.post("/api/dev/users/:id/badges", authenticate, requireDeveloper, (req, res) => {
  const allowed = [
    "verified",
    "premium",
    "developer",
    "moderator",
    "early"
  ];

  const { badge } = req.body || {};

  if (!allowed.includes(badge)) {
    return res.status(400).json({ error: "Badge invalide." });
  }

  try {
    db.prepare(
      "INSERT INTO badges (user_id, badge) VALUES (?, ?)"
    ).run(req.params.id, badge);

    res.json({ success: true });
  } catch {
    res.status(409).json({ error: "Badge déjà attribué ou utilisateur absent." });
  }
});

io.use((socket, next) => {
  try {
    const cookie = socket.handshake.headers.cookie || "";
    const match = cookie.match(/(?:^|;\s*)versogpt_session=([^;]+)/);

    if (!match) return next(new Error("Non connecté"));

    const token = decodeURIComponent(match[1]);
    const decoded = jwt.verify(token, SESSION_SECRET);

    const user = db.prepare(
      "SELECT id, username, role FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user) return next(new Error("Utilisateur introuvable"));

    socket.user = user;
    next();
  } catch {
    next(new Error("Session invalide"));
  }
});

io.on("connection", socket => {
  const user = socket.user;

  onlineUsers.set(user.id, {
    username: user.username,
    role: user.role
  });

  io.emit("community:online", {
    count: onlineUsers.size,
    users: [...onlineUsers.entries()].map(([id, value]) => ({
      id,
      ...value
    }))
  });

  socket.on("disconnect", () => {
    onlineUsers.delete(user.id);

    io.emit("community:online", {
      count: onlineUsers.size,
      users: [...onlineUsers.entries()].map(([id, value]) => ({
        id,
        ...value
      }))
    });
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Erreur interne du serveur." });
});

server.listen(PORT, () => {
  console.log(`VersoGPT V90.0 lancé sur le port ${PORT}`);
});
