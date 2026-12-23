
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://cdnjs.cloudflare.com"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"]
    }
  }
}));

app.use(compression());
app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api/", limiter);

const sessions = new Map();

function getToken(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function requireDev(req, res, next) {
  const token = getToken(req);
  const session = sessions.get(token);

  if (!session || !session.dev) {
    return res.status(403).json({ error: "Accès refusé." });
  }

  next();
}

app.get("/api/status", (req, res) => {
  res.json({
    online: true,
    aiConfigured: Boolean(process.env.OPENAI_API_KEY)
  });
});

app.post("/api/dev/command", (req, res) => {
  const secret = process.env.DEV_PASSWORD;

  if (!secret) {
    return res.status(503).json({
      error: "Le mot de passe développeur n'est pas configuré sur Render."
    });
  }

  if (req.body.command !== secret) {
    return res.status(401).json({ error: "Code incorrect." });
  }

  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { dev: true, createdAt: Date.now() });

  res.json({ success: true, token });
});

app.get("/api/dev/stats", requireDev, (req, res) => {
  res.json({
    activeSessions: sessions.size,
    message: "Espace développeur activé."
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({
        error: "La clé OpenAI manque dans les variables Render."
      });
    }

    const messages = req.body.messages;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "Message manquant." });
    }

    const safeMessages = messages.slice(-20).map(message => {
      if (!["user", "assistant"].includes(message.role)) {
        throw new Error("Rôle de message invalide.");
      }

      if (typeof message.content === "string") {
        return {
          role: message.role,
          content: message.content.slice(0, 12000)
        };
      }

      if (message.role !== "user" || !Array.isArray(message.content)) {
        throw new Error("Contenu invalide.");
      }

      const parts = message.content.slice(0, 5).map(part => {
        if (part.type === "text") {
          return {
            type: "text",
            text: String(part.text || "").slice(0, 12000)
          };
        }

        if (
          part.type === "image_url" &&
          typeof part.image_url?.url === "string" &&
          /^data:image\/(png|jpeg|webp|gif);base64,/.test(part.image_url.url)
        ) {
          return {
            type: "image_url",
            image_url: { url: part.image_url.url }
          };
        }

        throw new Error("Pièce jointe invalide.");
      });

      return { role: "user", content: parts };
    });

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
            content: "Tu es VersoGPT, un assistant utile, clair et respectueux. Réponds dans la langue de l'utilisateur."
          },
          ...safeMessages
        ]
      })
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("OpenAI:", data);
      return res.status(response.status).json({
        error: data.error?.message || "Erreur du fournisseur IA."
      });
    }

    res.json({
      reply: data.choices?.[0]?.message?.content || "Je n'ai pas pu répondre."
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erreur pendant la réponse IA." });
  }
});

app.post("/api/images", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({ error: "Clé OpenAI manquante." });
    }

    const prompt = String(req.body.prompt || "").trim();

    if (!prompt || prompt.length > 2000) {
      return res.status(400).json({ error: "Description d'image invalide." });
    }

    const response = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt,
        size: "1024x1024"
      })
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("Image API:", data);
      return res.status(response.status).json({
        error: data.error?.message || "Génération d'image indisponible."
      });
    }

    res.json({
      image: data.data?.[0]?.b64_json
        ? `data:image/png;base64,${data.data[0].b64_json}`
        : null
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erreur de génération." });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`VersoGPT démarré sur le port ${PORT}`);
});
