
"use strict";

// ==========================================
// VERSOGPT — APPLICATION COMPLETE
// Compatible avec ton index.html et ton CSS
// ==========================================

let messages = [];
let chats = [];
let activeChatId = null;
let attachment = null;
let isSending = false;
let developerMode = false;

const STORAGE_KEY = "versogpt_chats";
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const $ = selector => document.querySelector(selector);

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatText(value) {
  let text = escapeHTML(value);

  text = text.replace(/```([\s\S]*?)```/g, (_, code) =>
    `<pre><code>${code.trim()}</code></pre>`
  );

  text = text.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*(.*?)\*/g, "<em>$1</em>");
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");

  return text
    .split(/\n{2,}/)
    .map(part => `<p>${part.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

// ==========================================
// AFFICHAGE DES MESSAGES
// ==========================================

function addMessage(role, content) {
  const container = $("#messages");
  if (!container) return;

  const welcome = $("#welcome");
  if (welcome) welcome.style.display = "none";

  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "user" : "assistant"}`;

  const contentBox = document.createElement("div");
  contentBox.className = "message-content";

  contentBox.innerHTML = formatText(content);

  message.appendChild(contentBox);
  container.appendChild(message);

  const chatArea = $("#chatArea");
  if (chatArea) {
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  return message;
}

function addGeneratedImage(imageData) {
  const message = addMessage("assistant", "Voici ton image :");

  if (!message) return;

  const image = document.createElement("img");
  image.src = imageData;
  image.alt = "Image générée par VersoGPT";
  image.loading = "lazy";

  message.querySelector(".message-content").appendChild(image);
}

// ==========================================
// HISTORIQUE ET CONVERSATIONS
// ==========================================

function saveChats() {
  try {
    const safeChats = chats.map(chat => ({
      id: chat.id,
      title: chat.title,
      messages: chat.messages.map(message => ({
        role: message.role,
        content: message.content
      }))
    }));

    localStorage.setItem(STORAGE_KEY, JSON.stringify(safeChats));
  } catch (error) {
    console.warn("Historique non sauvegardé :", error);
  }
}

function loadChats() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");

    if (Array.isArray(saved)) {
      chats = saved;
    }
  } catch {
    chats = [];
  }

  renderHistory();
}

function renderHistory() {
  const list = $("#historyList");
  if (!list) return;

  list.innerHTML = "";

  chats.slice().reverse().forEach(chat => {
    const button = document.createElement("button");

    button.className = "history-item";
    button.textContent = chat.title || "Nouvelle conversation";

    button.addEventListener("click", () => {
      openChat(chat.id);
    });

    list.appendChild(button);
  });
}

function createChat() {
  const chat = {
    id: Date.now().toString(),
    title: "Nouvelle conversation",
    messages: []
  };

  chats.push(chat);
  activeChatId = chat.id;
  messages = [];

  saveChats();
  renderHistory();
  renderMessages();

  return chat;
}

function getActiveChat() {
  return chats.find(chat => chat.id === activeChatId);
}

function saveCurrentMessages() {
  const chat = getActiveChat();
  if (!chat) return;

  chat.messages = messages.map(message => ({
    role: message.role,
    content: message.content
  }));

  const firstUserMessage = messages.find(message => message.role === "user");

  if (firstUserMessage && chat.title === "Nouvelle conversation") {
    chat.title = firstUserMessage.content.slice(0, 35);
  }

  saveChats();
  renderHistory();
}

function openChat(id) {
  const chat = chats.find(item => item.id === id);
  if (!chat) return;

  activeChatId = id;
  messages = chat.messages.map(message => ({ ...message }));

  renderMessages();
  renderHistory();
}

function renderMessages() {
  const container = $("#messages");
  const welcome = $("#welcome");

  if (!container) return;

  container.innerHTML = "";

  if (welcome) {
    welcome.style.display = messages.length ? "none" : "";
  }

  messages.forEach(message => {
    const element = addMessage(message.role, message.content);

    if (message.image && element) {
      const image = document.createElement("img");
      image.src = message.image;
      image.alt = "Image jointe";
      element.querySelector(".message-content").appendChild(image);
    }
  });
}

function clearCurrentChat() {
  messages = [];

  const chat = getActiveChat();
  if (chat) chat.messages = [];

  const container = $("#messages");
  if (container) container.innerHTML = "";

  const welcome = $("#welcome");
  if (welcome) welcome.style.display = "";

  saveChats();
}

// ==========================================
// ENVOI DES MESSAGES
// ==========================================

