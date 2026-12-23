
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const { createClient } = require("@supabase/supabase-js");

const app = express();
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));
app.use(compression());
app.use(express.json({ limit: "8mb" }));

app.use("/api", rateLimit({
  windowMs: 60 * 1000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DEV_EMAILS = (process.env.DEV_EMAILS || "")
  .split(",")
  .map(x => x.trim().toLowerCase())
  .filter(Boolean);

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Configuration Supabase manquante.");
  process.exit(1);
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

app.use(express.static("public"));

async function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    return res.status(401).json({ error: "Connexion nécessaire." });
  }

  const { data, error } = await supabase.auth.getUser(token);

  if (error || !data.user || !data.user.email) {
    return res.status(401).json({ error: "Session invalide." });
  }

  req.user = data.user;
  req.isDeveloper = DEV_EMAILS.includes(
    data.user.email.toLowerCase()
  );

  next();
}

function developerOnly(req, res, next) {
  if (!req.isDeveloper) {
    return res.status(403).json({ error: "Accès développeur refusé." });
  }
  next();
}

app.get("/api/status", (req, res) => {
  res.json({ ok: true, service: "VersoGPT" });
});

app.get("/api/me", authenticate, async (req, res) => {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, pseudo, premium, created_at")
    .eq("id", req.user.id)
    .maybeSingle();

  if (error) {
    return res.status(500).json({ error: "Impossible de charger le profil." });
  }

  res.json({
    user: {
      id: req.user.id,
      email: req.user.email,
      developer: req.isDeveloper
    },
    profile: data
  });
});

app.get("/api/dev/players", authenticate, developerOnly, async (req, res) => {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, pseudo, premium, created_at")
    .order("created_at", { ascending: false });

  if (error) {
    return res.status(500).json({ error: "Erreur de chargement des joueurs." });
  }

  res.json({ players: data });
});

app.post("/api/dev/premium", authenticate, developerOnly, async (req, res) => {
  const { userId, premium } = req.body || {};

  if (
    typeof userId !== "string" ||
    typeof premium !== "boolean" ||
    userId === req.user.id
  ) {
    return res.status(400).json({ error: "Demande invalide." });
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({ premium })
    .eq("id", userId)
    .select("id, pseudo, premium")
    .maybeSingle();

  if (error || !data) {
    return res.status(500).json({ error: "Modification impossible." });
  }

  res.json({ player: data });
});

app.get("/api/dev/payments", authenticate, developerOnly, async (req, res) => {
  const { data, error } = await supabase
    .from("premium_payments")
    .select("id, user_id, amount, currency, status, created_at")
    .order("created_at", { ascending: false });

  if (error) {
    return res.status(500).json({ error: "Erreur de chargement des paiements." });
  }

  res.json({ payments: data });
});

app.post("/api/chat", authenticate, async (req, res) => {
  const { message, image } = req.body || {};

  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ error: "Écris un message." });
  }

  if (message.length > 12000) {
    return res.status(400).json({ error: "Message trop long." });
  }

  // Le fournisseur IA doit être configuré dans les variables privées Render.
  if (!process.env.OPENAI_API_KEY) {
    return res.status(503).json({
      error: "Le service IA n'est pas encore configuré."
    });
  }

  const content = [{ type: "text", text: message.trim() }];

  if (image) {
    if (
      typeof image !== "string" ||
      !/^data:image\/(png|jpeg|webp);base64,/.test(image) ||
      image.length > 7_000_000
    ) {
      return res.status(400).json({ error: "Image invalide ou trop volumineuse." });
    }

    content.push({
      type: "image_url",
      image_url: { url: image }
    });
  }

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: "Tu es VersoGPT, un assistant utile, naturel et respectueux. Réponds dans la langue de l'utilisateur."
          },
          { role: "user", content }
        ],
        max_tokens: 1200
      })
    });

    const result = await response.json();

    if (!response.ok) {
      console.error("Erreur fournisseur IA:", result.error?.message || response.status);
      return res.status(502).json({ error: "Le service IA a rencontré une erreur." });
    }

    res.json({
      reply: result.choices?.[0]?.message?.content || "Je n'ai pas pu répondre."
    });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: "Impossible de contacter le service IA." });
  }
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
