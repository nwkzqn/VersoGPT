/* =========================================================
   VERSOGPT V1.3 — APP.JS
   Authentification, IA, images, communauté,
   paramètres, badges et développeur.
========================================================= */

"use strict";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const state = {
  user: null,
  authMode: "login",
  conversationId: null,
  conversations: [],
  messages: [],
  socket: null,
  sending: false,
  generatingImage: false,
  developerUnlocked: false,
  communityIds: new Set(),
  page: "assistant"
};

const BADGES = {
  member: { label: "Membre", color: "#bdbdbd" },
  verified: { label: "Vérifié ✓", color: "#70baff" },
  premium: { label: "✦ Premium", color: "#ffd45c" },
  developer: { label: "◆ Développeur", color: "#b6ff00" },
  moderator: { label: "Modérateur", color: "#ff9d59" },
  early: { label: "Early", color: "#d2a6ff" }
};

const ROLE_NAMES = {
  member: "Membre",
  moderator: "Modérateur",
  premium: "Premium",
  developer: "Développeur"
};

/* =========================================================
   API
========================================================= */

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    }
  });

  let data = {};

  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function post(url, body = {}) {
  return api(url, {
    method: "POST",
    body: JSON.stringify(body)
  });
}

function patch(url, body = {}) {
  return api(url, {
    method: "PATCH",
    body: JSON.stringify(body)
  });
}

function deleteRequest(url, body = null) {
  return api(url, {
    method: "DELETE",
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

/* =========================================================
   UTILITAIRES
========================================================= */

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatTime(timestamp) {
  return new Date(timestamp || Date.now()).toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function toast(message) {
  const element = $("#toast");
  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(() => {
    element.classList.remove("show");
  }, 3000);
}

function initials(name) {
  return (name || "U").trim().slice(0, 1).toUpperCase();
}

function userName(user) {
  return user?.displayName || user?.display_name || user?.username || "Utilisateur";
}

function userBadges(user) {
  const badges = Array.isArray(user?.badges) ? user.badges : [];

  if (!badges.includes("member")) badges.unshift("member");

  if (user?.role === "developer" && !badges.includes("developer")) {
    badges.push("developer");
  }

  if (user?.role === "premium" && !badges.includes("premium")) {
    badges.push("premium");
  }

  return [...new Set(badges)];
}

function badgeHTML(user) {
  return userBadges(user)
    .filter((name) => BADGES[name])
    .map((name) => {
      const badge = BADGES[name];

      return `
        <span class="badge"
          style="
            color:${badge.color};
            border-color:${badge.color}55;
            background:${badge.color}12;
          ">
          ${escapeHTML(badge.label)}
        </span>
      `;
    })
    .join("");
}

function roleName(user) {
  return ROLE_NAMES[user?.role] || "Membre";
}

function avatarHTML(user, className = "community-avatar") {
  if (user?.avatar) {
    return `
      <img
        class="${className}"
        src="${escapeHTML(user.avatar)}"
        alt=""
        style="object-fit:cover"
      >
    `;
  }

  return `
    <div class="${className}">
      ${escapeHTML(initials(userName(user)))}
    </div>
  `;
}

/* =========================================================
   AUTHENTIFICATION
========================================================= */

function setAuthMode(mode) {
  state.authMode = mode;

  $$(".auth-tab").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.authMode === mode
    );
  });

  const submit = $("#authSubmit");
  const password = $("#authPassword");

  if (submit) {
    submit.textContent =
      mode === "login" ? "Se connecter" : "Créer mon compte";
  }

  if (password) {
    password.autocomplete =
      mode === "login" ? "current-password" : "new-password";
  }

  const footer = $(".auth-footer");

  if (footer) {
    footer.textContent =
      mode === "login"
        ? "VersoGPT V1.3 · Bienvenue."
        : "VersoGPT V1.3 · Crée ton compte.";
  }

  const error = $("#authError");
  if (error) error.textContent = "";
}

async function handleAuth(event) {
  event.preventDefault();

  const username = $("#authUsername")?.value.trim();
  const password = $("#authPassword")?.value;

  if (!username || !password) return;

  const submit = $("#authSubmit");
  const error = $("#authError");

  if (submit) {
    submit.disabled = true;
    submit.textContent = "Chargement...";
  }

  try {
    const endpoint =
      state.authMode === "login"
        ? "/api/login"
        : "/api/register";

    const data = await post(endpoint, { username, password });

    state.user = data.user;

    await startApplication();

    toast(
      state.authMode === "login"
        ? "Connexion réussie."
        : "Compte créé."
    );
  } catch (err) {
    if (error) error.textContent = err.message;
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.textContent =
        state.authMode === "login"
          ? "Se connecter"
          : "Créer mon compte";
    }
  }
}

