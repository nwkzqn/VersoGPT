
"use strict";

const $ = selector => document.querySelector(selector);

const messages = [];

let attachment = null;
let isSending = false;
let developerMode = false;

const profile = {
  pseudo: localStorage.getItem("verso_pseudo") || "Utilisateur"
};

/* ---------------- OUTILS ---------------- */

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
    "<pre><code>$1</code></pre>"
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

  return safe.replace(/\n/g, "<br>");
}

function updateStatus(text) {
  const status = $("#connectionStatus");
  if (status) status.textContent = text;
}

function setSending(value) {
  isSending = value;

  const sendButton = $("#sendButton");
  const generateButton = $("#generateButton");

  if (sendButton) sendButton.disabled = value;
  if (generateButton) generateButton.disabled = value;
}

function scrollToBottom() {
  const area = $("#chatArea");

  if (area) {
    area.scrollTop = area.scrollHeight;
  }
}

/* ---------------- AFFICHAGE DES MESSAGES ---------------- */

function addMessage(role, content) {
  const container = $("#messages");

  if (!container) {
    console.error("Élément #messages introuvable.");
    return;
  }

  const welcome = $("#welcome");
  if (welcome) welcome.style.display = "none";

  const message = document.createElement("div");
  message.className = `message ${role}`;

  const label = document.createElement("div");
  label.className = "message-label";

  label.textContent = role === "user"
    ? profile.pseudo
    : developerMode
      ? "VersoGPT · Développeur"
      : "VersoGPT";

  const box = document.createElement("div");
  box.className = "message-content";
  box.innerHTML = formatText(content);

  message.append(label, box);
  container.appendChild(message);

  scrollToBottom();
}

function addGeneratedImage(src) {
  if (typeof src !== "string" ||
      !/^data:image\/(png|jpeg|webp);base64,/.test(src)) {
    addMessage("assistant", "L'image reçue n'est pas valide.");
    return;
  }

  const container = $("#messages");
  if (!container) return;

  const welcome = $("#welcome");
  if (welcome) welcome.style.display = "none";

  const message = document.createElement("div");
  message.className = "message assistant";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const box = document.createElement("div");
  box.className = "message-content";

  const image = document.createElement("img");
  image.src = src;
  image.alt = "Image générée par VersoGPT";
  image.loading = "lazy";
  image.style.maxWidth = "100%";
  image.style.height = "auto";
  image.style.borderRadius = "12px";

  box.appendChild(image);
  message.append(label, box);
  container.appendChild(message);

  scrollToBottom();
}

/* ---------------- HISTORIQUE ---------------- */

function saveConversation() {
  try {
    const safeMessages = messages.map(message => ({
      role: message.role,
      content: message.content
    }));

    localStorage.setItem(
      "verso_current_messages",
      JSON.stringify(safeMessages)
    );
  } catch (error) {
    console.warn("Impossible de sauvegarder l'historique :", error);
  }
}

function newChat() {
  messages.length = 0;

  const container = $("#messages");
  if (container) container.innerHTML = "";

  const welcome = $("#welcome");
  if (welcome) welcome.style.display = "block";

  saveConversation();
}

function loadConversation() {
  try {
    const saved = JSON.parse(
      localStorage.getItem("verso_current_messages") || "[]"
    );

    if (!Array.isArray(saved)) return;

    for (const item of saved.slice(-50)) {
      if (
        !item ||
        !["user", "assistant"].includes(item.role) ||
        typeof item.content !== "string"
      ) {
        continue;
      }

      messages.push({
        role: item.role,
        content: item.content
      });

      addMessage(item.role, item.content);
    }
  } catch (error) {
    console.warn("Historique invalide :", error);
    messages.length = 0;
  }
}

/* ---------------- REQUÊTES API ---------------- */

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
    throw new Error(
      data.error || `Erreur serveur (${response.status}).`
    );
  }

  return data;
}

/* ---------------- ENVOI DE MESSAGE ---------------- */