async function sendMessage() {
  if (isSending) return;

  const input = $("#messageInput");
  const button = $("#sendButton");

  if (!input) return;

  const text = input.value.trim();

  if (!text && !attachment) return;

  if (!activeChatId) createChat();

  // Commandes développeur
  if (text.startsWith("/") && !attachment) {
    input.value = "";

    if (text === "/devmodenw") {
      await unlockDev();
      return;
    }

    if (text === "/clear") {
      clearCurrentChat();
      return;
    }

    if (developerMode) {
      await versogptDevCommand(text);
      return;
    }
  }

  const userMessage = {
    role: "user",
    content: text || "Regarde cette image."
  };

  if (attachment) {
    userMessage.image = attachment;
  }

  messages.push(userMessage);

  addMessage("user", userMessage.content);

  if (attachment) {
    const image = document.createElement("img");
    image.src = attachment;
    image.alt = "Image jointe";

    const last = $("#messages")?.lastElementChild;
    last?.querySelector(".message-content")?.appendChild(image);
  }

  input.value = "";
  input.style.height = "auto";

  const sentAttachment = attachment;
  attachment = null;
  renderAttachmentPreview();

  isSending = true;
  if (button) button.disabled = true;

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        messages: messages.slice(-12)
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur.");
    }

    const answer = data.answer || "Je n'ai pas reçu de réponse.";

    messages.push({
      role: "assistant",
      content: answer
    });

    addMessage("assistant", answer);
    saveCurrentMessages();

  } catch (error) {
    console.error("Erreur du chat :", error);

    addMessage(
      "assistant",
      "Désolé, je rencontre un problème de connexion. Réessaie dans un instant."
    );

    // Ne pas conserver une demande qui a échoué comme réponse valide.
    messages.pop();
    saveCurrentMessages();

  } finally {
    isSending = false;
    if (button) button.disabled = false;
    input.focus();
  }
}

// ==========================================
// PIECES JOINTES
// ==========================================

function renderAttachmentPreview() {
  const preview = $("#attachmentPreview");
  if (!preview) return;

  preview.innerHTML = "";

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
    renderAttachmentPreview();
  });

  preview.append(image, remove);
}

async function handleImageFile(file) {
  if (!file) return;

  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    addMessage("assistant", "Format accepté : PNG, JPG ou WEBP.");
    return;
  }

  if (file.size > MAX_IMAGE_SIZE) {
    addMessage("assistant", "Cette image dépasse la limite de 5 Mo.");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    attachment = reader.result;
    renderAttachmentPreview();
  };

  reader.onerror = () => {
    addMessage("assistant", "Impossible de lire cette image.");
  };

  reader.readAsDataURL(file);
}

// ==========================================
// GENERATION D'IMAGES
// ==========================================

async function versogptGenerateImage() {
  const input = $("#messageInput");
  const button = $("#generateButton");

  const prompt = input?.value.trim();

  if (!prompt) {
    addMessage("assistant", "Écris une description de l'image à créer.");
    return;
  }

  if (isSending) return;

  isSending = true;
  if (button) button.disabled = true;

  addMessage("user", "Génère une image : " + prompt);

  if (input) input.value = "";

  try {
    const response = await fetch("/api/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok || !data.image) {
      throw new Error(data.error || "Génération impossible.");
    }

    addGeneratedImage(data.image);

  } catch (error) {
    console.error("Erreur image :", error);

    addMessage(
      "assistant",
      "La génération d'images rencontre actuellement un problème. Notre créateur travaille à résoudre ce problème. Merci de patienter !"
    );

  } finally {
    isSending = false;
    if (button) button.disabled = false;
  }
}

// ==========================================
// PANNEAUX ET MENUS
// ==========================================

function openModal(id) {
  const modal = document.getElementById(id);
  const overlay = $("#overlay");

  if (modal) modal.classList.add("open");
  if (overlay) overlay.style.display = "block";
}

function closeModals() {
  document.querySelectorAll(".modal.open").forEach(modal => {
    modal.classList.remove("open");
  });

  const overlay = $("#overlay");
  if (overlay) overlay.style.display = "none";
}

function openSidebar() {
  $("#sidebar")?.classList.add("open");
}

function closeSidebar() {
  $("#sidebar")?.classList.remove("open");
}

// ==========================================
// MODE DEVELOPPEUR
// ==========================================

async function checkDeveloperSession() {
  try {
    const response = await fetch("/api/me", {
      credentials: "same-origin"
    });

    const data = await response.json();

    developerMode = data.developer === true;

    const panel = $("#devPanel");
    if (panel) panel.hidden = !developerMode;

    return developerMode;

  } catch {
    developerMode = false;
    return false;
  }
}

