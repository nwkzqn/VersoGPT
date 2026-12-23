
"use strict";

/* =========================================
   VERSOGPT V90.0
   Assistant IA + communauté + profils
========================================= */

const API = {
  config: "/api/config",
  chat: "/api/chat",
  image: "/api/image",
  me: "/api/me",
  devLogin: "/api/dev/login",
  devStats: "/api/dev/stats",
  community: "/api/community",
  communityMessages: "/api/community/messages"
};

const state = {
  messages: [],
  isSending: false,
  isGenerating: false,
  developer: false,
  user: null,
  communityMessages: [],
  communityOnline: [],
  communityConnected: false,
  pollTimer: null
};

const $ = (selector) => document.querySelector(selector);

const elements = {
  chat: $("#chatMessages"),
  input: $("#messageInput"),
  send: $("#sendButton"),
  image: $("#generateButton"),
  upload: $("#fileInput"),
  profile: $("#profileButton"),
  history: $("#historyList"),
  community: $("#communityMessages"),
  communityInput: $("#communityInput"),
  communitySend: $("#communitySend"),
  online: $("#onlineMembers"),
  devButton: $("#devButton")
};

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function getBadge(role) {
  const badges = {
    member: { text: "● MEMBRE", symbol: "●", color: "member" },
    premium: { text: "◆ PREMIUM", symbol: "◆", color: "premium" },
    developer: { text: "⚡ DÉVELOPPEUR", symbol: "⚡", color: "developer" }
  };

  return badges[role] || badges.member;
}

function renderBadge(role) {
  const badge = getBadge(role);
  return `<span class="user-badge badge-${badge.color}">
    ${badge.text}
  </span>`;
}

function renderMessage(message) {
  const role = message.role || "member";

  return `
    <article class="message">
      <div class="message-header">
        <strong>${escapeHTML(message.username || "Membre")}</strong>
        ${renderBadge(role)}
      </div>
      <div class="message-content">
        ${escapeHTML(message.content || "")}
      </div>
    </article>
  `;
}

function addAIMessage(content) {
  state.messages.push({ role: "assistant", content });
  renderAIChat();
  saveHistory();
}

function addUserMessage(content) {
  state.messages.push({ role: "user", content });
  renderAIChat();
  saveHistory();
}

function renderAIChat() {
  if (!elements.chat) return;

  elements.chat.innerHTML = state.messages.map(message => `
    <article class="message ${message.role === "user" ? "own-message" : "ai-message"}">
      <strong>${message.role === "user" ? "Vous" : "VersoGPT"}</strong>
      <div>${escapeHTML(message.content).replace(/\n/g, "<br>")}</div>
    </article>
  `).join("");

  elements.chat.scrollTop = elements.chat.scrollHeight;
}

function saveHistory() {
  try {
    localStorage.setItem(
      "versogpt_history",
      JSON.stringify(state.messages.slice(-100))
    );
  } catch (error) {
    console.warn("Historique non sauvegardé", error);
  }
}

function loadHistory() {
  try {
    state.messages = JSON.parse(
      localStorage.getItem("versogpt_history") || "[]"
    );
    renderAIChat();
  } catch {
    state.messages = [];
  }
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || data.message || "Erreur serveur");
  }

  return data;
}

/* =========================================
   ASSISTANT IA
========================================= */

async function sendMessage() {
  if (state.isSending || !elements.input) return;

  const content = elements.input.value.trim();
  if (!content) return;

  state.isSending = true;
  elements.input.value = "";

  addUserMessage(content);

  if (elements.send) elements.send.disabled = true;

  try {
    const data = await apiRequest(API.chat, {
      method: "POST",
      body: JSON.stringify({
        messages: state.messages.slice(-20)
      })
    });

    const answer = data.reply || data.response || data.text;

    if (!answer) throw new Error("Réponse IA vide");

    addAIMessage(answer);
  } catch (error) {
    addAIMessage("Une erreur est survenue : " + error.message);
  } finally {
    state.isSending = false;
    if (elements.send) elements.send.disabled = false;
    elements.input.focus();
  }
}

/* =========================================
   GÉNÉRATION D'IMAGES
========================================= */

async function generateImage() {
  if (state.isGenerating) return;

  const prompt = elements.input?.value.trim();
  if (!prompt) {
    alert("Écris une description de ton image.");
    return;
  }

  state.isGenerating = true;

  if (elements.image) elements.image.disabled = true;

  try {
    const data = await apiRequest(API.image, {
      method: "POST",
      body: JSON.stringify({ prompt })
    });

    if (!data.image) throw new Error("Aucune image reçue.");

    const image = document.createElement("img");
    image.src = data.image;
    image.alt = "Image générée par VersoGPT";
    image.className = "generated-image";

    elements.chat?.appendChild(image);

    elements.input.value = "";
  } catch (error) {
    addAIMessage("Impossible de générer l'image : " + error.message);
  } finally {
    state.isGenerating = false;
    if (elements.image) elements.image.disabled = false;
  }
}

/* =========================================
   PROFIL ET BADGES
========================================= */