async function sendMessage(text = null) {
  if (isSending) return;

  const input = $("#messageInput");
  if (!input) return;

  const content = String(text ?? input.value).trim();

  if (!content && !attachment) return;

  if (content.startsWith("/") &&
      await handleLocalCommand(content)) {
    input.value = "";
    return;
  }

  const userContent = content || "Analyse cette image.";

  const userMessage = {
    role: "user",
    content: userContent
  };

  if (attachment) {
    userMessage.image = attachment;
  }

  addMessage("user", userContent);

  messages.push(userMessage);

  input.value = "";
  saveConversation();

  setSending(true);
  updateStatus("Réflexion...");

  try {
    const data = await apiRequest("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: messages.slice(-12),
        pseudo: profile.pseudo
      })
    });

    const reply = data.reply || "Je n'ai pas reçu de réponse.";

    addMessage("assistant", reply);

    messages.push({
      role: "assistant",
      content: reply
    });

    saveConversation();

  } catch (error) {
    addMessage("assistant", "Erreur : " + error.message);

  } finally {
    attachment = null;

    const preview = $("#attachmentPreview");
    if (preview) preview.innerHTML = "";

    const imageInput = $("#imageInput");
    if (imageInput) imageInput.value = "";

    setSending(false);
    updateStatus("Assistant IA");
  }
}

/* ---------------- GÉNÉRATION D'IMAGES ---------------- */

async function generateImage() {
  if (isSending) return;

  const input = $("#messageInput");
  if (!input) return;

  const prompt = input.value.trim();

  if (!prompt) {
    addMessage(
      "assistant",
      "Décris l'image que tu souhaites créer."
    );
    return;
  }

  if (prompt.length > 1500) {
    addMessage(
      "assistant",
      "Ta description est trop longue. Réduis-la à 1500 caractères maximum."
    );
    return;
  }

  setSending(true);
  updateStatus("Création de ton image...");

  addMessage("user", "Créer une image : " + prompt);

  try {
    const data = await apiRequest("/api/image", {
      method: "POST",
      body: JSON.stringify({ prompt })
    });

    if (!data.image) {
      throw new Error("Le serveur n'a renvoyé aucune image.");
    }

    addGeneratedImage(data.image);
    input.value = "";

  } catch (error) {
    console.error("Génération d'image :", error);

    addMessage(
      "assistant",
      "Impossible de générer l'image : " + error.message
    );

  } finally {
    setSending(false);
    updateStatus("Assistant IA");
  }
}

/* ---------------- COMMANDES LOCALES ---------------- */

async function handleLocalCommand(command) {
  const name = command.trim().split(/\s+/)[0].toLowerCase();

  if (name === "/new" || name === "/clear") {
    newChat();
    return true;
  }

  if (name === "/help") {
    addMessage(
      "assistant",
      "Commandes disponibles :\n" +
      "/new ou /clear : nouveau chat\n" +
      "/help : afficher l'aide\n" +
      "/devmodenw : connexion développeur"
    );

    return true;
  }

  if (name === "/devmodenw") {
    await unlockDev();
    return true;
  }

  const devCommands = [
    "/temps",
    "/dev",
    "/nwmodepr",
    "/joueur",
    "/pr",
    "/bypr"
  ];

  if (devCommands.includes(name)) {
    if (!developerMode) {
      addMessage(
        "assistant",
        "Accès développeur requis. Utilise /devmodenw pour te connecter."
      );
      return true;
    }

    const data = await devRequest("/api/dev/command", {
      command: name
    });

    if (data) {
      addMessage("assistant", data.output || "Commande exécutée.");
    }

    return true;
  }

  return false;
}

/* ---------------- CONNEXION DÉVELOPPEUR ---------------- */

async function unlockDev() {
  const password = prompt("Mot de passe développeur :");

  if (!password) return;

  try {
    const data = await apiRequest("/api/dev/login", {
      method: "POST",
      body: JSON.stringify({ password })
    });

    if (!data.ok) {
      throw new Error("Connexion refusée.");
    }

    developerMode = true;

    const status = $("#devStatus");

    if (status) {
      status.textContent = "Accès développeur activé";
      status.classList.add("unlocked");
    }

    const panel = $("#devPanel");
    if (panel) panel.hidden = false;

    closeModal("devModal");

    addMessage(
      "assistant",
      "Bonjour, Grand Maître Développeur. Que puis-je faire pour vous ?"
    );

    await loadDevStats();

  } catch (error) {
    alert(error.message);
  }
}

async function checkDeveloperSession() {
  try {
    const data = await apiRequest("/api/me");

    developerMode = data.developer === true;

    if (developerMode) {
      const panel = $("#devPanel");
      if (panel) panel.hidden = false;

      const status = $("#devStatus");

      if (status) {
        status.textContent = "Accès développeur activé";
        status.classList.add("unlocked");
      }

      await loadDevStats();
    }
  } catch (error) {
    developerMode = false;
    console.warn("Session développeur non disponible.");
  }
}

