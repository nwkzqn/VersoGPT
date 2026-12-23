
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
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;

// Modèle texte et modèle capable d'analyser les images.
const TEXT_MODEL =
  process.env.GROQ_TEXT_MODEL || "openai/gpt-oss-120b";

const VISION_MODEL =
  process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    service: "VersoGPT",
    aiConfigured: Boolean(GROQ_API_KEY)
  });
});

// Profil temporaire : le pseudo est fourni par le navigateur.
// Ce système ne sécurise pas encore les comptes Premium ou Développeur.
app.get("/api/me", (req, res) => {
  res.json({
    user: { email: null, developer: false },
    profile: null
  });
});

app.post("/api/chat", async (req, res) => {
  const { message, image, pseudo, history } = req.body || {};

  if (
    typeof message !== "string" ||
    (!message.trim() && !image)
  ) {
    return res.status(400).json({
      error: "Écris un message ou ajoute une image."
    });
  }

  if (message.length > 12000) {
    return res.status(400).json({
      error: "Ton message est trop long."
    });
  }

  if (typeof pseudo !== "string" || !pseudo.trim()) {
    return res.status(400).json({
      error: "Entre d'abord ton pseudo."
    });
  }

  if (!GROQ_API_KEY) {
    return res.status(503).json({
      error: "L'IA n'est pas configurée sur le serveur."
    });
  }

  if (image && (
    typeof image !== "string" ||
    !/^data:image\/(png|jpeg|webp);base64,/.test(image) ||
    image.length > 7_000_000
  )) {
    return res.status(400).json({
      error: "Image invalide ou trop volumineuse."
    });
  }

  const messages = [{
    role: "system",
    content:
      "Tu es VersoGPT, un assistant polyvalent, naturel, " +
      "utile et respectueux. Tu comprends le français courant, " +
      "les abréviations SMS, les fautes de frappe, l'humour " +
      "et le second degré. Tu peux aider pour les explications, " +
      "les cours, les traductions, les résumés, la rédaction, " +
      "les calculs et la programmation. Réponds dans la langue " +
      "de l'utilisateur. Si une demande est ambiguë, pose une " +
      "question courte. Ne prétends pas avoir effectué une action " +
      "que tu n'as pas faite."
  }];

  // Conserve un peu de contexte si le navigateur en transmet.
  if (Array.isArray(history)) {
    for (const item of history.slice(-10)) {
      if (
        item &&
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      ) {
        messages.push({
          role: item.role,
          content: item.content.slice(0, 4000)
        });
      }
    }
  }

  const userContent = [];

  if (message.trim()) {
    userContent.push({
      type: "text",
      text: message.trim()
    });
  }

  if (image) {
    userContent.push({
      type: "image_url",
      image_url: { url: image }
    });
  }

  messages.push({
    role: "user",
    content: image ? userContent : message.trim()
  });

  try {
    const model = image ? VISION_MODEL : TEXT_MODEL;

    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          messages,
          max_completion_tokens: 1200,
          temperature: 0.7
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error(
        "Erreur Groq:",
        result.error?.message || response.status
      );

      return res.status(502).json({
        error: "Le service IA a rencontré une erreur. Réessaie plus tard."
      });
    }

    const reply =
      result.choices?.[0]?.message?.content;

    if (!reply) {
      return res.status(502).json({
        error: "L'IA n'a pas renvoyé de réponse."
      });
    }

    return res.json({ reply });

  } catch (error) {
    console.error("Erreur serveur:", error);

    return res.status(502).json({
      error: "Impossible de contacter le service IA."
    });
  }
});

// Groq sert ici à discuter et analyser les images,
// pas à générer de nouvelles images.
app.post("/api/images", (req, res) => {
  res.status(501).json({
    error: "La génération d'images n'est pas encore configurée."
  });
});

// Ces fonctions restent désactivées tant qu'une vraie
// authentification et une vérification des paiements ne sont pas installées.
app.use("/api/dev", (req, res) => {
  res.status(403).json({
    error: "Le panneau Développeur sécurisé n'est pas encore configuré."
  });
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
