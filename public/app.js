
"use strict";

/* =========================================
   VERSOGPT — APP.JS
   Compatible avec ton index.html et style.css
========================================= */

const API = {
  chat: "/api/chat",
  image: "/api/image",
  config: "/api/config",
  me: "/api/me",
  login: "/api/dev/login",
  logout: "/api/dev/logout",
  stats: "/api/dev/stats",
  command: "/api/dev/command"
};

const STORAGE = {
  messages: "versogpt_messages_v4",
  history: "versogpt_history_v4",
  profile: "versogpt_profile_v4"
};

let messages = [];
let attachment = null;
let isSending = false;
let isGenerating = false;
let developerMode = false;
let currentRole = "player";

/* =========================================
   ÉLÉMENTS HTML
========================================= */

const $ = selector => document.querySelector(selector);

const elements = {
  sidebar: $("#sidebar"),
  overlay: $("#overlay"),
  historyList: $("#historyList"),
  chatArea: $("#chatArea"),
  welcome: $("#welcome"),
  messages: $("#messages"),
  chatForm: $("#chatForm"),
  messageInput: $("#messageInput"),
  sendButton: $("#sendButton"),
  imageInput: $("#imageInput"),
  attachButton: $("#attachButton"),
  attachmentPreview: $("#attachmentPreview"),
  generateButton: $("#generateButton"),
  connectionStatus: $("#connectionStatus"),
  premiumButton: $("#premiumButton"),
  devButton: $("#devButton"),
  premiumModal: $("#premiumModal"),
  devModal: $("#devModal"),
  premiumStatus: $("#premiumStatus"),
  devStatus: $("#devStatus"),
  devPanel: $("#devPanel"),
  devStats: $("#devStats"),
  devStatsButton: $("#devStatsButton"),
  devCommandInput: $("#devCommandInput"),
  devCommandButton: $("#devCommandButton")
};

