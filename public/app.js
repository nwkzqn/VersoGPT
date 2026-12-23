
"use strict";

const $ = (selector) => document.querySelector(selector);

const messagesEl = $("#messages");
const welcomeEl = $("#welcome");
const input = $("#messageInput");
const form = $("#chatForm");
const historyList = $("#historyList");
const imageInput = $("#imageInput");
const attachmentPreview = $("#attachmentPreview");

let conversations = loadHistory();
let currentId = null;
let messages = [];
let attachment = null;
let busy = false;
let devToken = sessionStorage.getItem("verso_dev_token") || null;

let profile = loadProfile();

function loadHistory() {
  try {
    const data = JSON.parse(localStorage.getItem("verso_history") || "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function loadProfile() {
  try {
    const data = JSON.parse(localStorage.getItem("verso_profile") || "null");
    return {
      pseudo: typeof data?.pseudo === "string" ? data.pseudo : ""
    };
  } catch {
    return { pseudo: "" };
  }
}

function saveProfile() {
  localStorage.setItem("verso_profile", JSON.stringify(profile));
}

function askPseudo() {
  if (profile.pseudo) return;

  let pseudo = prompt("Bienvenue sur VersoGPT ! Choisis ton pseudo :");

  while (!pseudo || !pseudo.trim()) {
    pseudo = prompt("Entre un pseudo pour continuer :");
  }

  profile.pseudo = pseudo.trim().slice(0, 20);
  saveProfile();
}

askPseudo();

// HISTORIQUE

function saveHistory() {
  try {
    localStorage.setItem(
      "verso_history",
      JSON.stringify(conversations.slice(0, 40))
    );
  } catch {
    console.warn("Impossible de sauvegarder l'historique.");
  }
}

function newId() {
  return Date.now().toString(36) +
    Math.random().toString(36).slice(2, 7);
}

function newChat() {
  currentId = newId();
  messages = [];
  attachment = null;

  input.value = "";
  input.style.height = "auto";
  attachmentPreview.replaceChildren();
  imageInput.value = "";

  messagesEl.replaceChildren();
  welcomeEl.hidden = false;

  renderHistory();
  input.focus();
}

function renderHistory() {
  historyList.replaceChildren();

  conversations.forEach(conversation => {
    const button = document.createElement("button");

    button.className = "history-item" +
      (conversation.id === currentId ? " active" : "");

    button.textContent = conversation.title || "Nouvelle conversation";

    button.addEventListener("click", () => {
      loadConversation(conversation.id);
    });

    historyList.appendChild(button);
  });
}

function loadConversation(id) {
  const conversation = conversations.find(item => item.id === id);
  if (!conversation) return;

  currentId = id;
  messages = conversation.messages || [];

  messagesEl.replaceChildren();
  welcomeEl.hidden = messages.length > 0;

  messages.forEach(message => {
    addMessage(message.role, message.content);
  });

  renderHistory();
  closeSidebar();
}

function saveConversation() {
  if (!messages.length) return;

  let conversation = conversations.find(item => item.id === currentId);

  if (!conversation) {
    conversation = {
      id: currentId || newId(),
      title: "Nouvelle conversation",
      messages: []
    };

    currentId = conversation.id;
    conversations.unshift(conversation);
  }

  const firstUser = messages.find(message => message.role === "user");

  if (firstUser) {
    const text = typeof firstUser.content === "string"
      ? firstUser.content
      : firstUser.content.find(part => part.type === "text")?.text || "Image";

    conversation.title = text.slice(0, 42) || "Nouvelle conversation";
  }

  // Ne pas sauvegarder les images en base64 dans le stockage local.
  conversation.messages = messages.map(message => ({
    role: message.role,
    content: typeof message.content === "string"
      ? message.content
      : message.content
          .filter(part => part.type === "text")
          .map(part => ({
            type: "text",
            text: part.text
          }))
  }));

  conversations = conversations.slice(0, 40);

  saveHistory();
  renderHistory();
}

// AFFICHAGE DU TEXTE

function appendFormattedText(container, value) {
  const text = String(value || "");

  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(
        document.createTextNode(text.slice(lastIndex, match.index))
      );
    }

    const token = match[0];
    let element;

    if (token.startsWith("**")) {
      element = document.createElement("strong");
      element.textContent = token.slice(2, -2);
    } else if (token.startsWith("`")) {
      element = document.createElement("code");
      element.textContent = token.slice(1, -1);
    } else {
      element = document.createElement("em");
      element.textContent = token.slice(1, -1);
    }

    container.appendChild(element);
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    container.appendChild(
      document.createTextNode(text.slice(lastIndex))
    );
  }

  container.style.whiteSpace = "pre-wrap";
}