async function logout() {
  try {
    if (state.socket) state.socket.disconnect();

    await post("/api/logout");

    state.user = null;
    state.conversationId = null;
    state.messages = [];

    location.reload();
  } catch (error) {
    toast(error.message);
  }
}

/* =========================================================
   APPLICATION
========================================================= */

async function startApplication() {
  $("#authScreen")?.classList.add("hidden");
  $("#app")?.classList.remove("hidden");

  updateProfile();

  createExtraInterface();

  await loadConversations();

  await loadCommunityMessages();

  connectCommunity();

  showPage("assistant");

  // Directement dans le chat, sans écran de choix.
  hideWelcomeScreen();

  $("#chatInput")?.focus();
}

function hideWelcomeScreen() {
  $("#welcome")?.classList.add("hidden");

  $$(".suggestions").forEach((element) => {
    element.classList.add("hidden");
  });
}

function updateProfile() {
  if (!state.user) return;

  const user = state.user;
  const name = userName(user);

  const profileName = $("#profileName");
  const profileRole = $("#profileRole");
  const profileAvatar = $("#profileAvatar");
  const welcomeName = $("#welcomeName");

  if (profileName) profileName.textContent = name;
  if (profileRole) profileRole.textContent = roleName(user);
  if (welcomeName) welcomeName.textContent = name;

  if (profileAvatar) {
    if (user.avatar) {
      profileAvatar.innerHTML = `
        <img src="${escapeHTML(user.avatar)}"
             alt=""
             style="width:100%;height:100%;object-fit:cover;border-radius:inherit">
      `;
    } else {
      profileAvatar.textContent = initials(name);
    }
  }

  const devButton = $("#devButton");

  if (devButton) {
    devButton.classList.toggle(
      "hidden",
      user.role !== "developer"
    );
  }

  document.body.dataset.role = user.role || "member";
}

/* =========================================================
   NAVIGATION
========================================================= */

function showPage(page) {
  state.page = page;

  const pages = {
    assistant: $("#assistantPage"),
    community: $("#communityPage"),
    developer: $("#developerPage")
  };

  if (page === "developer" && state.user?.role !== "developer") {
    toast("Accès développeur refusé.");
    return;
  }

  Object.entries(pages).forEach(([name, element]) => {
    element?.classList.toggle("hidden", name !== page);
  });

  $$(".nav-item").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.page === page
    );
  });

  const titles = {
    assistant: "Assistant",
    community: "Communauté",
    developer: "Développeur"
  };

  const title = $("#pageTitle");
  if (title) title.textContent = titles[page] || "Assistant";

  $("#sidebar")?.classList.remove("mobile-open");

  if (page === "developer") {
    loadDeveloperPanel();
  }

  if (page === "assistant") {
    hideWelcomeScreen();
    $("#chatInput")?.focus();
  }
}

/* =========================================================
   HISTORIQUE
========================================================= */

async function loadConversations() {
  try {
    const data = await api("/api/conversations");

    state.conversations = data.conversations || [];

    renderHistory();
  } catch (error) {
    toast(error.message);
  }
}

function renderHistory() {
  const container = $("#historyList");
  if (!container) return;

  if (!state.conversations.length) {
    container.innerHTML =
      '<div class="empty-history">Aucune discussion</div>';
    return;
  }

  container.innerHTML = state.conversations.map((conversation) => `
    <button
      class="history-item ${state.conversationId === conversation.id ? "selected" : ""}"
      type="button"
      data-conversation="${escapeHTML(conversation.id)}"
    >
      ${escapeHTML(conversation.title)}
    </button>
  `).join("");

  $$(".history-item").forEach((button) => {
    button.addEventListener("click", () => {
      openConversation(button.dataset.conversation);
    });
  });
}

async function openConversation(id) {
  try {
    const data = await api(`/api/conversations/${encodeURIComponent(id)}`);

    state.conversationId = id;
    state.messages = data.messages || [];

    hideWelcomeScreen();
    renderMessages();
    renderHistory();
  } catch (error) {
    toast(error.message);
  }
}

