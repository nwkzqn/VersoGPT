
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");

const app = express();

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(compression());
app.use(express.json({ limit: "15mb" }));

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.use("/api/", limiter);

const SYSTEM_PROMPT = `
Tu es VersoGPT, un assistant IA polyvalent.
Tu réponds principalement en français.
Tu comprends le langage familier, les abréviations,
les fautes de frappe, l'humour et le second degré.
Tu peux aider en programmation, mathématiques,
traduction, rédaction, explications et discussions.
Tu es naturel, précis, utile et sympathique.
Tu tiens compte du contexte de la conversation.
`;

app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    service: "VersoGPT",
    provider: "Google Gemini",
    aiConfigured: Boolean(API_KEY),
    model: MODEL
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(503).json({
        error: "Clé Gemini non configurée sur Render."
      });
    }

    const messages = Array.isArray(req.body.messages)
      ? req.body.messages.slice(-12)
      : [];

    if (!messages.length) {
      return res.status(400).json({
        error: "Aucun message reçu."
      });
    }

    const contents = [];

    for (const msg of messages) {
      const role = msg.role === "assistant"
        ? "model"
        : "user";

      let parts = [];

      if (typeof msg.content === "string") {
        parts.push({ text: msg.content });
      } else if (Array.isArray(msg.content)) {
        for (const item of msg.content) {
          if (item.type === "text" && item.text) {
            parts.push({ text: item.text });
          }

          if (item.type === "image_url") {
            const url = item.image_url?.url || "";

            const match = url.match(
              /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/
            );

            if (match) {
              parts.push({
                inline_data: {
                  mime_type: match[1],
                  data: match[2]
                }
              });
            }
          }
        }
      }

      if (parts.length) {
        contents.push({ role, parts });
      }
    }

    contents.unshift({
      role: "user",
      parts: [{ text: SYSTEM_PROMPT }]
    });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          contents,
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 4096
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini error:", data);

      return res.status(response.status).json({
        error: data.error?.message || "Erreur Gemini."
      });
    }

    const answer = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    if (!answer) {
      return res.status(502).json({
        error: "Gemini n'a pas renvoyé de réponse."
      });
    }

    res.json({
      reply: answer,
      response: answer,
      text: answer
    });

  } catch (error) {
    console.error("VersoGPT error:", error);

    res.status(500).json({
      error: "Erreur interne du serveur."
    });
  }
});

app.post("/api/images", (req, res) => {
  res.status(501).json({
    error: "La génération d'images n'est pas encore configurée."
  });
});

app.get("/api/dev/*", (req, res) => {
  res.status(403).json({
    error: "Fonction développeur indisponible."
  });
});

app.listen(PORT, () => {
  console.log(`VersoGPT lancé sur le port ${PORT}`);
});