async function logoutDeveloper() {
  try {
    await apiRequest("/api/dev/logout", {
      method: "POST",
      body: JSON.stringify({})
    });
  } catch (error) {
    console.warn(error);
  }

  developerMode = false;

  const panel = $("#devPanel");
  if (panel) panel.hidden = true;

  const status = $("#devStatus");
  if (status) {
    status.textContent = "Mode développeur désactivé";
    status.classList.remove("unlocked");
  }
}

/* ---------------- PANEL DÉVELOPPEUR ---------------- */

async function devRequest(endpoint, body = null) {
  if (!developerMode) {
    addMessage("assistant", "Accès développeur requis.");
    return null;
  }

  try {
    return await apiRequest(endpoint, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined
    });

  } catch (error) {
    const output = $("#devStats");

    if (output) {
      output.textContent = error.message;
    }

    return null;
  }
}

async function loadDevStats() {
  const data = await devRequest("/api/dev/stats");

  const output = $("#devStats");

  if (data && output) {
    output.textContent = JSON.stringify(data, null, 2);
  }
}

async function executeDevCommand() {
  const input = $("#devCommandInput");
  if (!input) return;

  const command = input.value.trim();
  if (!command) return;

  const data = await devRequest("/api/dev/command", {
    command
  });

  if (data) {
    const output = $("#devStats");

    if (output) {
      output.textContent = data.output || "Commande terminée.";
    }
  }

  input.value = "";
}

/* ---------------- FENÊTRES ---------------- */

function openModal(id) {
  const element = document.getElementById(id);

  if (element) {
    element.classList.add("open");
  }
}

function closeModal(id) {
  const element = document.getElementById(id);

  if (element) {
    element.classList.remove("open");
  }
}

/* ---------------- PIÈCES JOINTES ---------------- */

function handleImageSelection(event) {
  const file = event.target.files?.[0];

  if (!file) return;

  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    alert("Format non pris en charge.");
    event.target.value = "";
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    alert("L'image doit faire moins de 5 Mo.");
    event.target.value = "";
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    attachment = reader.result;

    const preview = $("#attachmentPreview");
    if (!preview) return;

    preview.innerHTML = "";

    const image = document.createElement("img");
    image.src = attachment;
    image.alt = "Image jointe";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.id = "removeAttachment";

    remove.addEventListener("click", () => {
      attachment = null;
      preview.innerHTML = "";

      const input = $("#imageInput");
      if (input) input.value = "";
    });

    preview.append(image, remove);
  };

  reader.onerror = () => {
    alert("Impossible de lire cette image.");
  };

  reader.readAsDataURL(file);
}

/* ---------------- ÉVÉNEMENTS ---------------- */

function bind(selector, eventName, callback) {
  const element = $(selector);

  if (element) {
    element.addEventListener(eventName, callback);
  }
}

function setupEvents() {
  bind("#chatForm", "submit", event => {
    event.preventDefault();
    sendMessage();
  });

  bind("#newChat", "click", newChat);

  bind("#attachButton", "click", () => {
    $("#imageInput")?.click();
  });

  bind("#imageInput", "change", handleImageSelection);

  bind("#generateButton", "click", generateImage);

  bind("#premiumButton", "click", () => {
    openModal("premiumModal");
  });

  bind("#devButton", "click", () => {
    if (developerMode) {
      const panel = $("#devPanel");

      if (panel) {
        panel.hidden = !panel.hidden;
      }
    } else {
      openModal("devModal");
    }
  });

  bind("#devStatsButton", "click", loadDevStats);
  bind("#devCommandButton", "click", executeDevCommand);
  bind("#devLogoutButton", "click", logoutDeveloper);

  bind("#devCommandInput", "keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      executeDevCommand();
    }
  });

  document.querySelectorAll("[data-close]").forEach(button => {
    button.addEventListener("click", () => {
      closeModal(button.dataset.close);
    });
  });

  bind("#openSidebar", "click", () => {
    $("#sidebar")?.classList.add("open");
  });

  bind("#closeSidebar", "click", () => {
    $("#sidebar")?.classList.remove("open");
  });

  bind("#overlay", "click", () => {
    $("#sidebar")?.classList.remove("open");
  });

  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      sendMessage(button.dataset.prompt || "");
    });
  });

  bind("#messageInput", "keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm")?.requestSubmit();
    }
  });
}

/* ---------------- DÉMARRAGE ---------------- */

document.addEventListener("DOMContentLoaded", async () => {
  setupEvents();
  loadConversation();

  await checkDeveloperSession();

  try {
    const config = await apiRequest("/api/config");

    if (!config.chatConfigured) {
      updateStatus("Configuration IA manquante");
    }
  } catch (error) {
    updateStatus("Serveur indisponible");
  }
});