function addMessage(role, content) {
  const row = document.createElement("div");
  row.className = `message ${role}`;

  const body = document.createElement("div");
  body.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = role === "user" ? profile.pseudo : "VersoGPT";

  body.appendChild(label);

  if (typeof content === "string") {
    const text = document.createElement("div");
    appendFormattedText(text, content);
    body.appendChild(text);
  } else if (Array.isArray(content)) {
    content.forEach(part => {
      if (part.type === "text") {
        const text = document.createElement("div");
        appendFormattedText(text, part.text);
        body.appendChild(text);
      }

      if (part.type === "image_url") {
        const img = document.createElement("img");
        img.src = part.image_url.url;
        img.alt = "Image envoyée";
        img.loading = "lazy";
        body.appendChild(img);
      }
    });
  }

  row.appendChild(body);
  messagesEl.appendChild(row);

  welcomeEl.hidden = true;
  scrollToBottom();

  return body;
}

function addGeneratedImage(src) {
  const row = document.createElement("div");
  row.className = "message assistant";

  const body = document.createElement("div");
  body.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const img = document.createElement("img");
  img.src = src;
  img.alt = "Image générée par VersoGPT";
  img.loading = "lazy";

  body.append(label, img);
  row.appendChild(body);
  messagesEl.appendChild(row);

  welcomeEl.hidden = true;
  scrollToBottom();
}

function scrollToBottom() {
  const area = $("#chatArea");
  area.scrollTop = area.scrollHeight;
}

function showError(message) {
  addMessage("assistant", message);
}

// INDICATEUR DE CHARGEMENT

function addLoading() {
  const row = document.createElement("div");
  row.className = "message assistant loading-message";

  const body = document.createElement("div");
  body.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const text = document.createElement("div");
  text.textContent = "Je réfléchis…";

  body.append(label, text);
  row.appendChild(body);
  messagesEl.appendChild(row);

  scrollToBottom();
  return row;
}

// COMMANDES DU CHAT

function handleLocalCommand(text) {
  const command = text.trim().toLowerCase();

  if (command === "/devmodenw") {
    unlockDev();
    return true;
  }

  if (command === "/new") {
    newChat();
    return true;
  }

  if (command === "/help") {
    showError(
      "Commandes disponibles :\n/new : nouveau chat\n/help : afficher cette aide\n/devmodenw : accès développeur"
    );
    return true;
  }

  return false;
}

// ENVOI DES MESSAGES

async function sendMessage(text) {
  if (busy) return;

  const cleanText = text.trim();

  if (!cleanText && !attachment) return;

  if (cleanText && handleLocalCommand(cleanText)) {
    input.value = "";
    return;
  }

  busy = true;
  $("#sendButton").disabled = true;

  if (!currentId) currentId = newId();

  const content = [];

  if (cleanText) {
    content.push({
      type: "text",
      text: cleanText
    });
  }

  if (attachment) {
    content.push({
      type: "image_url",
      image_url: { url: attachment }
    });
  }

  const userContent = content.length === 1 &&
    content[0].type === "text"
      ? cleanText
      : content;

  messages.push({
    role: "user",
    content: userContent
  });

  addMessage("user", userContent);

  attachment = null;
  attachmentPreview.replaceChildren();
  imageInput.value = "";

  input.value = "";
  input.style.height = "auto";

  const loading = addLoading();

  try {
    // Limiter le contexte envoyé pour réduire le temps de traitement.
    const recentMessages = messages.slice(-12);

    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: recentMessages,
        pseudo: profile.pseudo
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur.");
    }

    if (typeof data.reply !== "string" || !data.reply.trim()) {
      throw new Error("VersoGPT n'a pas renvoyé de réponse.");
    }

    messages.push({
      role: "assistant",
      content: data.reply
    });

    loading.remove();
    addMessage("assistant", data.reply);
    saveConversation();

  } catch (error) {
    loading.remove();
    showError(error.message || "Impossible de contacter VersoGPT.");
  } finally {
    busy = false;
    $("#sendButton").disabled = false;
    input.focus();
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  sendMessage(input.value);
});

// MODE DÉVELOPPEUR

async function unlockDev() {
  const code = prompt("Code d'accès développeur :");

  if (!code) return;

  try {
    const response = await fetch("/api/dev/unlock", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Accès refusé.");
    }

    devToken = data.token;
    sessionStorage.setItem("verso_dev_token", devToken);

    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");

    $("#devPanel").hidden = false;
    $("#devStatsButton").hidden = true;

    showModal("devModal");
    await loadDevStats();

  } catch (error) {
    showError(error.message);
  }
}

async function devRequest(endpoint, body = null) {
  if (!devToken) {
    throw new Error("Accès développeur verrouillé.");
  }

  const options = {
    method: body ? "POST" : "GET",
    headers: {
      "Authorization": `Bearer ${devToken}`,
      "Content-Type": "application/json"
    }
  };

  if (body) options.body = JSON.stringify(body);

  const response = await fetch(endpoint, options);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || "Commande refusée.");
  }

  return data;
}