async function newConversation() {
  try {
    const data = await post("/api/conversations");

    state.conversationId = data.conversation.id;
    state.messages = [];

    hideWelcomeScreen();
    renderMessages();

    await loadConversations();

    showPage("assistant");
  } catch (error) {
    toast(error.message);
  }
}

/* =========================================================
   CHAT
========================================================= */

function renderMessageText(text) {
  // Échappement HTML avant toute mise en forme.
  let html = escapeHTML(text);

  html = html.replace(
    /```([\s\S]*?)```/g,
    (_, code) => `<pre><code>${code}</code></pre>`
  );

  html = html.replace(
    /`([^`]+)`/g,
    "<code>$1</code>"
  );

  html = html.replace(
    /\*\*(.*?)\*\*/g,
    "<strong>$1</strong>"
  );

  html = html.replace(/\n/g, "<br>");

  return html;
}

function renderMessages() {
  const container = $("#messageList");
  if (!container) return;

  container.innerHTML = state.messages.map((message) => {
    const assistant = message.role === "assistant";

    return `
      <article class="message-row">
        <div class="message-avatar ${assistant ? "assistant" : ""}">
          ${assistant ? "V" : escapeHTML(initials(userName(state.user)))}
        </div>

        <div class="message-content">
          <div class="message-meta">
            <strong>${assistant ? "VersoGPT" : "Toi"}</strong>
            <span>${formatTime(message.created_at || message.createdAt)}</span>
          </div>

          <div class="message-text">
            ${renderMessageText(message.content)}
          </div>
        </div>
      </article>
    `;
  }).join("");

  container.scrollTop = container.scrollHeight;
}

function appendMessage(role, content) {
  state.messages.push({
    role,
    content,
    created_at: Date.now()
  });

  renderMessages();
}

function showTyping() {
  const container = $("#messageList");
  if (!container) return;

  const typing = document.createElement("div");

  typing.id = "typingIndicator";
  typing.className = "typing-indicator";

  typing.innerHTML = `
    <div class="message-avatar assistant">V</div>
    <div class="typing-dots">
      <i></i><i></i><i></i>
    </div>
  `;

  container.appendChild(typing);
  container.scrollTop = container.scrollHeight;
}

async function sendChat(event) {
  event.preventDefault();

  if (state.sending) return;

  const input = $("#chatInput");
  const message = input?.value.trim();

  if (!message) return;

  state.sending = true;
  hideWelcomeScreen();

  input.value = "";
  input.style.height = "auto";

  appendMessage("user", message);
  showTyping();

  const sendButton = $("#sendButton");
  if (sendButton) sendButton.disabled = true;

  try {
    const data = await post("/api/chat", {
      message,
      conversationId: state.conversationId
    });

    state.conversationId = data.conversationId;

    $("#typingIndicator")?.remove();

    appendMessage("assistant", data.reply || data.message);

    await loadConversations();
  } catch (error) {
    $("#typingIndicator")?.remove();

    appendMessage(
      "assistant",
      "Je n'ai pas pu répondre : " + error.message
    );
  } finally {
    state.sending = false;

    if (sendButton) sendButton.disabled = false;

    input?.focus();
  }
}

/* =========================================================
   GÉNÉRATION D'IMAGES
========================================================= */

function addImageButton() {
  const composer = $(".composer");
  if (!composer || $("#generateImageButton")) return;

  const button = document.createElement("button");

  button.id = "generateImageButton";
  button.type = "button";
  button.title = "Créer une image";
  button.setAttribute("aria-label", "Créer une image");
  button.textContent = "▧";

  button.style.cssText = `
    width:42px;
    height:42px;
    min-width:42px;
    border:1px solid rgba(255,255,255,.16);
    border-radius:12px;
    color:white;
    background:#191919;
    cursor:pointer;
    font-size:19px;
  `;

  button.addEventListener("click", openImageGenerator);

  const send = $("#sendButton");
  composer.insertBefore(button, send);
}

function openImageGenerator() {
  let modal = $("#imageModal");

  if (!modal) {
    modal = document.createElement("div");
    modal.id = "imageModal";
    modal.className = "vg-modal";

    modal.innerHTML = `
      <div class="vg-modal-card">
        <button class="vg-close" type="button" data-close-image>×</button>
        <span class="vg-eyebrow">VERSOGPT IMAGE</span>
        <h2>Créer une image</h2>
        <p>Décris précisément l'image que tu veux générer.</p>

        <textarea
          id="imagePrompt"
          maxlength="2000"
          placeholder="Exemple : un paysage futuriste noir et blanc..."
        ></textarea>

        <button id="confirmImageGeneration" type="button">
          Générer l'image
        </button>

        <div id="imageResult"></div>
      </div>
    `;

    document.body.appendChild(modal);

    modal.querySelector("[data-close-image]").addEventListener(
      "click",
      () => modal.classList.remove("open")
    );

    $("#confirmImageGeneration").addEventListener(
      "click",
      generateImage
    );
  }

  $("#imageResult").innerHTML = "";
  modal.classList.add("open");
  $("#imagePrompt")?.focus();
}

async function generateImage() {
  if (state.generatingImage) return;

  const prompt = $("#imagePrompt")?.value.trim();

  if (!prompt) {
    toast("Décris ton image.");
    return;
  }

  state.generatingImage = true;

  const button = $("#confirmImageGeneration");
  const result = $("#imageResult");

  button.disabled = true;
  button.textContent = "Génération en cours...";

  result.innerHTML = `
    <p class="vg-loading">VersoGPT crée ton image...</p>
  `;

  try {
    const data = await post("/api/images/generate", { prompt });

    if (!data.image?.data) {
      throw new Error("Aucune image n'a été reçue.");
    }

    const imageURL =
      `data:${data.image.mimeType};base64,${data.image.data}`;

    result.innerHTML = `
      <img
        class="vg-generated-image"
        src="${imageURL}"
        alt="Image générée par VersoGPT"
      >
      <p class="vg-image-caption">
        Image générée par VersoGPT
      </p>
    `;

    appendMessage(
      "user",
      "Génère une image : " + prompt
    );

    appendGeneratedImage(imageURL);

    toast("Image générée.");
  } catch (error) {
    result.innerHTML = `
      <p class="vg-error">
        Problème d'image : le créateur est en train de travailler dessus.
      </p>
      <small>${escapeHTML(error.message)}</small>
    `;

    toast("La génération d'image a échoué.");
  } finally {
    state.generatingImage = false;
    button.disabled = false;
    button.textContent = "Générer l'image";
  }
}

function appendGeneratedImage(url) {
  const container = $("#messageList");
  if (!container) return;

  const row = document.createElement("article");
  row.className = "message-row";

  const avatar = document.createElement("div");
  avatar.className = "message-avatar assistant";
  avatar.textContent = "V";

  const content = document.createElement("div");
  content.className = "message-content";

  const meta = document.createElement("div");
  meta.className = "message-meta";
  meta.innerHTML = "<strong>VersoGPT</strong><span>IMAGE</span>";

  const image = document.createElement("img");
  image.src = url;
  image.alt = "Image générée par VersoGPT";
  image.className = "vg-generated-image";

  content.append(meta, image);
  row.append(avatar, content);
  container.appendChild(row);

  container.scrollTop = container.scrollHeight;
}

/* =========================================================
   COMMUNAUTÉ
========================================================= */

async function loadCommunityMessages() {
  try {
    const data = await api("/api/community/messages");

    const messages = data.messages || [];

    state.communityIds = new Set(
      messages.map((message) => message.id)
    );

    renderCommunityMessages(messages);
  } catch (error) {
    console.error(error);
  }
}

function renderCommunityMessages(messages) {
  const container = $("#communityMessages");
  if (!container) return;

  if (!messages.length) {
    container.innerHTML = `
      <div class="room-welcome">
        <h3>Bienvenue dans le salon !</h3>
        <p>La discussion commence ici.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = messages.map(communityMessageHTML).join("");

  container.scrollTop = container.scrollHeight;
}

