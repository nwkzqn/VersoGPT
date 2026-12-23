
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "8mb" }));

app.use("/api", rateLimit({
  windowMs: 60000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;

const TEXT_MODEL =
  process.env.GROQ_TEXT_MODEL || "llama-3.3-70b-versatile";

const VISION_MODEL =
  process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    service: "VersoGPT",
    aiConfigured: Boolean(GROQ_API_KEY)
  });
});

app.post("/api/chat", async (req, res) => {
  const { messages, pseudo } = req.body || {};

  if (!GROQ_API_KEY) {
    return res.status(503).json({
      error: "L'IA n'est pas configurée sur Render."
    });
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({
      error: "Aucun message reçu."
    });
  }

  if (typeof pseudo !== "string" || !pseudo.trim()) {
    return res.status(400).json({
      error: "Pseudo manquant."
    });
  }

  if (JSON.stringify(messages).length > 7500000) {
    return res.status(413).json({
      error: "Conversation trop volumineuse."
    });
  }

  const cleanMessages = [];

  let hasImage = false;

  for (const item of messages.slice(-12)) {
    if (!item || !["user", "assistant"].includes(item.role)) {
      continue;
    }

    if (typeof item.content === "string") {
      cleanMessages.push({
        role: item.role,
        content: item.content.slice(0, 12000)
      });
      continue;
    }

    if (item.role === "user" && Array.isArray(item.content)) {
      const parts = [];

      for (const part of item.content) {
        if (part.type === "text" && typeof part.text === "string") {
          parts.push({
            type: "text",
            text: part.text.slice(0, 12000)
          });
        }

        if (part.type === "image_url") {
          const url = part.image_url?.url;

          if (
            typeof url !== "string" ||
            !/^data:image\/(png|jpeg|webp);base64,/.test(url) ||
            url.length > 7000000
          ) {
            return res.status(400).json({
              error: "Image invalide."
            });
          }

          parts.push({
            type: "image_url",
            image_url: { url }
          });

          hasImage = true;
        }
      }

      if (parts.length) {
        cleanMessages.push({
          role: "user",
          content: parts
        });
      }
    }
  }

  if (!cleanMessages.some(m => m.role === "user")) {
    return res.status(400).json({
      error: "Aucun message utilisateur valide."
    });
  }

  cleanMessages.unshift({
    role: "system",
    content:
      "Tu es VersoGPT, un assistant polyvalent, naturel et respectueux. " +
      "Tu comprends le français courant, les abréviations SMS, " +
      "les fautes de frappe, l'humour et le second degré. " +
      "Tu aides pour les cours, les explications, les traductions, " +
      "les résumés, la rédaction, les calculs et la programmation. " +
      "Tu peux analyser les images envoyées. Réponds dans la langue " +
      "de l'utilisateur. Sois clair, précis et honnête."
  });

  try {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: hasImage ? VISION_MODEL : TEXT_MODEL,
          messages: cleanMessages,
          max_completion_tokens: 1200,
          temperature: 0.7
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("Groq:", result.error?.message || response.status);
      return res.status(502).json({
        error: "Erreur du fournisseur IA. Réessaie plus tard."
      });
    }

    const reply = result.choices?.[0]?.message?.content;

    if (!reply) {
      return res.status(502).json({
        error: "L'IA n'a pas renvoyé de réponse."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: "Impossible de contacter le service IA."
    });
  }
});

// La génération d'images sera raccordée à un fournisseur dédié.
app.post("/api/images", (req, res) => {
  res.status(501).json({
    error: "La génération d'images n'est pas encore configurée."
  });
});

// Ne jamais accorder les droits développeur avec un simple pseudo.
app.use("/api/dev", (req, res) => {
  res.status(403).json({
    error: "Le panneau développeur sécurisé est en préparation."
  });
});

app.listen(PORT, () => {
  console.log("VersoGPT lancé sur le port " + PORT);
});