async function loadProfile() {
  try {
    const data = await apiRequest(API.me);

    state.user = data.user || data;
    state.developer = state.user.role === "developer";

    const name = $("#profileName");
    const badge = $("#profileBadge");

    if (name) name.textContent = state.user.username || "Membre";

    if (badge) {
      badge.innerHTML = renderBadge(state.user.role);
    }

    if (elements.devButton) {
      elements.devButton.hidden = !state.developer;
    }
  } catch (error) {
    console.warn("Profil indisponible", error);
  }
}

/* =========================================
   COMMANDES
========================================= */

const commands = {
  "/help": () => [
    "Commandes VersoGPT :",
    "/help - afficher les commandes",
    "/clear - effacer la discussion",
    "/reset - réinitialiser la conversation",
    "/profil - afficher le profil",
    "/joueur - informations du joueur",
    "/stats - statistiques",
    "/historique - historique",
    "/version - version du site",
    "/ping - tester le serveur",
    "/pr - informations Premium",
    "/bypr - aperçu Premium",
    "/nwmodepr - mode Premium",
    "/devmodenw - espace développeur sécurisé"
  ].join("\n"),

  "/clear": () => {
    state.messages = [];
    renderAIChat();
    saveHistory();
    return "Discussion effacée.";
  },

  "/reset": () => {
    state.messages = [];
    renderAIChat();
    saveHistory();
    return "Conversation réinitialisée.";
  },

  "/profil": () => {
    return state.user
      ? `Profil : ${state.user.username}\nGrade : ${state.user.role}`
      : "Profil non disponible.";
  },

  "/joueur": () => {
    return state.user
      ? `Joueur : ${state.user.username}\nGrade : ${state.user.role}`
      : "Connecte-toi pour afficher ton profil.";
  },

  "/version": () => "VersoGPT V90.0",

  "/ping": () => "VersoGPT est connecté à son interface."
};

function handleCommand(text) {
  const command = text.split(/\s+/)[0].toLowerCase();

  if (commands[command]) {
    addUserMessage(text);
    addAIMessage(commands[command]());
    return true;
  }

  if (command === "/stats") {
    addUserMessage(text);
    addAIMessage("Les statistiques seront disponibles avec le serveur communautaire.");
    return true;
  }

  if (command === "/historique") {
    addUserMessage(text);
    addAIMessage("Ton historique est conservé dans ce navigateur.");
    return true;
  }

  if (command === "/pr" || command === "/bypr" || command === "/nwmodepr") {
    addUserMessage(text);
    addAIMessage(
      state.user?.role === "premium"
        ? "Ton compte possède le grade Premium."
        : "Tu ne possèdes pas actuellement le grade Premium."
    );
    return true;
  }

  if (command === "/devmodenw") {
    addUserMessage(text);

    if (state.developer) {
      addAIMessage("Espace développeur autorisé.");
    } else {
      addAIMessage("Accès développeur réservé aux comptes autorisés.");
    }

    return true;
  }

  return false;
}

/* =========================================
   CHAT COMMUNAUTAIRE
========================================= */

function renderCommunity() {
  if (!elements.community) return;

  elements.community.innerHTML = state.communityMessages
    .map(renderMessage)
    .join("");

  elements.community.scrollTop = elements.community.scrollHeight;
}

function renderOnlineMembers() {
  if (!elements.online) return;

  elements.online.innerHTML = state.communityOnline.map(user => `
    <div class="online-member">
      <span class="online-dot"></span>
      <strong>${escapeHTML(user.username)}</strong>
      ${renderBadge(user.role)}
    </div>
  `).join("");
}

async function loadCommunity() {
  try {
    const data = await apiRequest(API.community);

    state.communityMessages = data.messages || [];
    state.communityOnline = data.online || [];
    state.communityConnected = true;

    renderCommunity();
    renderOnlineMembers();
  } catch (error) {
    state.communityConnected = false;
    console.warn("Chat communautaire indisponible", error);
  }
}

async function sendCommunityMessage() {
  const input = elements.communityInput;
  if (!input) return;

  const content = input.value.trim();
  if (!content) return;

  input.value = "";

  try {
    await apiRequest(API.communityMessages, {
      method: "POST",
      body: JSON.stringify({ content })
    });

    await loadCommunity();
  } catch (error) {
    alert("Message non envoyé : " + error.message);
    input.value = content;
  }
}

function startCommunity() {
  loadCommunity();

  if (state.pollTimer) clearInterval(state.pollTimer);

  // Actualisation temporaire par interrogation du serveur.
  // Pour le vrai temps réel, ajouter Socket.IO côté serveur.
  state.pollTimer = setInterval(loadCommunity, 4000);
}

/* =========================================
   INITIALISATION
========================================= */

function initialize() {
  loadHistory();
  loadProfile();
  startCommunity();

  elements.send?.addEventListener("click", sendMessage);

  elements.input?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();

      const text = elements.input.value.trim();

      if (text.startsWith("/") && handleCommand(text)) {
        elements.input.value = "";
      } else {
        sendMessage();
      }
    }
  });

  elements.image?.addEventListener("click", generateImage);

  elements.communitySend?.addEventListener(
    "click",
    sendCommunityMessage
  );

  elements.communityInput?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendCommunityMessage();
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize);
} else {
  initialize();
}