function communityMessageHTML(message) {
  const user = message.user || {};

  return `
    <article class="community-message" data-message-id="${escapeHTML(message.id)}">

      ${avatarHTML(user)}

      <div class="community-message-body">

        <div class="badges">
          ${badgeHTML(user)}
        </div>

        <div class="community-message-meta">
          <strong>${escapeHTML(userName(user))}</strong>
          <time>${formatTime(message.createdAt || message.created_at)}</time>
        </div>

        <p>${renderMessageText(message.content)}</p>

      </div>
    </article>
  `;
}

async function sendCommunityMessage(event) {
  event.preventDefault();

  const input = $("#communityInput");
  const content = input?.value.trim();

  if (!content) return;

  const button = $("#communityForm button");
  if (button) button.disabled = true;

  try {
    const data = await post("/api/community/messages", { content });

    input.value = "";

    addCommunityMessage(data.message);
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) button.disabled = false;
    input?.focus();
  }
}

function addCommunityMessage(message) {
  if (!message?.id || state.communityIds.has(message.id)) return;

  state.communityIds.add(message.id);

  const container = $("#communityMessages");
  if (!container) return;

  container.querySelector(".room-welcome")?.remove();

  container.insertAdjacentHTML(
    "beforeend",
    communityMessageHTML(message)
  );

  container.scrollTop = container.scrollHeight;
}