async function loadDevStats() {
  if (!devToken) {
    $("#devStatus").textContent = "Accès verrouillé";
    $("#devPanel").hidden = true;
    $("#devStatsButton").hidden = false;
    $("#devStats").textContent = "";
    return;
  }

  try {
    const data = await devRequest("/api/dev/stats");

    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");
    $("#devPanel").hidden = false;
    $("#devStatsButton").hidden = true;

    $("#devStats").textContent = JSON.stringify(data, null, 2);

  } catch (error) {
    devToken = null;
    sessionStorage.removeItem("verso_dev_token");

    $("#devStatus").textContent = error.message;
    $("#devStatus").classList.remove("unlocked");
    $("#devPanel").hidden = true;
    $("#devStatsButton").hidden = false;
    $("#devStats").textContent = "";
  }
}

async function executeDevCommand() {
  const commandInput = $("#devCommandInput");
  const command = commandInput.value.trim();

  if (!command) return;

  $("#devStats").textContent = "Exécution…";

  try {
    const data = await devRequest("/api/dev/command", { command });

    $("#devStats").textContent = typeof data.result === "string"
      ? data.result
      : JSON.stringify(data, null, 2);

    commandInput.value = "";

  } catch (error) {
    $("#devStats").textContent = error.message;
  }
}

// PANELS

function showModal(id) {
  const modal = $("#" + id);
  if (modal) modal.classList.add("open");
}

function closeModal(id) {
  const modal = $("#" + id);
  if (modal) modal.classList.remove("open");
}

function closeSidebar() {
  $("#sidebar").classList.remove("open");
  $("#overlay").style.display = "none";
}

// NAVIGATION

$("#newChat").addEventListener("click", newChat);

$("#premiumButton").addEventListener("click", () => {
  showModal("premiumModal");
});

$("#devButton").addEventListener("click", () => {
  showModal("devModal");
  loadDevStats();
});

$("#devStatsButton").addEventListener("click", unlockDev);

$("#devCommandButton").addEventListener("click", executeDevCommand);

$("#devCommandInput").addEventListener("keydown", event => {
  if (event.key === "Enter") executeDevCommand();
});

$("#openSidebar").addEventListener("click", () => {
  $("#sidebar").classList.add("open");
  $("#overlay").style.display = "block";
});

$("#closeSidebar").addEventListener("click", closeSidebar);
$("#overlay").addEventListener("click", closeSidebar);

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => {
    closeModal(button.dataset.close);
  });
});

document.querySelectorAll(".suggestion").forEach(button => {
  button.addEventListener("click", () => {
    input.value = button.dataset.prompt;
    sendMessage(input.value);
  });
});

// AJOUT D'IMAGES

$("#attachButton").addEventListener("click", () => {
  imageInput.click();
});

imageInput.addEventListener("change", () => {
  const file = imageInput.files[0];
  if (!file) return;

  const allowedTypes = [
    "image/png",
    "image/jpeg",
    "image/webp"
  ];

  if (!allowedTypes.includes(file.type) ||
      file.size > 4 * 1024 * 1024) {
    showError("Choisis une image PNG, JPG ou WebP de 4 Mo maximum.");
    imageInput.value = "";
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    attachment = reader.result;
    attachmentPreview.replaceChildren();

    const img = document.createElement("img");
    img.src = attachment;
    img.alt = "Aperçu de l'image";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Retirer l'image";

    remove.addEventListener("click", () => {
      attachment = null;
      attachmentPreview.replaceChildren();
      imageInput.value = "";
    });

    attachmentPreview.append(img, remove);
  };

  reader.onerror = () => {
    showError("Impossible de lire cette image.");
  };

  reader.readAsDataURL(file);
});

// GÉNÉRATION D'IMAGES

$("#generateButton").addEventListener("click", async () => {
  const prompt = input.value.trim();

  if (!prompt) {
    showError("Écris une description pour ton image.");
    return;
  }

  if (busy) return;

  busy = true;
  $("#generateButton").disabled = true;

  const loading = addLoading();

  try {
    const response = await fetch("/api/images", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Génération impossible.");
    }

    if (!data.image) {
      throw new Error("Aucune image reçue.");
    }

    loading.remove();
    addGeneratedImage(data.image);

    input.value = "";
    input.style.height = "auto";

  } catch (error) {
    loading.remove();
    showError(error.message);
  } finally {
    busy = false;
    $("#generateButton").disabled = false;
    input.focus();
  }
});

// ZONE DE TEXTE

input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
});

input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});

// INITIALISATION

renderHistory();
newChat();

if (devToken) {
  loadDevStats();
}