async function unlockDev() {
  const password = prompt("Mot de passe développeur :");
  if (!password) return;

  try {
    const response = await fetch("/api/dev/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ password })
    });

    const data = await response.json();

    if (!response.ok) {
      alert(data.error || "Connexion refusée.");
      return;
    }

    developerMode = true;

    const panel = $("#devPanel");
    if (panel) panel.hidden = false;

    const status = $("#devStatus");
    if (status) {
      status.textContent = "Accès développeur activé";
      status.classList.add("unlocked");
    }

    openModal("devModal");

    addMessage(
      "assistant",
      "Bonjour, Grand Maître Développeur. Que puis-je faire pour vous ?"
    );

  } catch (error) {
    console.error(error);
    alert("Impossible de contacter le serveur.");
  }
}

async function versogptDevCommand(command) {
  if (!developerMode) {
    addMessage("assistant", "Accès développeur refusé.");
    return;
  }

  if (command === "/clear") {
    clearCurrentChat();
    return;
  }

  try {
    const response = await fetch("/api/dev/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ command })
    });

    const data = await response.json();

    const output = $("#devStats");

    if (output) {
      output.textContent = JSON.stringify(data, null, 2);
    }

    addMessage(
      "assistant",
      response.ok
        ? JSON.stringify(data, null, 2)
        : data.error || "Erreur de commande."
    );

  } catch (error) {
    console.error(error);
    addMessage("assistant", "Erreur de connexion au serveur.");
  }
}

async function versogptDevLogout() {
  try {
    await fetch("/api/dev/logout", {
      method: "POST",
      credentials: "same-origin"
    });
  } finally {
    developerMode = false;

    const panel = $("#devPanel");
    if (panel) panel.hidden = true;

    closeModals();
  }
}

async function loadDevStats() {
  if (!developerMode) return;

  try {
    const response = await fetch("/api/dev/stats", {
      credentials: "same-origin"
    });

    const data = await response.json();

    const output = $("#devStats");
    if (output) {
      output.textContent = JSON.stringify(data, null, 2);
    }
  } catch {
    const output = $("#devStats");
    if (output) output.textContent = "Impossible de charger les statistiques.";
  }
}

// ==========================================
// INITIALISATION DES EVENEMENTS
// ==========================================

function setupEvents() {
  $("#chatForm")?.addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
  });

  $("#messageInput")?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  $("#messageInput")?.addEventListener("input", event => {
    event.target.style.height = "auto";
    event.target.style.height =
      Math.min(event.target.scrollHeight, 160) + "px";
  });

  $("#attachButton")?.addEventListener("click", () => {
    $("#imageInput")?.click();
  });

  $("#imageInput")?.addEventListener("change", event => {
    handleImageFile(event.target.files?.[0]);
    event.target.value = "";
  });

  $("#generateButton")?.addEventListener("click", versogptGenerateImage);

  $("#newChat")?.addEventListener("click", () => {
    createChat();
    closeSidebar();
  });

  $("#openSidebar")?.addEventListener("click", openSidebar);
  $("#closeSidebar")?.addEventListener("click", closeSidebar);
  $("#overlay")?.addEventListener("click", () => {
    closeSidebar();
    closeModals();
  });

  $("#premiumButton")?.addEventListener("click", () => {
    openModal("premiumModal");
  });

  $("#devButton")?.addEventListener("click", async () => {
    if (!developerMode) {
      await unlockDev();
    } else {
      openModal("devModal");
    }
  });

  $("#devStatsButton")?.addEventListener("click", loadDevStats);
  $("#devLogoutButton")?.addEventListener("click", versogptDevLogout);

  $("#devCommandButton")?.addEventListener("click", () => {
    const input = $("#devCommandInput");
    const command = input?.value.trim();

    if (!command) return;

    versogptDevCommand(command);
    input.value = "";
  });

  $("#devCommandInput")?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("#devCommandButton")?.click();
    }
  });

  document.querySelectorAll("[data-close]").forEach(button => {
    button.addEventListener("click", closeModals);
  });

  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      const prompt = button.dataset.prompt;
      const input = $("#messageInput");

      if (input && prompt) {
        input.value = prompt;
        input.focus();
      }
    });
  });
}

// ==========================================
// DEMARRAGE
// ==========================================

document.addEventListener("DOMContentLoaded", async () => {
  loadChats();

  if (!chats.length) {
    createChat();
  } else {
    activeChatId = chats[chats.length - 1].id;
    openChat(activeChatId);
  }

  setupEvents();
  await checkDeveloperSession();

  fetch("/api/status")
    .then(response => response.json())
    .then(data => {
      const status = $("#connectionStatus");

      if (status) {
        status.textContent = data.aiConfigured
          ? "Assistant IA connecté"
          : "IA non configurée";
      }
    })
    .catch(() => {
      const status = $("#connectionStatus");
      if (status) status.textContent = "Connexion indisponible";
    });
});