function connectCommunity() {
  if (typeof io !== "function") {
    console.error("Socket.IO non chargé.");
    return;
  }

  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io({
    withCredentials: true
  });

  state.socket.on("community:message", addCommunityMessage);

  state.socket.on("community:online", (count) => {
    const online = $("#onlineCount");
    const communityOnline = $("#communityOnline");
    const statOnline = $("#statOnline");

    if (online) online.textContent = count;
    if (communityOnline) {
      communityOnline.textContent = `${count} en ligne`;
    }
    if (statOnline) statOnline.textContent = count;
  });

  state.socket.on("community:announcement", (data) => {
    toast("Annonce : " + data.message);
  });

  state.socket.on("user:updated", (updatedUser) => {
    if (updatedUser.id === state.user?.id) {
      state.user = updatedUser;
      updateProfile();
    }

    if (state.page === "community") {
      loadCommunityMessages();
    }
  });

  state.socket.on("user:banned", (data) => {
    if (data.userId === state.user?.id) {
      toast("Ton compte a été suspendu.");
      logout();
    }
  });

  state.socket.on("connect_error", (error) => {
    console.error("Socket:", error.message);
  });
}

/* =========================================================
   PARAMÈTRES DU COMPTE
========================================================= */

function addSettingsStyles() {
  if ($("#versoExtraStyles")) return;

  const style = document.createElement("style");
  style.id = "versoExtraStyles";

  style.textContent = `
    .vg-modal {
      display:none;
      position:fixed;
      inset:0;
      z-index:200;
      align-items:center;
      justify-content:center;
      padding:18px;
      background:rgba(0,0,0,.78);
      backdrop-filter:blur(12px);
    }

    .vg-modal.open {
      display:flex;
    }

    .vg-modal-card {
      position:relative;
      width:100%;
      max-width:470px;
      max-height:90vh;
      overflow:auto;
      padding:28px;
      background:#101010;
      border:1px solid rgba(255,255,255,.16);
      border-radius:18px;
      box-shadow:0 20px 70px #000;
    }

    .vg-modal-card h2 {
      margin:12px 0;
      color:#fff;
    }

    .vg-modal-card p {
      color:#888;
      font-size:13px;
      line-height:1.6;
    }

    .vg-eyebrow {
      color:#aaa;
      font-size:10px;
      letter-spacing:2px;
      font-weight:800;
    }

    .vg-close {
      position:absolute;
      top:12px;
      right:14px;
      width:35px;
      height:35px;
      border:1px solid #333;
      border-radius:9px;
      background:#191919;
      color:white;
      font-size:22px;
      cursor:pointer;
    }

    .vg-modal-card input,
    .vg-modal-card textarea {
      display:block;
      width:100%;
      margin:12px 0;
      padding:13px;
      color:white;
      background:#080808;
      border:1px solid #333;
      border-radius:10px;
      resize:vertical;
    }

    .vg-modal-card textarea {
      min-height:100px;
    }

    .vg-modal-card button:not(.vg-close) {
      padding:12px 16px;
      color:#050505;
      background:#fff;
      border:0;
      border-radius:9px;
      font-weight:800;
      cursor:pointer;
    }

    .vg-modal-card button:disabled {
      opacity:.5;
      cursor:wait;
    }

    .vg-settings-label {
      display:block;
      margin-top:17px;
      color:#aaa;
      font-size:11px;
    }

    .vg-generated-image {
      display:block;
      width:100%;
      max-width:560px;
      height:auto;
      margin-top:12px;
      border:1px solid #333;
      border-radius:13px;
    }

    .vg-image-caption {
      color:#888;
      font-size:11px;
    }

    .vg-loading {
      padding:15px;
      color:#ddd !important;
    }

    .vg-error {
      color:#ff7777 !important;
    }

    .vg-command-box {
      display:flex;
      gap:8px;
      margin:15px 0;
    }

    .vg-command-box input {
      flex:1;
      min-width:0;
    }

    .vg-command-output {
      white-space:pre-wrap;
      overflow-wrap:anywhere;
      padding:15px;
      margin-top:10px;
      background:#080808;
      border:1px solid #292929;
      border-radius:10px;
      color:#ccc;
      font-size:12px;
      line-height:1.7;
    }

    .vg-admin-buttons {
      display:flex;
      flex-wrap:wrap;
      gap:6px;
      margin-top:8px;
    }

    .vg-admin-buttons button {
      padding:7px 10px !important;
      font-size:10px;
    }

    .vg-admin-buttons select {
      padding:7px;
      color:white;
      background:#171717;
      border:1px solid #333;
      border-radius:8px;
    }

    .community-message .badges {
      display:flex;
      margin-bottom:5px;
    }

    .community-message-meta {
      margin-top:2px;
    }
  `;

  document.head.appendChild(style);
}