/* =========================================
   OUTILS
========================================= */

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatText(text) {
  let safe = escapeHTML(text);

  safe = safe.replace(
    /```([\s\S]*?)```/g,
    (_, code) => `<pre><code>${code}</code></pre>`
  );

  safe = safe.replace(
    /`([^`]+)`/g,
    "<code>$1</code>"
  );

  safe = safe.replace(
    /\*\*(.*?)\*\*/g,
    "<strong>$1</strong>"
  );

  safe = safe.replace(
    /\*(.*?)\*/g,
    "<em>$1</em>"
  );

  safe = safe.replace(/\n/g, "<br>");

  return safe;
}

function setStatus(text) {
  if (elements.connectionStatus) {
    elements.connectionStatus.textContent = text;
  }
}

function saveMessages() {
  try {
    localStorage.setItem(STORAGE.messages, JSON.stringify(messages));
  } catch (error) {
    console.warn("Historique non sauvegardé:", error);
  }
}

function loadMessages() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE.messages) || "[]"
    );

    messages = Array.isArray(saved)
      ? saved.slice(-100)
      : [];
  } catch {
    messages = [];
  }
}

function saveHistory() {
  try {
    const history = messages
      .filter(message => message.role === "user")
      .map(message => message.content)
      .slice(-30);

    localStorage.setItem(STORAGE.history, JSON.stringify(history));
    renderHistory();
  } catch (error) {
    console.warn("Historique indisponible:", error);
  }
}

/* =========================================
   BADGES DE RÔLE
========================================= */

function createRoleBadge(role) {
  if (role === "developer") {
    return '<span class="role-badge developer">DÉVELOPPEUR</span>';
  }

  if (role === "premium") {
    return '<span class="role-badge premium">PREMIUM</span>';
  }

  return "";
}

function updateRole(role) {
  currentRole = role;

  developerMode = role === "developer";

  if (elements.devButton) {
    elements.devButton.hidden = !developerMode;
  }
}

/* =========================================
   AFFICHAGE DES MESSAGES
========================================= */

function addMessage(role, content, options = {}) {
  const message = {
    role,
    content: String(content || ""),
    image: options.image || null,
    date: Date.now()
  };

  messages.push(message);
  messages = messages.slice(-100);

  renderMessages();
  saveMessages();
  saveHistory();

  return message;
}

function renderMessages() {
  if (!elements.messages) return;

  elements.messages.innerHTML = "";

  const hasMessages = messages.length > 0;

  if (elements.welcome) {
    elements.welcome.style.display = hasMessages ? "none" : "";
  }

  messages.forEach(message => {
    const wrapper = document.createElement("div");

    wrapper.className =
      "message " +
      (message.role === "user" ? "user" : "assistant");

    const content = document.createElement("div");
    content.className = "message-content";

    const label = document.createElement("div");
    label.className = "message-label";

    label.textContent =
      message.role === "user" ? "Toi" : "VersoGPT";

    const text = document.createElement("div");
    text.innerHTML = formatText(message.content);

    content.appendChild(label);
    content.appendChild(text);

    if (message.image) {
      const image = document.createElement("img");

      image.src = message.image;
      image.alt = "Image jointe";
      image.loading = "lazy";

      content.appendChild(image);
    }

    wrapper.appendChild(content);
    elements.messages.appendChild(wrapper);
  });

  scrollToBottom();
}

function addGeneratedImage(imageData) {
  const wrapper = document.createElement("div");
  wrapper.className = "message assistant";

  const content = document.createElement("div");
  content.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const title = document.createElement("p");
  title.textContent = "Voici ton image :";

  const image = document.createElement("img");
  image.src = imageData;
  image.alt = "Image générée par VersoGPT";

  content.append(label, title, image);
  wrapper.appendChild(content);

  elements.messages.appendChild(wrapper);

  if (elements.welcome) {
    elements.welcome.style.display = "none";
  }

  scrollToBottom();
}

function scrollToBottom() {
  if (!elements.chatArea) return;

  requestAnimationFrame(() => {
    elements.chatArea.scrollTop =
      elements.chatArea.scrollHeight;
  });
}

/* =========================================
   HISTORIQUE
========================================= */

function renderHistory() {
  if (!elements.historyList) return;

  let history = [];

  try {
    history = JSON.parse(
      localStorage.getItem(STORAGE.history) || "[]"
    );
  } catch {
    history = [];
  }

  elements.historyList.innerHTML = "";

  history.slice().reverse().forEach((item, index) => {
    const button = document.createElement("button");

    button.className = "history-item";
    button.textContent = item.slice(0, 45);

    button.addEventListener("click", () => {
      elements.messageInput.value = item;
      elements.messageInput.focus();
      closeSidebar();
    });

    elements.historyList.appendChild(button);
  });
}

/* =========================================
   NOUVELLE CONVERSATION
========================================= */

function clearConversation() {
  messages = [];
  attachment = null;

  saveMessages();
  renderMessages();
  renderAttachment();

  if (elements.messageInput) {
    elements.messageInput.value = "";
  }
}

/* =========================================
   MENU LATÉRAL
========================================= */

function openSidebar() {
  elements.sidebar?.classList.add("open");
}

function closeSidebar() {
  elements.sidebar?.classList.remove("open");
}

function openModal(id) {
  document.querySelectorAll(".modal").forEach(modal => {
    modal.classList.remove("open");
  });

  const modal = document.getElementById(id);

  if (modal) modal.classList.add("open");

  if (elements.overlay) {
    elements.overlay.style.display = "block";
  }
}

function closeModals() {
  document.querySelectorAll(".modal").forEach(modal => {
    modal.classList.remove("open");
  });

  if (elements.overlay) {
    elements.overlay.style.display = "";
  }
}

/* =========================================
   PIÈCE JOINTE
========================================= */

function renderAttachment() {
  if (!elements.attachmentPreview) return;

  elements.attachmentPreview.innerHTML = "";

  if (!attachment) return;

  const image = document.createElement("img");
  image.src = attachment;
  image.alt = "Aperçu de la pièce jointe";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "×";
  remove.title = "Retirer l'image";

  remove.addEventListener("click", () => {
    attachment = null;
    renderAttachment();
  });

  elements.attachmentPreview.append(image, remove);
}

function handleImageSelection(file) {
  if (!file) return;

  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    addMessage("assistant", "Format accepté : PNG, JPG ou WebP.");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    addMessage("assistant", "Ton image est trop volumineuse. Maximum : 5 Mo.");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    attachment = reader.result;
    renderAttachment();
  };

  reader.onerror = () => {
    addMessage("assistant", "Impossible de lire cette image.");
  };

  reader.readAsDataURL(file);
}

/* =========================================
   CHAT IA
========================================= */

async function sendMessage(textOverride = null) {
  if (isSending) return;

  const text = String(
    textOverride ?? elements.messageInput?.value ?? ""
  ).trim();

  if (!text && !attachment) return;

  if (text.startsWith("/")) {
    const handled = await handleLocalCommand(text);

    if (handled) {
      if (elements.messageInput) {
        elements.messageInput.value = "";
      }
      return;
    }
  }

  const sentAttachment = attachment;

  messages.push({
    role: "user",
    content: text,
    image: sentAttachment,
    date: Date.now()
  });

  attachment = null;

  if (elements.messageInput) {
    elements.messageInput.value = "";
  }

  renderAttachment();
  renderMessages();
  saveMessages();

  isSending = true;

  if (elements.sendButton) {
    elements.sendButton.disabled = true;
  }

  setStatus("Réponse en cours...");

  try {
    const response = await fetch(API.chat, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "same-origin",
      body: JSON.stringify({
        messages: messages.slice(-15).map(message => ({
          role: message.role,
          content: message.content,
          image: message.image
        }))
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur.");
    }

    if (!data.reply) {
      throw new Error("Réponse vide.");
    }

    messages.push({
      role: "assistant",
      content: data.reply,
      date: Date.now()
    });

    messages = messages.slice(-100);

    renderMessages();
    saveMessages();
    saveHistory();

    setStatus("Assistant IA");
  } catch (error) {
    console.error("Erreur chat:", error);

    addMessage(
      "assistant",
      "Je rencontre un problème de connexion. Réessaie dans un instant."
    );

    setStatus("Connexion momentanément indisponible");
  } finally {
    isSending = false;

    if (elements.sendButton) {
      elements.sendButton.disabled = false;
    }

    elements.messageInput?.focus();
  }
}

/* =========================================
   GÉNÉRATION D'IMAGES
========================================= */

async function generateImage() {
  if (isGenerating) return;

  const prompt = elements.messageInput?.value.trim();

  if (!prompt) {
    addMessage(
      "assistant",
      "Décris l'image que tu souhaites créer."
    );
    return;
  }

  isGenerating = true;

  if (elements.generateButton) {
    elements.generateButton.disabled = true;
    elements.generateButton.textContent = "Création en cours...";
  }

  setStatus("Création de ton image...");

  try {
    const response = await fetch(API.image, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "same-origin",
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok || !data.image) {
      throw new Error("Image indisponible");
    }

    addMessage("user", "Génère une image : " + prompt);
    addGeneratedImage(data.image);

    elements.messageInput.value = "";
    setStatus("Assistant IA");
  } catch (error) {
    console.error("Génération d'image:", error);

    addMessage(
      "assistant",
      "La génération d'images rencontre actuellement un problème. Notre créateur travaille à résoudre ce problème. Merci de patienter !"
    );

    setStatus("Assistant IA");
  } finally {
    isGenerating = false;

    if (elements.generateButton) {
      elements.generateButton.disabled = false;
      elements.generateButton.textContent = "✧ Générer une image";
    }
  }
}

/* =========================================
   COMMANDES LOCALES
========================================= */

async function handleLocalCommand(command) {
  const normalized = command.trim().toLowerCase();

  if (normalized === "/clear") {
    clearConversation();
    return true;
  }

  if (normalized === "/dev" || normalized === "/devmodenw") {
    if (developerMode) {
      openModal("devModal");
      return true;
    }

    unlockDev();
    return true;
  }

  if (normalized === "/pr") {
    if (!developerMode) return false;

    await executeDevCommand("/pr");
    return true;
  }

  if (normalized === "/temps" ||
      normalized === "/joueur" ||
      normalized === "/bypr" ||
      normalized === "/nwmodepr") {
    if (!developerMode) return false;

    await executeDevCommand(normalized);
    return true;
  }

  return false;
}

/* =========================================
   AUTHENTIFICATION DÉVELOPPEUR
========================================= */

async function checkDeveloperSession() {
  try {
    const response = await fetch(API.me, {
      credentials: "same-origin"
    });

    const data = await response.json();

    if (data.authenticated && data.role === "developer") {
      updateRole("developer");

      if (elements.devStatus) {
        elements.devStatus.textContent = "Accès développeur confirmé.";
        elements.devStatus.classList.add("unlocked");
      }

      if (elements.devPanel) {
        elements.devPanel.hidden = false;
      }

      if (elements.devStatsButton) {
        elements.devStatsButton.hidden = true;
      }
    } else {
      updateRole("player");
    }
  } catch (error) {
    console.warn("Vérification développeur impossible:", error);
    updateRole("player");
  }
}

async function unlockDev() {
  const password = prompt("Mot de passe développeur :");

  if (!password) return;

  try {
    const response = await fetch(API.login, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "same-origin",
      body: JSON.stringify({ password })
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "Connexion refusée.");
    }

    await checkDeveloperSession();

    if (!developerMode) {
      throw new Error("Session développeur non confirmée.");
    }

    openModal("devModal");

    addMessage(
      "assistant",
      "Bonjour, Grand Maître Développeur. Que puis-je faire pour vous ?"
    );
  } catch (error) {
    alert(error.message || "Impossible d'ouvrir le panel.");
  }
}

async function logoutDeveloper() {
  try {
    await fetch(API.logout, {
      method: "POST",
      credentials: "same-origin"
    });
  } catch (error) {
    console.error(error);
  }

  updateRole("player");
  closeModals();

  if (elements.devStatus) {
    elements.devStatus.textContent = "Accès verrouillé";
    elements.devStatus.classList.remove("unlocked");
  }

  if (elements.devPanel) {
    elements.devPanel.hidden = true;
  }
}

/* =========================================
   COMMANDES DÉVELOPPEUR
========================================= */

async function executeDevCommand(command) {
  if (!developerMode) {
    addMessage("assistant", "Accès développeur nécessaire.");
    return;
  }

  try {
    const response = await fetch(API.command, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      credentials: "same-origin",
      body: JSON.stringify({ command })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Commande refusée.");
    }

    if (elements.devStats) {
      elements.devStats.textContent =
        data.result || JSON.stringify(data, null, 2);
    }
  } catch (error) {
    if (elements.devStats) {
      elements.devStats.textContent = error.message;
    }
  }
}

async function loadDeveloperStats() {
  if (!developerMode) return;

  try {
    const response = await fetch(API.stats, {
      credentials: "same-origin"
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Statistiques indisponibles.");
    }

    if (elements.devStats) {
      elements.devStats.textContent =
        "Temps serveur : " + data.uptime + " secondes\n" +
        "Mémoire utilisée : " +
        Math.round(data.memory / 1024 / 1024) + " Mo\n" +
        "Base de données : " +
        (data.databaseConfigured ? "Configurée" : "Non configurée") + "\n" +
        "Comptes enregistrés : " +
        (data.registeredUsers ?? "Indisponible") + "\n" +
        "Comptes Premium : " +
        (data.premiumUsers ?? "Indisponible");
    }
  } catch (error) {
    if (elements.devStats) {
      elements.devStats.textContent = error.message;
    }
  }
}

/* =========================================
   PANEL PREMIUM
========================================= */

function openPremium() {
  openModal("premiumModal");

  if (elements.premiumStatus) {
    elements.premiumStatus.textContent =
      currentRole === "premium" || currentRole === "developer"
        ? "Statut Premium confirmé."
        : "Premium non activé";
  }
}

/* =========================================
   CONFIGURATION DES ÉVÉNEMENTS
========================================= */

function setupEvents() {
  elements.chatForm?.addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
  });

  elements.messageInput?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  elements.attachButton?.addEventListener("click", () => {
    elements.imageInput?.click();
  });

  elements.imageInput?.addEventListener("change", event => {
    handleImageSelection(event.target.files?.[0]);
    event.target.value = "";
  });

  elements.generateButton?.addEventListener("click", generateImage);

  $("#newChat")?.addEventListener("click", () => {
    clearConversation();
    closeSidebar();
  });

  $("#openSidebar")?.addEventListener("click", openSidebar);
  $("#closeSidebar")?.addEventListener("click", closeSidebar);

  elements.overlay?.addEventListener("click", () => {
    closeSidebar();
    closeModals();
  });

  elements.premiumButton?.addEventListener("click", openPremium);

  elements.devButton?.addEventListener("click", () => {
    if (developerMode) {
      openModal("devModal");
    } else {
      unlockDev();
    }
  });

  document.querySelectorAll("[data-close]").forEach(button => {
    button.addEventListener("click", () => {
      closeModals();
    });
  });

  elements.devStatsButton?.addEventListener("click", () => {
    if (developerMode) {
      loadDeveloperStats();
    } else {
      unlockDev();
    }
  });

  elements.devCommandButton?.addEventListener("click", async () => {
    const command = elements.devCommandInput?.value.trim();

    if (!command) return;

    await executeDevCommand(command);

    if (elements.devCommandInput) {
      elements.devCommandInput.value = "";
    }
  });

  elements.devCommandInput?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      elements.devCommandButton?.click();
    }
  });

  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      const prompt = button.dataset.prompt;

      if (elements.messageInput) {
        elements.messageInput.value = prompt || "";
      }

      sendMessage(prompt);
    });
  });
}

/* =========================================
   DÉMARRAGE
========================================= */

async function initVersoGPT() {
  loadMessages();
  renderMessages();
  renderHistory();
  setupEvents();

  await checkDeveloperSession();

  try {
    const response = await fetch(API.config);
    const config = await response.json();

    if (!config.configured) {
      setStatus("IA non configurée");
    } else {
      setStatus("Assistant IA");
    }
  } catch {
    setStatus("Vérification de connexion impossible");
  }
}

document.addEventListener("DOMContentLoaded", initVersoGPT);
