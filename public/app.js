/* =========================================================
   VERSOGPT V1.3
   Application cliente
========================================================= */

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
  page: "assistant",
  communityIds: new Set(),
  imagePreview: ""
};

const BADGES = {
  member: { label: "Membre", color: "member" },
  premium: { label: "Premium", color: "premium" },
  developer: { label: "Développeur", color: "developer" },
  moderator: { label: "Modérateur", color: "moderator" },
  verified: { label: "Vérifié", color: "verified" },
  early: { label: "Early", color: "early" }
};

/* =========================================================
   OUTILS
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

function toast(message, duration = 3000) {
  const element = $("#toast");

  if (!element) {
    console.log(message);
    return;
  }

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(() => {
    element.classList.remove("show");
  }, duration);
}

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
    throw new Error(data.error || `Erreur HTTP ${response.status}`);
  }

  return data;
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function userBadges(user) {
  const badges = [...(user?.badges || [])];

  if (!badges.length) {
    badges.push("member");
  }

  if (user?.role === "developer" && !badges.includes("developer")) {
    badges.push("developer");
  }

  if (user?.role === "premium" && !badges.includes("premium")) {
    badges.push("premium");
  }

  if (user?.role === "moderator" && !badges.includes("moderator")) {
    badges.push("moderator");
  }

  return [...new Set(badges)];
}

function badgeHTML(user) {
  return userBadges(user)
    .filter((name) => BADGES[name])
    .map((name) => {
      const badge = BADGES[name];

      return `
        <span class="user-badge badge-${badge.color}">
          ${escapeHTML(badge.label)}
        </span>
      `;
    })
    .join("");
}

function avatarHTML(user, className = "") {
  const avatar = user?.avatar || "";
  const name = user?.displayName || user?.username || "?";

  if (avatar) {
    return `
      <img
        class="${className}"
        src="${escapeHTML(avatar)}"
        alt="Avatar"
        loading="lazy"
      >
    `;
  }

  return `
    <div class="${className} avatar-placeholder">
      ${escapeHTML(name.slice(0, 1).toUpperCase())}
    </div>
  `;
}

function setButtonLoading(button, loading, text = "Chargement...") {
  if (!button) return;

  if (loading) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = text;
  } else {
    button.disabled = false;
    button.textContent =
      button.dataset.originalText || button.textContent;
  }
}

/* =========================================================
   AUTHENTIFICATION
========================================================= */

function setAuthMode(mode) {
  state.authMode = mode;

  $$(".auth-tab").forEach((tab) => {
    tab.classList.toggle(
      "active",
      tab.dataset.authMode === mode
    );
  });

  const submit = $("#authSubmit");

  if (submit) {
    submit.textContent =
      mode === "login" ? "Se connecter" : "Créer mon compte";
  }

  const error = $("#authError");

  if (error) error.textContent = "";
}

async function submitAuth(event) {
  event.preventDefault();

  const username = $("#authUsername")?.value.trim();
  const password = $("#authPassword")?.value;

  const errorElement = $("#authError");
  const button = $("#authSubmit");

  if (!username || !password) {
    if (errorElement) {
      errorElement.textContent = "Remplis tous les champs.";
    }
    return;
  }

  setButtonLoading(button, true);

  try {
    const endpoint = state.authMode === "login"
      ? "/api/login"
      : "/api/register";

    const data = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({ username, password })
    });

    state.user = data.user;

    await startApplication();
  } catch (error) {
    if (errorElement) {
      errorElement.textContent = error.message;
    } else {
      toast(error.message);
    }
  } finally {
    setButtonLoading(button, false);
  }
}

async function logout() {
  try {
    await api("/api/logout", { method: "POST" });
  } catch (error) {
    console.error(error);
  }

  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }

  state.user = null;
  state.messages = [];
  state.conversations = [];
  state.conversationId = null;

  $("#app")?.classList.add("hidden");
  $("#authScreen")?.classList.remove("hidden");
}

/* =========================================================
   DÉMARRAGE
========================================================= */

async function initialize() {
  bindEvents();

  try {
    const data = await api("/api/me");
    state.user = data.user;

    await startApplication();
  } catch {
    $("#authScreen")?.classList.remove("hidden");
    $("#app")?.classList.add("hidden");
  }
}