function openSettings() {
  let modal = $("#settingsModal");

  if (!modal) {
    modal = document.createElement("div");
    modal.id = "settingsModal";
    modal.className = "vg-modal";

    modal.innerHTML = `
      <div class="vg-modal-card">
        <button class="vg-close" type="button" data-close-settings>×</button>

        <span class="vg-eyebrow">VERSOGPT SETTINGS</span>
        <h2>Paramètres</h2>
        <p>Personnalise ton compte sans quitter la discussion.</p>

        <form id="settingsForm">
          <label class="vg-settings-label" for="settingsDisplayName">
            Nom affiché
          </label>
          <input
            id="settingsDisplayName"
            maxlength="24"
            required
          >

          <label class="vg-settings-label" for="settingsBio">
            Description
          </label>
          <textarea
            id="settingsBio"
            maxlength="180"
            placeholder="Présente-toi..."
          ></textarea>

          <label class="vg-settings-label" for="settingsAvatar">
            URL de ton avatar
          </label>
          <input
            id="settingsAvatar"
            maxlength="2000"
            placeholder="https://..."
          >

          <button type="submit">Enregistrer</button>
        </form>

        <div id="settingsMessage"></div>
      </div>
    `;

    document.body.appendChild(modal);

    modal.querySelector("[data-close-settings]").addEventListener(
      "click",
      () => modal.classList.remove("open")
    );

    $("#settingsForm").addEventListener("submit", saveSettings);
  }

  $("#settingsDisplayName").value =
    state.user.displayName || state.user.username || "";

  $("#settingsBio").value = state.user.bio || "";
  $("#settingsAvatar").value =
    state.user.avatar?.startsWith("data:image/") ? "" : (state.user.avatar || "");

  $("#settingsMessage").textContent = "";

  modal.classList.add("open");
}

async function saveSettings(event) {
  event.preventDefault();

  const displayName = $("#settingsDisplayName").value.trim();
  const bio = $("#settingsBio").value.trim();
  const avatar = $("#settingsAvatar").value.trim();

  try {
    const data = await patch("/api/profile", {
      displayName,
      bio,
      avatar
    });

    state.user = data.user;

    updateProfile();

    $("#settingsModal").classList.remove("open");

    toast("Paramètres enregistrés.");

    if (state.page === "community") {
      await loadCommunityMessages();
    }
  } catch (error) {
    $("#settingsMessage").textContent = error.message;
  }
}

/* =========================================================
   PANEL DÉVELOPPEUR
========================================================= */

function addDeveloperTools() {
  const page = $("#developerPage");
  if (!page || $("#developerCommandPanel")) return;

  const panel = document.createElement("section");

  panel.id = "developerCommandPanel";
  panel.className = "admin-section";

  panel.innerHTML = `
    <div class="admin-section-heading">
      <div>
        <span class="section-eyebrow">COMMAND CENTER</span>
        <h2>Commandes développeur</h2>
      </div>
    </div>

    <form id="developerCommandForm" class="vg-command-box">
      <input
        id="developerCommandInput"
        maxlength="1000"
        placeholder="/help"
        autocomplete="off"
      >
      <button type="submit">Exécuter</button>
    </form>

    <div id="developerCommandOutput" class="vg-command-output">
      Écris /help pour afficher les commandes.
    </div>
  `;

  page.appendChild(panel);

  $("#developerCommandForm").addEventListener(
    "submit",
    executeDeveloperCommand
  );
}

