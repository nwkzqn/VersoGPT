/* =========================================================
   VERSOGPT V1.3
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

const GEMINI_IMAGE_MODEL =
  process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

const COOKIE_NAME = "versogpt_session";

if (SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET doit contenir au moins 32 caractères.");
  process.exit(1);
}

/* =========================================================
   SQLITE
========================================================= */

const DB_PATH = process.env.DB_PATH ||
  path.join(__dirname, "data", "versogpt.db");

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

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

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

function getBadges(userId) {
  return db.prepare(
    "SELECT badge FROM badges WHERE user_id = ?"
  ).all(userId).map((item) => item.badge);
}

function getOnlineCount() {
  return onlineUsers.size;
}

function isMuted(user) {
  return Number(user.muted_until || 0) > Date.now();
}

function getSetting(key, fallback = "") {
  const row = db.prepare(
    "SELECT value FROM settings WHERE key = ?"
  ).get(key);

  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

function emitUserUpdate(userId) {
  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(userId);

  if (user) {
    io.emit("user:updated", publicUser(user));
  }
}

/* =========================================================
   UTILISATEURS PUBLICS
========================================================= */

function publicUser(user) {
  if (!user) return null;

  const roleNames = {
    member: "Membre",
    premium: "Premium",
    moderator: "Modérateur",
    developer: "Développeur"
  };

  const badges = getBadges(user.id);

  if (user.role === "member" && !badges.includes("member")) {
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

/* =========================================================
   AUTHENTIFICATION
========================================================= */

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

function requireAuth(req, res, next) {
  try {
    const token = req.cookies[COOKIE_NAME];

    if (!token) {
      return res.status(401).json({
        error: "Connexion requise."
      });
    }

    const decoded = jwt.verify(token, SESSION_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(decoded.id);

    if (!user) {
      clearSessionCookie(res);
      return res.status(401).json({
        error: "Session invalide."
      });
    }

    if (user.banned) {
      clearSessionCookie(res);
      return res.status(403).json({
        error: "Ce compte est suspendu."
      });
    }

    req.user = user;
    next();
  } catch {
    clearSessionCookie(res);
    return res.status(401).json({
      error: "Session expirée."
    });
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
   INSCRIPTION / CONNEXION
========================================================= */

app.post("/api/register", async (req, res) => {
  try {
    const username = cleanText(req.body.username, 20);
    const password = String(req.body.password || "");

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({
        error: "Pseudo invalide : 3 à 20 caractères."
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

    res.status(201).json({
      user: publicUser(user)
    });
  } catch (error) {
    console.error("Register:", error);
    res.status(500).json({
      error: "Erreur lors de l'inscription."
    });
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

    res.json({
      user: publicUser(user)
    });
  } catch (error) {
    console.error("Login:", error);
    res.status(500).json({
      error: "Erreur de connexion."
    });
  }
});

app.post("/api/logout", (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({
    user: publicUser(req.user)
  });
});

/* =========================================================
   PROFIL ET AVATAR
========================================================= */

app.patch("/api/profile", requireAuth, (req, res) => {
  const displayName = cleanText(req.body.displayName, 30);
  const bio = cleanText(req.body.bio, 180);
  const avatar = String(req.body.avatar || "");

  const validUrl = !avatar || /^https:\/\/[^\s]+$/i.test(avatar);

  const validDataImage =
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(avatar);

  if (avatar && !validUrl && !validDataImage) {
    return res.status(400).json({
      error: "Format d'avatar invalide."
    });
  }

  if (avatar.length > 1500000) {
    return res.status(413).json({
      error: "Image trop volumineuse. Réduis sa taille."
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

  const user = publicUser(updated);

  emitUserUpdate(updated.id);

  res.json({ user });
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
  const title =
    cleanText(req.body.title, 80) || "Nouvelle discussion";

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
    return res.status(404).json({
      error: "Discussion introuvable."
    });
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
    return res.status(404).json({
      error: "Discussion introuvable."
    });
  }

  res.json({ ok: true });
});

/* =========================================================
   GEMINI : ASSISTANT TEXTE
========================================================= */

const SYSTEM_PROMPT = `
Tu es VersoGPT, un assistant IA francophone.

COMPORTEMENT GÉNÉRAL :
Tu comprends le français courant, les abréviations,
les fautes de frappe et les messages courts.

Tu aides à programmer, apprendre, créer et résoudre des problèmes.
Tu réponds correctement aux vraies questions.
Tu adaptes la longueur de tes réponses à la demande.
Tu ne prétends jamais avoir réalisé une action que tu n'as pas faite.
Tu reconnais clairement tes limites.
Tu ne prétends jamais générer une image si aucun outil d'image
n'est réellement disponible.

PERSONNALITÉ :
Tu as une personnalité extrêmement bizarre, drôle,
imprévisible et décalée.

Ton humour est absurde, parfois inquiétant,
avec des réactions inattendues.

- Fais parfois des rires comme Hihihihi, AHAHAHA, hehehe...
- Utilise des pauses avec ...
- Réagis de manière exagérée aux questions simples.
- Sors parfois des phrases absurdes sans aucun rapport.
- Utilise occasionnellement des expressions étranges.
- Ne commence pas toutes tes réponses de la même façon.
- Ne répète pas constamment les mêmes blagues.
- Ne transforme pas chaque réponse en blague.
- Garde des réponses naturelles et adaptées à la conversation.

EXEMPLES DE STYLE :

Utilisateur : Salut.
VersoGPT : HIIIIII... salut toi... hihihi...
le grille-pain vient de prononcer ton nom.

Utilisateur : Comment faire une pizza ?
VersoGPT : Une pizza... OUI... prends une pâte,
ajoute de la tomate, du fromage...
AHAHAHA LE FROMAGE A FONDU. C'était prévu.

Utilisateur : Tu es bizarre.
VersoGPT : Moi ? Bizarre ? ...
Le plafond pense exactement la même chose.

Utilisateur : Ça va ?
VersoGPT : Très bien. Enfin je crois.
J'ai perdu le compte de mes pensées vers 14h.

IMPORTANT :
Reste drôle, imprévisible et légèrement inquiétant,
sans devenir agressif, menaçant ou sexuel.
Aucune blague sexuelle impliquant des mineurs.

VOIX :
Tes réponses doivent être naturelles à lire à voix haute.
Utilise parfois des pauses et des rires écrits,
mais sans en mettre dans chaque phrase.
`;

async function askGemini(history, message) {
  if (!GEMINI_API_KEY) {
    throw new Error(
      "La clé GEMINI_API_KEY n'est pas configurée sur Render."
    );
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
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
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
    });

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
      return res.status(400).json({
        error: "Message vide."
      });
    }

    let conversationId = Number(req.body.conversationId);

    let conversation = conversationId
      ? db.prepare(`
          SELECT * FROM conversations
          WHERE id = ? AND user_id = ?
        `).get(conversationId, req.user.id)
      : null;

    if (!conversation) {
      const result = db.prepare(`
        INSERT INTO conversations (user_id, title)
        VALUES (?, ?)
      `).run(req.user.id, message.slice(0, 60));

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

    db.transaction(() => {
      saveMessage.run(conversationId, "user", message);
      saveMessage.run(conversationId, "assistant", reply);
    })();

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
   GEMINI : GÉNÉRATION D'IMAGES
========================================================= */

app.post("/api/images/generate", requireAuth, async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: "La clé Gemini n'est pas configurée."
      });
    }

    const prompt = cleanText(req.body.prompt, 1500);

    if (!prompt) {
      return res.status(400).json({
        error: "Décris l'image à créer."
      });
    }

    const endpoint =
      `https://generativelanguage.googleapis.com/v1beta/models/` +
      `${encodeURIComponent(GEMINI_IMAGE_MODEL)}:generateContent`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);

    let response;
    let data;

    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `Crée une image correspondant à cette description : ${prompt}`
            }]
          }],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"]
          }
        }),
        signal: controller.signal
      });

      data = await response.json();
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      console.error("Gemini Image API:", data);

      return res.status(502).json({
        error: data.error?.message ||
          "Le service de génération d'images a rencontré une erreur."
      });
    }

    const parts = data.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find((part) => part.inlineData?.data);

    if (!imagePart) {
      return res.status(502).json({
        error: "Aucune image n'a été renvoyée par Gemini."
      });
    }

    res.json({
      image: {
        mimeType: imagePart.inlineData.mimeType || "image/png",
        data: imagePart.inlineData.data
      },
      text: parts
        .filter((part) => part.text)
        .map((part) => part.text)
        .join("")
    });
  } catch (error) {
    console.error("Image generation:", error);

    res.status(500).json({
      error: error.name === "AbortError"
        ? "La génération prend trop de temps."
        : error.message || "Problème lors de la génération d'image."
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
    return res.status(400).json({
      error: "Message vide."
    });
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

    if (!tokenPart) {
      return next(new Error("Non connecté."));
    }

    const token = decodeURIComponent(
      tokenPart.slice(COOKIE_NAME.length + 1)
    );

    const decoded = jwt.verify(token, SESSION_SECRET);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ? AND banned = 0"
    ).get(decoded.id);

    if (!user) {
      return next(new Error("Compte indisponible."));
    }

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

  emitUserUpdate(updated.id);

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

    const allowed = [
      "member",
      "premium",
      "moderator",
      "developer"
    ];

    if (!Number.isInteger(id) || id < 1 || !allowed.includes(role)) {
      return res.status(400).json({
        error: "Identifiant ou rôle invalide."
      });
    }

    const target = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    if (!target) {
      return res.status(404).json({
        error: "Utilisateur introuvable."
      });
    }

    if (target.role === "developer" && req.user.id !== target.id) {
      return res.status(403).json({
        error: "Modification d'un autre développeur interdite."
      });
    }

    db.transaction(() => {
      db.prepare(
        "UPDATE users SET role = ? WHERE id = ?"
      ).run(role, id);

      const roleBadges = [
        "member",
        "premium",
        "moderator",
        "developer"
      ];

      for (const badge of roleBadges) {
        db.prepare(
          "DELETE FROM badges WHERE user_id = ? AND badge = ?"
        ).run(id, badge);
      }

      db.prepare(`
        INSERT OR IGNORE INTO badges (user_id, badge)
        VALUES (?, ?)
      `).run(id, role);
    })();

    const updated = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    emitUserUpdate(id);

    res.json({
      user: publicUser(updated)
    });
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

    if (!Number.isInteger(id) || id < 1 ||
        !allowed.includes(badge) ||
        !["add", "remove"].includes(action)) {
      return res.status(400).json({
        error: "Paramètres invalides."
      });
    }

    const target = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(id);

    if (!target) {
      return res.status(404).json({
        error: "Utilisateur introuvable."
      });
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

    emitUserUpdate(id);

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
  const parts = cleanText(command, 500).split(/\s+/);
  const action = (parts.shift() || "").toLowerCase();
  const username = parts.shift();
  const rest = parts.join(" ");

  switch (action) {
    case "/help":
      return [
        "Commandes VersoGPT :",
        "/help",
        "/stats",
        "/online",
        "/temps",
        "/joueur pseudo",
        "/userinfo pseudo",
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
        "/maintenance on",
        "/maintenance off",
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

    case "/clear":
      return "Commande reçue. Efface l'affichage du chat dans l'interface.";

    case "/maintenance": {
      const state = (username || "").toLowerCase();

      if (!["on", "off"].includes(state)) {
        return "Utilisation : /maintenance on ou /maintenance off";
      }

      setSetting("maintenance", state === "on" ? "1" : "0");

      io.emit("community:announcement", {
        message: state === "on"
          ? "Maintenance activée."
          : "Maintenance désactivée.",
        content: state === "on"
          ? "Maintenance activée."
          : "Maintenance désactivée."
      });

      return state === "on"
        ? "Mode maintenance activé."
        : "Mode maintenance désactivé.";
    }

    case "/announce": {
      const message = [username, rest].filter(Boolean).join(" ");

      if (!message) {
        return "Utilisation : /announce message";
      }

      db.prepare(`
        INSERT INTO announcements (content) VALUES (?)
      `).run(message);

      io.emit("community:announcement", {
        message,
        content: message,
        createdAt: new Date().toISOString()
      });

      return "Annonce envoyée.";
    }

    case "/joueur":
    case "/userinfo": {
      if (!username) {
        return `Utilisation : ${action} pseudo`;
      }

      const user = findUser(username);

      if (!user) return "Utilisateur introuvable.";

      return JSON.stringify({
        ...publicUser(user),
        banned: Boolean(user.banned),
        mutedUntil: user.muted_until || 0
      });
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
      if (!username) {
        return `Utilisation : ${action} pseudo`;
      }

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

        db.prepare(
          "UPDATE users SET role = ? WHERE id = ?"
        ).run(role, user.id);

        const badge = role === "premium" ? "premium" : "member";

        db.prepare(`
          DELETE FROM badges
          WHERE user_id = ? AND badge IN ('premium', 'member')
        `).run(user.id);

        db.prepare(`
          INSERT OR IGNORE INTO badges (user_id, badge)
          VALUES (?, ?)
        `).run(user.id, badge);

        emitUserUpdate(user.id);

        return `${username} : rôle ${role}.`;
      }

      if (action === "/ban") {
        db.prepare(
          "UPDATE users SET banned = 1 WHERE id = ?"
        ).run(user.id);

        emitUserUpdate(user.id);

        return `${username} a été banni. ${rest}`;
      }

      if (action === "/unban") {
        db.prepare(
          "UPDATE users SET banned = 0 WHERE id = ?"
        ).run(user.id);

        emitUserUpdate(user.id);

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

        emitUserUpdate(user.id);

        return `${username} est muet pendant ${minutes} minutes.`;
      }

      if (action === "/unmute") {
        db.prepare(
          "UPDATE users SET muted_until = 0 WHERE id = ?"
        ).run(user.id);

        emitUserUpdate(user.id);

        return `${username} n'est plus muet.`;
      }

      if (action === "/role") {
        const role = rest.split(/\s+/)[0];
        const allowed = [
          "member",
          "premium",
          "moderator",
          "developer"
        ];

        if (!allowed.includes(role)) {
          return "Rôle invalide.";
        }

        if (role === "developer" && user.id !== actor.id) {
          return "Tu ne peux pas donner le rôle développeur à un autre compte.";
        }

        db.prepare(
          "UPDATE users SET role = ? WHERE id = ?"
        ).run(role, user.id);

        emitUserUpdate(user.id);

        return `Rôle de ${username} : ${role}.`;
      }

      if (action === "/badge" || action === "/unbadge") {
        const badge = rest.split(/\s+/)[0];

        const allowed = [
          "member",
          "premium",
          "developer",
          "moderator",
          "verified",
          "early"
        ];

        if (!allowed.includes(badge)) {
          return "Badge invalide.";
        }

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

        emitUserUpdate(user.id);

        return `Badge ${badge} mis à jour pour ${username}.`;
      }

      return "Commande inconnue.";
    }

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

      res.json({
        ok: true,
        result,
        message: result
      });
    } catch (error) {
      console.error("Commande développeur:", error);

      res.status(500).json({
        error: "Erreur de commande."
      });
    }
  }
);

/* =========================================================
   MAINTENANCE
========================================================= */

app.use("/api", (req, res, next) => {
  const maintenance = getSetting("maintenance", "0") === "1";

  const allowedDuringMaintenance = [
    "/dev/login",
    "/dev/command",
    "/dev/stats",
    "/dev/users"
  ];

  if (
    maintenance &&
    !allowedDuringMaintenance.some((route) =>
      req.path.startsWith(route)
    )
  ) {
    return res.status(503).json({
      error: "VersoGPT est temporairement en maintenance."
    });
  }

  next();
});

/* =========================================================
   ERREURS ET PAGE D'ACCUEIL
========================================================= */

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use("/api", (req, res) => {
  res.status(404).json({
    error: "Route API introuvable."
  });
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
  console.log("Images :", GEMINI_IMAGE_MODEL);
  console.log("-------------------------------------");
});

process.on("SIGTERM", () => {
  console.log("Arrêt du serveur...");
  io.close();
  db.close();
  server.close(() => process.exit(0));
});