async function startApplication() {
  $("#authScreen")?.classList.add("hidden");
  $("#app")?.classList.remove("hidden");

  updateProfileDisplay();
  createExtraInterface();

  await loadConversations();
  connectSocket();
  await loadCommunity();

  showPage("assistant");
  renderMessages();
}

function updateProfileDisplay() {
  if (!state.user) return;

  const name = $("#profileName");
  const role = $("#profileRole");
  const avatar = $("#profileAvatar");

  if (name) {
    name.textContent =
      state.user.displayName || state.user.username;
  }

  if (role) {
    role.textContent = state.user.roleLabel || "Membre";
  }

  if (avatar) {
    if (state.user.avatar) {
      avatar.innerHTML = `
        <img src="${escapeHTML(state.user.avatar)}" alt="Avatar">
      `;
    } else {
      avatar.textContent =
        (state.user.displayName || state.user.username)
          .slice(0, 1)
          .toUpperCase();
    }
  }

  updateDeveloperButton();
}

function updateDeveloperButton() {
  const button = $("#devButton");

  if (button) {
    button.classList.toggle(
      "hidden",
      state.user?.role !== "developer"
    );
  }
}

/* =========================================================
   NAVIGATION
========================================================= */

function showPage(page) {
  if (page === "developer" && state.user?.role !== "developer") {
    toast("Accès développeur réservé.");
    return;
  }

  state.page = page;

  $("#assistantPage")?.classList.toggle(
    "hidden",
    page !== "assistant"
  );

  $("#communityPage")?.classList.toggle(
    "hidden",
    page !== "community"
  );

  $("#developerPage")?.classList.toggle(
    "hidden",
    page !== "developer"
  );

  $$(".nav-item").forEach((item) => {
    item.classList.toggle(
      "active",
      item.dataset.page === page
    );
  });

  const titles = {
    assistant: "VersoGPT",
    community: "Communauté",
    developer: "Développeur"
  };

  if ($("#pageTitle")) {
    $("#pageTitle").textContent = titles[page] || "VersoGPT";
  }

  if (page === "developer") {
    loadDeveloperData();
  }

  $("#sidebar")?.classList.remove("mobile-open");
}

/* =========================================================
   CONVERSATIONS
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

  container.innerHTML = state.conversations.map((conversation) => `
    <button
      class="history-item ${
        Number(conversation.id) === Number(state.conversationId)
          ? "active"
          : ""
      }"
      data-conversation-id="${Number(conversation.id)}"
    >
      <span>${escapeHTML(conversation.title)}</span>
    </button>
  `).join("");

  $$(".history-item").forEach((button) => {
    button.addEventListener("click", () => {
      openConversation(Number(button.dataset.conversationId));
    });
  });
}

async function createNewChat() {
  state.conversationId = null;
  state.messages = [];

  renderMessages();
  renderHistory();

  $("#chatInput")?.focus();
}

async function openConversation(id) {
  try {
    const data = await api(`/api/conversations/${id}`);

    state.conversationId = data.conversation.id;
    state.messages = data.messages || [];

    renderMessages();
    renderHistory();
    showPage("assistant");
  } catch (error) {
    toast(error.message);
  }
}

/* =========================================================
   CHAT
========================================================= */

function renderMessages() {
  const container = $("#messageList");

  if (!container) return;

  if (!state.messages.length) {
    container.innerHTML = "";
    $("#welcome")?.classList.remove("hidden");
    return;
  }

  $("#welcome")?.classList.add("hidden");

  container.innerHTML = state.messages.map((message) => {
    const isUser = message.role === "user";

    const author = isUser
      ? state.user
      : { displayName: "VersoGPT", username: "VersoGPT" };

    const content = escapeHTML(message.content)
      .replace(/\n/g, "<br>");

    return `
      <article class="message ${isUser ? "user-message" : "assistant-message"}">
        <div class="message-avatar">
          ${isUser
            ? avatarHTML(author, "message-avatar-image")
            : '<span class="verso-avatar">V</span>'}
        </div>

        <div class="message-content">
          <div class="message-meta">
            ${isUser ? badgeHTML(author) : ""}
            <strong>${escapeHTML(
              isUser
                ? author?.displayName || author?.username || "Toi"
                : "VersoGPT"
            )}</strong>
            <span class="message-time">
              ${formatDate(message.createdAt)}
            </span>
          </div>

          <div class="message-text">${content}</div>
        </div>
      </article>
    `;
  }).join("");

  container.scrollTop = container.scrollHeight;
}