async function executeDeveloperCommand(event) {
  event.preventDefault();

  const input = $("#developerCommandInput");
  const output = $("#developerCommandOutput");

  const command = input.value.trim();

  if (!command) return;

  output.textContent = "Exécution...";

  try {
    const data = await post("/api/dev/command", { command });

    output.textContent = data.message || "Commande exécutée.";

    input.value = "";

    await loadDeveloperPanel();
  } catch (error) {
    output.textContent = "Erreur : " + error.message;
  }
}

async function loadDeveloperPanel() {
  if (state.user?.role !== "developer") return;

  try {
    addDeveloperTools();

    const [statsData, usersData] = await Promise.all([
      api("/api/dev/stats"),
      api("/api/dev/users")
    ]);

    const stats = statsData;

    if ($("#statUsers")) {
      $("#statUsers").textContent = stats.users ?? 0;
    }

    if ($("#statMessages")) {
      $("#statMessages").textContent = stats.messages ?? 0;
    }

    if ($("#statConversations")) {
      $("#statConversations").textContent =
        stats.conversations ?? 0;
    }

    if ($("#statOnline")) {
      $("#statOnline").textContent = stats.online ?? 0;
    }

    renderAdminUsers(usersData.users || []);
  } catch (error) {
    toast("Panel développeur : " + error.message);
  }
}

function renderAdminUsers(users) {
  const container = $("#adminUsers");
  if (!container) return;

  if (!users.length) {
    container.innerHTML = "<p>Aucun utilisateur.</p>";
    return;
  }

  container.innerHTML = users.map((user) => `
    <article class="admin-user" data-admin-id="${escapeHTML(user.id)}">

      <div class="admin-user-info">
        ${avatarHTML(user, "community-avatar")}

        <div>
          <strong>${escapeHTML(userName(user))}</strong>
          <small>
            ${escapeHTML(user.username)} ·
            ${escapeHTML(roleName(user))}
            ${user.banned ? " · Banni" : ""}
          </small>
        </div>
      </div>

      <div class="admin-actions">
        <select class="admin-role-select">
          ${Object.entries(ROLE_NAMES).map(([key, label]) => `
            <option value="${key}" ${user.role === key ? "selected" : ""}>
              ${label}
            </option>
          `).join("")}
        </select>

        <button class="admin-save" data-action="role">
          Rôle
        </button>

        <button class="admin-save" data-action="premium">
          ${user.role === "premium" ? "Retirer Premium" : "Premium"}
        </button>

        <button class="admin-save" data-action="ban">
          ${user.banned ? "Débannir" : "Bannir"}
        </button>

        <button class="admin-save" data-action="badges">
          Badges
        </button>
      </div>
    </article>
  `).join("");

  container.querySelectorAll(".admin-user").forEach((row) => {
    row.querySelectorAll("[data-action]").forEach((button) => {
      button.addEventListener("click", () => {
        const id = row.dataset.adminId;
        const action = button.dataset.action;

        if (action === "role") {
          changeUserRole(id, row.querySelector(".admin-role-select").value);
        }

        if (action === "premium") {
          togglePremium(id, button.textContent.includes("Retirer"));
        }

        if (action === "ban") {
          toggleBan(id, button.textContent.includes("Débannir"));
        }

        if (action === "badges") {
          manageUserBadges(id);
        }
      });
    });
  });
}

async function changeUserRole(id, role) {
  try {
    await patch(`/api/dev/users/${encodeURIComponent(id)}/role`, {
      role
    });

    toast("Rôle modifié.");
    await loadDeveloperPanel();
  } catch (error) {
    toast(error.message);
  }
}

async function togglePremium(id, remove) {
  try {
    if (remove) {
      await patch(`/api/dev/users/${encodeURIComponent(id)}/role`, {
        role: "member"
      });

      await deleteRequest(`/api/dev/users/${encodeURIComponent(id)}/badges`, {
        badge: "premium"
      });
    } else {
      await patch(`/api/dev/users/${encodeURIComponent(id)}/role`, {
        role: "premium"
      });

      await post(`/api/dev/users/${encodeURIComponent(id)}/badges`, {
        badge: "premium"
      });
    }

    toast("Premium mis à jour.");
    await loadDeveloperPanel();
  } catch (error) {
    toast(error.message);
  }
}