function appendMessage(role, content, extra = {}) {
  state.messages.push({
    role,
    content,
    createdAt: new Date().toISOString(),
    ...extra
  });

  renderMessages();
}

async function sendMessage(event) {
  event?.preventDefault();

  if (state.sending) return;

  const input = $("#chatInput");
  const message = input?.value.trim();

  if (!message) return;

  state.sending = true;

  if (input) {
    input.value = "";
    input.style.height = "auto";
  }

  const button = $("#sendButton");

  if (button) button.disabled = true;

  appendMessage("user", message);

  const temporary = document.createElement("div");
  temporary.className = "typing-indicator";
  temporary.textContent = "VersoGPT écrit...";
  $("#messageList")?.appendChild(temporary);

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        message,
        conversationId: state.conversationId
      })
    });

    state.conversationId = data.conversationId;

    temporary.remove();

    appendMessage("assistant", data.reply);

    await loadConversations();
  } catch (error) {
    temporary.remove();

    appendMessage(
      "assistant",
      `Une erreur est survenue : ${error.message}`
    );
  } finally {
    state.sending = false;

    if (button) button.disabled = false;

    input?.focus();
  }
}

/* =========================================================
   COMMUNAUTÉ
========================================================= */

async function loadCommunity() {
  try {
    const data = await api("/api/community/messages");

    const container = $("#communityMessages");

    if (!container) return;

    container.innerHTML = "";
    state.communityIds.clear();

    for (const message of data.messages || []) {
      renderCommunityMessage(message);
    }
  } catch (error) {
    console.error("Communauté:", error);
  }
}

function communityMessageHTML(message) {
  const user = message.user || {};

  return `
    <article class="community-message" data-message-id="${Number(message.id)}">
      <div class="community-avatar">
        ${avatarHTML(user, "community-avatar-image")}
      </div>

      <div class="community-message-content">
        <div class="community-message-meta">
          <div class="community-badges">
            ${badgeHTML(user)}
          </div>

          <strong>
            ${escapeHTML(user.displayName || user.username || "Utilisateur")}
          </strong>

          <span>${formatDate(message.createdAt)}</span>
        </div>

        <div class="community-message-text">
          ${escapeHTML(message.content).replace(/\n/g, "<br>")}
        </div>
      </div>
    </article>
  `;
}

function renderCommunityMessage(message) {
  if (!message || state.communityIds.has(message.id)) return;

  const container = $("#communityMessages");

  if (!container) return;

  state.communityIds.add(message.id);

  container.insertAdjacentHTML(
    "beforeend",
    communityMessageHTML(message)
  );

  container.scrollTop = container.scrollHeight;
}

async function sendCommunityMessage(event) {
  event.preventDefault();

  const input = $("#communityInput");
  const content = input?.value.trim();

  if (!content) return;

  try {
    await api("/api/community/messages", {
      method: "POST",
      body: JSON.stringify({ content })
    });

    input.value = "";
  } catch (error) {
    toast(error.message);
  }
}

function connectSocket() {
  if (typeof io !== "function") {
    console.warn("Socket.IO indisponible.");
    return;
  }

  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io({
    transports: ["websocket", "polling"]
  });

  state.socket.on("connect", () => {
    console.log("VersoGPT connecté.");
  });

  state.socket.on("community:message", (message) => {
    renderCommunityMessage(message);
  });

  state.socket.on("community:online", (count) => {
    if ($("#onlineCount")) {
      $("#onlineCount").textContent = count;
    }

    if ($("#communityOnline")) {
      $("#communityOnline").textContent = count;
    }
  });

  state.socket.on("community:announcement", (data) => {
    toast(data.message || data.content || "Nouvelle annonce.");
  });

  state.socket.on("user:updated", (updatedUser) => {
    if (state.user?.id === updatedUser.id) {
      state.user = updatedUser;
      updateProfileDisplay();
      renderMessages();
    }

    loadCommunity();
  });

  state.socket.on("connect_error", (error) => {
    console.warn("Socket:", error.message);
  });
}

/* =========================================================
   MODALES
========================================================= */

function openModal(title, content) {
  closeModal();

  const modal = document.createElement("div");

  modal.id = "versoModal";
  modal.className = "verso-modal-overlay";

  modal.innerHTML = `
    <div class="verso-modal">
      <div class="verso-modal-header">
        <h2>${escapeHTML(title)}</h2>
        <button type="button" class="modal-close" aria-label="Fermer">×</button>
      </div>

      <div class="verso-modal-content">
        ${content}
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector(".modal-close")
    ?.addEventListener("click", closeModal);

  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });

  return modal;
}

function closeModal() {
  $("#versoModal")?.remove();
}

/* =========================================================
   PERSONNALISATION DU PROFIL
========================================================= */

function openSettings() {
  if (!state.user) return;

  const modal = openModal("Personnaliser mon profil", `
    <form id="profileSettingsForm" class="settings-form">
      <div class="profile-avatar-preview" id="avatarPreview">
        ${avatarHTML(state.user, "settings-avatar")}
      </div>

      <label class="file-picker">
        Choisir une photo dans la galerie
        <input
          type="file"
          id="avatarFile"
          accept="image/png,image/jpeg,image/webp"
          hidden
        >
      </label>

      <label>
        Nom affiché
        <input
          id="settingsDisplayName"
          maxlength="30"
          value="${escapeHTML(state.user.displayName || "")}"
          placeholder="Ton nom affiché"
        >
      </label>

      <label>
        Bio
        <textarea
          id="settingsBio"
          maxlength="180"
          placeholder="Présente-toi..."
        >${escapeHTML(state.user.bio || "")}</textarea>
      </label>

      <div class="modal-actions">
        <button type="button" class="secondary-button" id="cancelSettings">
          Annuler
        </button>

        <button type="submit" class="primary-button" id="saveSettings">
          Enregistrer
        </button>
      </div>

      <p class="form-error" id="settingsError"></p>
    </form>
  `);

  const fileInput = modal.querySelector("#avatarFile");

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];

    if (!file) return;

    if (!file.type.startsWith("image/")) {
      toast("Choisis un fichier image.");
      return;
    }

    try {
      state.imagePreview = await compressImage(file);

      modal.querySelector("#avatarPreview").innerHTML = `
        <img class="settings-avatar"
          src="${state.imagePreview}"
          alt="Aperçu de l'avatar">
      `;
    } catch (error) {
      toast(error.message);
    }
  });

  modal.querySelector("#cancelSettings")
    .addEventListener("click", closeModal);

  modal.querySelector("#profileSettingsForm")
    .addEventListener("submit", saveSettings);
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(
      new Error("Impossible de lire cette image.")
    );

    reader.onload = () => {
      const image = new Image();

      image.onerror = () => reject(
        new Error("Image invalide.")
      );

      image.onload = () => {
        const canvas = document.createElement("canvas");

        const maxSize = 400;
        const ratio = Math.min(
          maxSize / image.width,
          maxSize / image.height,
          1
        );

        canvas.width = Math.round(image.width * ratio);
        canvas.height = Math.round(image.height * ratio);

        const context = canvas.getContext("2d");

        context.drawImage(
          image,
          0,
          0,
          canvas.width,
          canvas.height
        );

        resolve(canvas.toDataURL("image/jpeg", 0.75));
      };

      image.src = reader.result;
    };

    reader.readAsDataURL(file);
  });
}

async function saveSettings(event) {
  event.preventDefault();

  const displayName =
    $("#settingsDisplayName")?.value.trim() || "";

  const bio = $("#settingsBio")?.value.trim() || "";

  const button = $("#saveSettings");
  const errorElement = $("#settingsError");

  setButtonLoading(button, true, "Enregistrement...");

  try {
    const data = await api("/api/profile", {
      method: "PATCH",
      body: JSON.stringify({
        displayName,
        bio,
        avatar: state.imagePreview || state.user.avatar || ""
      })
    });

    state.user = data.user;
    state.imagePreview = "";

    updateProfileDisplay();
    closeModal();

    toast("Profil mis à jour.");
  } catch (error) {
    if (errorElement) {
      errorElement.textContent = error.message;
    }
  } finally {
    setButtonLoading(button, false);
  }
}

/* =========================================================
   GÉNÉRATION D'IMAGES
========================================================= */

function addImageButton() {
  const composer = $(".composer");

  if (!composer || $("#imageGeneratorButton")) return;

  const button = document.createElement("button");

  button.type = "button";
  button.id = "imageGeneratorButton";
  button.className = "image-generator-button";
  button.title = "Créer une image";
  button.textContent = "Créer une image";

  button.addEventListener("click", openImageGenerator);

  composer.prepend(button);
}

function openImageGenerator() {
  const modal = openModal("Créer une image", `
    <form id="imageGeneratorForm">
      <label>
        Décris l'image que tu souhaites créer
        <textarea
          id="imagePrompt"
          maxlength="1500"
          placeholder="Exemple : une ville futuriste de nuit..."
          required
        ></textarea>
      </label>

      <p class="form-error" id="imageError"></p>

      <div class="modal-actions">
        <button type="button" class="secondary-button" id="cancelImage">
          Annuler
        </button>

        <button type="submit" class="primary-button" id="generateImage">
          Générer
        </button>
      </div>
    </form>
  `);

  modal.querySelector("#cancelImage")
    .addEventListener("click", closeModal);

  modal.querySelector("#imageGeneratorForm")
    .addEventListener("submit", generateImage);
}

async function generateImage(event) {
  event.preventDefault();

  if (state.generatingImage) return;

  const prompt = $("#imagePrompt")?.value.trim();
  const errorElement = $("#imageError");
  const button = $("#generateImage");

  if (!prompt) return;

  state.generatingImage = true;
  setButtonLoading(button, true, "Génération...");

  if (errorElement) errorElement.textContent = "";

  try {
    const data = await api("/api/images/generate", {
      method: "POST",
      body: JSON.stringify({ prompt })
    });

    if (!data.image?.data) {
      throw new Error("Aucune image reçue.");
    }

    const mimeType = data.image.mimeType || "image/png";

    const imageURL =
      `data:${mimeType};base64,${data.image.data}`;

    closeModal();

    const container = $("#messageList");

    if (container) {
      const article = document.createElement("article");

      article.className = "message assistant-message image-message";

      const image = document.createElement("img");

      image.src = imageURL;
      image.alt = prompt;
      image.className = "generated-image";

      const title = document.createElement("strong");
      title.textContent = "Image générée par VersoGPT";

      const description = document.createElement("p");
      description.textContent = prompt;

      const content = document.createElement("div");
      content.className = "message-content";

      content.append(title, image, description);
      article.appendChild(content);

      container.appendChild(article);
      container.scrollTop = container.scrollHeight;
    }

    toast("Image générée.");
  } catch (error) {
    if (errorElement) {
      errorElement.textContent = error.message;
    } else {
      toast(error.message);
    }
  } finally {
    state.generatingImage = false;
    setButtonLoading(button, false);
  }
}

/* =========================================================
   DÉVELOPPEUR
========================================================= */

function addDeveloperShortcut() {
  if ($("#devShortcut")) return;

  const button = document.createElement("button");

  button.id = "devShortcut";
  button.type = "button";
  button.className = "dev-shortcut";
  button.title = "Accès développeur";
  button.textContent = "⚡";

  button.addEventListener("click", () => {
    if (state.user?.role === "developer") {
      showPage("developer");
    } else {
      openDeveloperLogin();
    }
  });

  const profileButton = $("#profileButton");

  if (profileButton?.parentElement) {
    profileButton.parentElement.appendChild(button);
  } else {
    document.body.appendChild(button);
  }
}

function openDeveloperLogin() {
  const modal = openModal("Accès développeur", `
    <form id="developerLoginForm">
      <p>Entre le mot de passe développeur pour activer ton accès.</p>

      <label>
        Mot de passe
        <input
          type="password"
          id="developerPassword"
          autocomplete="current-password"
          required
        >
      </label>

      <p class="form-error" id="developerError"></p>

      <div class="modal-actions">
        <button type="button" class="secondary-button" id="cancelDeveloper">
          Annuler
        </button>

        <button type="submit" class="primary-button" id="unlockDeveloper">
          Activer
        </button>
      </div>
    </form>
  `);

  modal.querySelector("#cancelDeveloper")
    .addEventListener("click", closeModal);

  modal.querySelector("#developerLoginForm")
    .addEventListener("submit", unlockDeveloperMode);
}

async function unlockDeveloperMode(event) {
  event.preventDefault();

  const password = $("#developerPassword")?.value;
  const button = $("#unlockDeveloper");
  const errorElement = $("#developerError");

  setButtonLoading(button, true, "Vérification...");

  try {
    const data = await api("/api/dev/login", {
      method: "POST",
      body: JSON.stringify({ password })
    });

    state.user = data.user;
    state.developerUnlocked = true;

    updateProfileDisplay();
    closeModal();

    toast("Accès développeur activé.");

    showPage("developer");
  } catch (error) {
    if (errorElement) {
      errorElement.textContent = error.message;
    }
  } finally {
    setButtonLoading(button, false);
  }
}

async function loadDeveloperData() {
  if (state.user?.role !== "developer") return;

  try {
    const [statsData, usersData] = await Promise.all([
      api("/api/dev/stats"),
      api("/api/dev/users")
    ]);

    const stats = statsData.stats || {};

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
    toast(error.message);
  }
}

function renderAdminUsers(users) {
  const container = $("#adminUsers");

  if (!container) return;

  container.innerHTML = users.map((user) => `
    <div class="admin-user" data-user-id="${Number(user.id)}">
      <div class="admin-user-info">
        ${avatarHTML(user, "admin-avatar")}

        <div>
          <strong>${escapeHTML(user.displayName || user.username)}</strong>
          <div>${badgeHTML(user)}</div>
          <small>@${escapeHTML(user.username)}</small>
        </div>
      </div>

      <div class="admin-user-actions">
        <button
          type="button"
          class="admin-role-button"
          data-action="role"
          data-id="${Number(user.id)}"
        >
          Rôle
        </button>

        <button
          type="button"
          class="admin-badge-button"
          data-action="badge"
          data-id="${Number(user.id)}"
        >
          Badges
        </button>

        <button
          type="button"
          class="admin-ban-button"
          data-action="${user.banned ? "unban" : "ban"}"
          data-username="${escapeHTML(user.username)}"
        >
          ${user.banned ? "Débannir" : "Bannir"}
        </button>
      </div>
    </div>
  `).join("");

  container.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.action;

      if (action === "role") {
        openRoleManager(Number(button.dataset.id));
      }

      if (action === "badge") {
        openBadgeManager(Number(button.dataset.id));
      }

      if (action === "ban" || action === "unban") {
        executeDeveloperCommand(
          `/${action} ${button.dataset.username}`
        );
      }
    });
  });
}

async function executeDeveloperCommand(command) {
  try {
    const data = await api("/api/dev/command", {
      method: "POST",
      body: JSON.stringify({ command })
    });

    const result = data.result || data.message || "Commande exécutée.";

    toast(result, 4500);

    await loadDeveloperData();

    return result;
  } catch (error) {
    toast(error.message);
    return null;
  }
}

function openCommandManager() {
  const modal = openModal("Console développeur", `
    <form id="developerCommandForm">
      <label>
        Commande
        <input
          id="developerCommandInput"
          placeholder="/help"
          autocomplete="off"
          required
        >
      </label>

      <div class="modal-actions">
        <button type="button" class="secondary-button" id="closeCommand">
          Fermer
        </button>

        <button type="submit" class="primary-button">
          Exécuter
        </button>
      </div>

      <pre id="developerCommandResult"></pre>
    </form>
  `);

  modal.querySelector("#closeCommand")
    .addEventListener("click", closeModal);

  modal.querySelector("#developerCommandForm")
    .addEventListener("submit", async (event) => {
      event.preventDefault();

      const command = $("#developerCommandInput")?.value.trim();

      if (!command) return;

      const result = await executeDeveloperCommand(command);

      if ($("#developerCommandResult")) {
        $("#developerCommandResult").textContent =
          result || "Commande terminée.";
      }
    });
}

function openRoleManager(userId) {
  const modal = openModal("Modifier le rôle", `
    <form id="roleForm">
      <label>
        Nouveau rôle
        <select id="newRole">
          <option value="member">Membre</option>
          <option value="premium">Premium</option>
          <option value="moderator">Modérateur</option>
          <option value="developer">Développeur</option>
        </select>
      </label>

      <p class="form-error" id="roleError"></p>

      <div class="modal-actions">
        <button type="button" class="secondary-button" id="cancelRole">
          Annuler
        </button>

        <button type="submit" class="primary-button">
          Enregistrer
        </button>
      </div>
    </form>
  `);

  modal.querySelector("#cancelRole")
    .addEventListener("click", closeModal);

  modal.querySelector("#roleForm")
    .addEventListener("submit", async (event) => {
      event.preventDefault();

      const role = $("#newRole").value;

      try {
        await api(`/api/dev/users/${userId}/role`, {
          method: "PATCH",
          body: JSON.stringify({ role })
        });

        closeModal();
        toast("Rôle modifié.");
        await loadDeveloperData();
      } catch (error) {
        $("#roleError").textContent = error.message;
      }
    });
}

function openBadgeManager(userId) {
  const badges = Object.entries(BADGES);

  const modal = openModal("Gérer les badges", `
    <div class="badge-manager">
      ${badges.map(([key, badge]) => `
        <div class="badge-manager-row">
          <span class="user-badge badge-${badge.color}">
            ${escapeHTML(badge.label)}
          </span>

          <button
            type="button"
            class="secondary-button"
            data-badge="${key}"
            data-action="add"
          >
            Ajouter
          </button>

          <button
            type="button"
            class="secondary-button"
            data-badge="${key}"
            data-action="remove"
          >
            Retirer
          </button>
        </div>
      `).join("")}
    </div>
  `);

  modal.querySelectorAll("[data-badge]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await api(`/api/dev/users/${userId}/badges`, {
          method: "PATCH",
          body: JSON.stringify({
            badge: button.dataset.badge,
            action: button.dataset.action
          })
        });

        toast("Badge mis à jour.");
        await loadDeveloperData();
      } catch (error) {
        toast(error.message);
      }
    });
  });
}

/* =========================================================
   INTERFACE SUPPLÉMENTAIRE
========================================================= */

function createExtraInterface() {
  addImageButton();
  addDeveloperShortcut();

  if ($("#developerCommandButton")) return;

  const developerPage = $("#developerPage");

  if (developerPage) {
    const button = document.createElement("button");

    button.id = "developerCommandButton";
    button.className = "primary-button";
    button.type = "button";
    button.textContent = "Ouvrir la console";

    button.addEventListener("click", openCommandManager);

    developerPage.prepend(button);
  }
}

/* =========================================================
   ÉVÉNEMENTS
========================================================= */

function bindEvents() {
  $$(".auth-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      setAuthMode(tab.dataset.authMode);
    });
  });

  $("#authForm")?.addEventListener("submit", submitAuth);

  $("#newChatBtn")?.addEventListener("click", createNewChat);

  $("#chatForm")?.addEventListener("submit", sendMessage);

  $("#chatInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage(event);
    }
  });

  $("#chatInput")?.addEventListener("input", (event) => {
    event.target.style.height = "auto";
    event.target.style.height =
      `${Math.min(event.target.scrollHeight, 180)}px`;
  });

  $("#communityForm")?.addEventListener(
    "submit",
    sendCommunityMessage
  );

  $("#communityInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#communityForm")?.requestSubmit();
    }
  });

  $("#profileButton")?.addEventListener("click", openSettings);

  $("#logoutBtn")?.addEventListener("click", logout);

  $("#mobileMenu")?.addEventListener("click", () => {
    $("#sidebar")?.classList.toggle("mobile-open");
  });

  $("#devButton")?.addEventListener("click", () => {
    if (state.user?.role === "developer") {
      showPage("developer");
    } else {
      openDeveloperLogin();
    }
  });

  $$(".nav-item").forEach((item) => {
    item.addEventListener("click", () => {
      showPage(item.dataset.page);
    });
  });

  $$(".suggestion").forEach((button) => {
    button.addEventListener("click", () => {
      const prompt =
        button.dataset.prompt || button.textContent.trim();

      if ($("#chatInput")) {
        $("#chatInput").value = prompt;
        $("#chatForm")?.requestSubmit();
      }
    });
  });
}

/* =========================================================
   LANCEMENT
========================================================= */

document.addEventListener("DOMContentLoaded", initialize);