async function toggleBan(id, remove) {
  const users = await api("/api/dev/users");
  const user = (users.users || []).find((item) => item.id === id);

  if (!user) return;

  const command = remove
    ? `/unban ${user.username}`
    : `/ban ${user.username} Modération`;

  try {
    const data = await post("/api/dev/command", { command });

    toast(data.message || "Action effectuée.");
    await loadDeveloperPanel();
  } catch (error) {
    toast(error.message);
  }
}

async function manageUserBadges(id) {
  const badge = prompt(
    "Badge à gérer : member, verified, premium, developer, moderator, early"
  );

  if (!badge || !BADGES[badge]) {
    toast("Badge invalide.");
    return;
  }

  const action = confirm(
    `Ajouter le badge ${badge} ?\nOK = ajouter\nAnnuler = retirer`
  );

  try {
    if (action) {
      await post(`/api/dev/users/${encodeURIComponent(id)}/badges`, {
        badge
      });
    } else {
      await deleteRequest(`/api/dev/users/${encodeURIComponent(id)}/badges`, {
        badge
      });
    }

    toast("Badge mis à jour.");
    await loadDeveloperPanel();
  } catch (error) {
    toast(error.message);
  }
}

/* =========================================================
   MODE DÉVELOPPEUR
========================================================= */

async function unlockDeveloperMode() {
  const password = prompt("Mot de passe développeur :");

  if (!password) return;

  try {
    const data = await post("/api/dev/login", { password });

    state.user = data.user;
    state.developerUnlocked = true;

    updateProfile();

    toast("Mode développeur activé.");

    showPage("developer");
  } catch (error) {
    toast(error.message);
  }
}

/* =========================================================
   INTERFACE SUPPLÉMENTAIRE
========================================================= */

function createExtraInterface() {
  addSettingsStyles();
  addImageButton();
  addDeveloperTools();
}

/* =========================================================
   ÉVÉNEMENTS
========================================================= */

function bindEvents() {
  $("#authForm")?.addEventListener("submit", handleAuth);

  $$(".auth-tab").forEach((button) => {
    button.addEventListener("click", () => {
      setAuthMode(button.dataset.authMode);
    });
  });

  $("#logoutBtn")?.addEventListener("click", logout);

  $("#newChatBtn")?.addEventListener("click", newConversation);

  $("#chatForm")?.addEventListener("submit", sendChat);

  $("#communityForm")?.addEventListener(
    "submit",
    sendCommunityMessage
  );

  $("#profileButton")?.addEventListener("click", openSettings);

  $("#devButton")?.addEventListener("click", () => {
    if (state.user?.role === "developer") {
      showPage("developer");
    } else {
      unlockDeveloperMode();
    }
  });

  $$(".nav-item").forEach((button) => {
    button.addEventListener("click", () => {
      showPage(button.dataset.page);
    });
  });

  $("#mobileMenu")?.addEventListener("click", () => {
    $("#sidebar")?.classList.toggle("mobile-open");
  });

  $("#chatInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm")?.requestSubmit();
    }
  });

  $("#chatInput")?.addEventListener("input", (event) => {
    event.target.style.height = "auto";
    event.target.style.height =
      Math.min(event.target.scrollHeight, 180) + "px";
  });

  $("#communityInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#communityForm")?.requestSubmit();
    }
  });

  // Suggestions anciennes : elles ne sont plus affichées.
  $$(".suggestion").forEach((button) => {
    button.addEventListener("click", () => {
      const input = $("#chatInput");
      if (!input) return;

      input.value = button.dataset.prompt || "";
      $("#chatForm")?.requestSubmit();
    });
  });

  // Fermer les fenêtres avec Échap.
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      $$(".vg-modal.open").forEach((modal) => {
        modal.classList.remove("open");
      });
    }
  });
}

/* =========================================================
   INITIALISATION
========================================================= */

async function init() {
  bindEvents();

  setAuthMode("login");

  try {
    const data = await api("/api/me");

    state.user = data.user;

    await startApplication();
  } catch {
    $("#authScreen")?.classList.remove("hidden");
    $("#app")?.classList.add("hidden");
  }
}

document.addEventListener("DOMContentLoaded", init);

/* =========================================================
   FIN VERSOGPT V1.3
========================================================= */



