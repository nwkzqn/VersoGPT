/* =========================================================
   VERSOGPT V1.2 — APP.JS
   Assistant • Communauté • Profils • Badges • Développeur
========================================================= */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const state = {
  authMode: "login",
  user: null,
  conversationId: null,
  conversations: [],
  messages: [],
  socket: null,
  sending: false,
  communityIds: new Set(),
  developerUnlocked: false
};

/* =========================================================
   BADGES ET RÔLES
========================================================= */

const badgeNames = {
  verified: "✓ Vérifié",
  premium: "✦ Premium",
  developer: "◆ Développeur",
  moderator: "✚ Modérateur",
  early: "★ Ancien membre"
};

const roleNames = {
  member: "Membre",
  moderator: "Modérateur",
  premium: "Premium",
  developer: "Développeur"
};

/* =========================================================
   API
========================================================= */

async function api(url, options = {}) {
  const config = {
    method: options.method || "GET",
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  };

  if (options.body) {
    config.body = JSON.stringify(options.body);
  }

  const response = await fetch(url, config);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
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

function formatTime(value) {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleDateString("fr-FR");
}

function showToast(message) {
  const toast = $("#toast");

  if (!toast) return;

  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(showToast.timeout);

  showToast.timeout = setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

function getDisplayName(user) {
  return user?.displayName ||
    user?.display_name ||
    user?.username ||
    "Utilisateur";
}

function isDeveloper() {
  return state.user?.role === "developer";
}

/* =========================================================
   AFFICHAGE DES MESSAGES
========================================================= */

function formatMessageText(value) {
  let text = escapeHTML(value);

  // Blocs de code
  const codeBlocks = [];

  text = text.replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_, language, code) => {
    const index = codeBlocks.length;

    codeBlocks.push(
      `<pre><code>${code.trim()}</code></pre>`
    );

    return `%%CODEBLOCK${index}%%`;
  });

  // Code en ligne
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Gras
  text = text.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");

  // Italique
  text = text.replace(/\*(.*?)\*/g, "<em>$1</em>");

  // Liens sécurisés
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) => {
      const safeUrl = escapeHTML(url);

      return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
  );

  // Retours à la ligne
  text = text.replace(/\n/g, "<br>");

  // Restauration des blocs de code
  text = text.replace(/%%CODEBLOCK(\d+)%%/g, (_, index) => {
    return codeBlocks[Number(index)] || "";
  });

  return text;
}

/* =========================================================
   AUTHENTIFICATION
========================================================= */

function setAuthMode(mode) {
  state.authMode = mode === "register" ? "register" : "login";

  $$(".auth-tab").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.authMode === state.authMode
    );
  });

  const submit = $("#authSubmit");
  const password = $("#authPassword");

  if (submit) {
    submit.textContent = state.authMode === "register"
      ? "Créer mon compte"
      : "Se connecter";
  }

  if (password) {
    password.autocomplete = state.authMode === "register"
      ? "new-password"
      : "current-password";
  }

  const error = $("#authError");

  if (error) error.textContent = "";
}

async function handleAuth(event) {
  event.preventDefault();

  const username = $("#authUsername")?.value.trim();
  const password = $("#authPassword")?.value;

  const submit = $("#authSubmit");
  const error = $("#authError");

  if (!username || !password) return;

  if (submit) {
    submit.disabled = true;
    submit.textContent = "Chargement...";
  }

  if (error) error.textContent = "";

  try {
    const endpoint = state.authMode === "register"
      ? "/api/register"
      : "/api/login";

    const result = await api(endpoint, {
      method: "POST",
      body: { username, password }
    });

    state.user = result.user;

    await startApplication();

    showToast(
      state.authMode === "register"
        ? "Compte créé avec succès."
        : "Connexion réussie."
    );
  } catch (err) {
    if (error) error.textContent = err.message;
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.textContent = state.authMode === "register"
        ? "Créer mon compte"
        : "Se connecter";
    }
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
  state.conversationId = null;
  state.messages = [];
  state.conversations = [];

  $("#app")?.classList.add("hidden");
  $("#authScreen")?.classList.remove("hidden");

  $("#authForm")?.reset();

  setAuthMode("login");
}

/* =========================================================
   DÉMARRAGE APPLICATION
========================================================= */

async function startApplication() {
  if (!state.user) return;

  $("#authScreen")?.classList.add("hidden");
  $("#app")?.classList.remove("hidden");

  updateProfile();

  await loadConversations();
  await loadCommunityMessages();

  connectCommunity();

  showPage("assistant");
}

async function restoreSession() {
  try {
    const result = await api("/api/me");

    state.user = result.user;

    await startApplication();
  } catch {
    $("#authScreen")?.classList.remove("hidden");
    $("#app")?.classList.add("hidden");
  }
}

/* =========================================================
   PROFIL
========================================================= */

function updateProfile() {
  if (!state.user) return;

  const username = getDisplayName(state.user);

  const avatar = $("#profileAvatar");
  const name = $("#profileName");
  const role = $("#profileRole");
  const welcome = $("#welcomeName");
  const devButton = $("#devButton");

  if (avatar) {
    if (state.user.avatar) {
      avatar.innerHTML = `<img src="${escapeHTML(state.user.avatar)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit">`;
    } else {
      avatar.textContent = username.charAt(0).toUpperCase();
    }
  }

  if (name) name.textContent = username;

  if (role) {
    role.textContent = roleNames[state.user.role] || "Membre";
  }

  if (welcome) welcome.textContent = username;

  if (devButton) {
    devButton.classList.toggle("hidden", !isDeveloper());
  }
}

async function editProfile() {
  if (!state.user) return;

  const displayName = prompt(
    "Ton nom affiché :",
    getDisplayName(state.user)
  );

  if (displayName === null) return;

  const bio = prompt(
    "Ta description (160 caractères maximum) :",
    state.user.bio || ""
  );

  if (bio === null) return;

  const avatar = prompt(
    "URL HTTPS de ton avatar (laisse vide pour aucun avatar) :",
    state.user.avatar || ""
  );

  if (avatar === null) return;

  try {
    const result = await api("/api/profile", {
      method: "PATCH",
      body: {
        displayName,
        bio,
        avatar
      }
    });

    state.user = result.user;

    updateProfile();
    showToast("Profil mis à jour.");
  } catch (error) {
    showToast(error.message);
  }
}

/* =========================================================
   NAVIGATION
========================================================= */

function showPage(page) {
  const pages = {
    assistant: $("#assistantPage"),
    community: $("#communityPage"),
    developer: $("#developerPage")
  };

  if (!pages[page]) return;

  if (page === "developer" && !isDeveloper()) {
    showToast("Accès réservé aux développeurs.");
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

  if ($("#pageTitle")) {
    $("#pageTitle").textContent = titles[page];
  }

  $("#sidebar")?.classList.remove("mobile-open");

  if (page === "developer") {
    loadDeveloperPanel();
  }
}

/* =========================================================
   HISTORIQUE
========================================================= */

async function loadConversations() {
  try {
    const result = await api("/api/conversations");

    state.conversations = result.conversations || [];

    renderHistory();
  } catch (error) {
    showToast(error.message);
  }
}

function renderHistory() {
  const container = $("#historyList");

  if (!container) return;

  if (!state.conversations.length) {
    container.innerHTML = `
      <div class="empty-history">Aucune discussion</div>
    `;
    return;
  }

  container.innerHTML = state.conversations.map((conversation) => `
    <button
      class="history-item ${conversation.id === state.conversationId ? "selected" : ""}"
      type="button"
      data-conversation="${escapeHTML(conversation.id)}"
      title="${escapeHTML(conversation.title)}"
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
    const result = await api(`/api/conversations/${encodeURIComponent(id)}`);

    state.conversationId = result.conversation.id;
    state.messages = result.messages || [];

    renderMessages();
    renderHistory();
  } catch (error) {
    showToast(error.message);
  }
}

async function newConversation() {
  state.conversationId = null;
  state.messages = [];

  renderMessages();
  renderHistory();

  $("#welcome")?.classList.remove("hidden");
  $(".suggestions")?.classList.remove("hidden");

  $("#chatInput")?.focus();
}

/* =========================================================
   MESSAGES ASSISTANT
========================================================= */

function renderMessages() {
  const container = $("#messageList");

  if (!container) return;

  container.innerHTML = "";

  const hasMessages = state.messages.length > 0;

  $("#welcome")?.classList.toggle("hidden", hasMessages);
  $(".suggestions")?.classList.toggle("hidden", hasMessages);

  state.messages.forEach((message) => {
    addMessageToDOM(message.role, message.content, message.created_at);
  });

  container.scrollTop = container.scrollHeight;
}

function addMessageToDOM(role, content, createdAt = nowISO()) {
  const container = $("#messageList");

  if (!container) return;

  const assistant = role === "assistant";

  const row = document.createElement("div");
  row.className = "message-row";

  const avatar = document.createElement("div");
  avatar.className = `message-avatar ${assistant ? "assistant" : ""}`;
  avatar.textContent = assistant ? "V" : getDisplayName(state.user).charAt(0).toUpperCase();

  const messageContent = document.createElement("div");
  messageContent.className = "message-content";

  const meta = document.createElement("div");
  meta.className = "message-meta";

  const author = document.createElement("strong");
  author.textContent = assistant ? "VersoGPT" : getDisplayName(state.user);

  const time = document.createElement("span");
  time.textContent = formatTime(createdAt);

  meta.append(author, time);

  const text = document.createElement("div");
  text.className = "message-text";
  text.innerHTML = formatMessageText(content);

  messageContent.append(meta, text);
  row.append(avatar, messageContent);
  container.append(row);

  container.scrollTop = container.scrollHeight;
}

function nowISO() {
  return new Date().toISOString();
}

function showTyping() {
  const container = $("#messageList");

  if (!container) return;

  removeTyping();

  const typing = document.createElement("div");
  typing.id = "typingIndicator";
  typing.className = "typing-indicator";

  typing.innerHTML = `
    <div class="message-avatar assistant">V</div>
    <div class="typing-dots">
      <i></i><i></i><i></i>
    </div>
  `;

  container.append(typing);
  container.scrollTop = container.scrollHeight;
}

function removeTyping() {
  $("#typingIndicator")?.remove();
}

/* =========================================================
   ENVOI MESSAGE IA
========================================================= */

async function sendMessage(textValue) {
  const input = $("#chatInput");
  const message = String(textValue ?? input?.value ?? "").trim();

  if (!message || state.sending) return;

  state.sending = true;

  if (input) {
    input.value = "";
    input.style.height = "auto";
  }

  $("#sendButton")?.setAttribute("disabled", "true");

  $("#welcome")?.classList.add("hidden");
  $(".suggestions")?.classList.add("hidden");

  addMessageToDOM("user", message);

  showTyping();

  try {
    const result = await api("/api/chat", {
      method: "POST",
      body: {
        message,
        conversationId: state.conversationId
      }
    });

    state.conversationId = result.conversationId;

    const answer = result.reply || result.message || "";

    removeTyping();

    state.messages.push(
      { role: "user", content: message },
      { role: "assistant", content: answer }
    );

    addMessageToDOM("assistant", answer);

    await loadConversations();
  } catch (error) {
    removeTyping();

    addMessageToDOM(
      "assistant",
      `Une erreur est survenue : ${error.message}`
    );
  } finally {
    state.sending = false;
    $("#sendButton")?.removeAttribute("disabled");
    input?.focus();
  }
}

/* =========================================================
   COMMUNAUTÉ
========================================================= */

async function loadCommunityMessages() {
  try {
    const result = await api("/api/community/messages");

    const messages = result.messages || [];

    state.communityIds = new Set(
      messages.map((message) => message.id)
    );

    renderCommunityMessages(messages);
  } catch (error) {
    showToast(error.message);
  }
}

function renderBadges(badges = []) {
  if (!Array.isArray(badges)) return "";

  return badges
    .filter((badge) => badgeNames[badge])
    .map((badge) => `
      <span class="badge">${escapeHTML(badgeNames[badge])}</span>
    `)
    .join("");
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

  container.innerHTML = "";

  messages.forEach((message) => {
    appendCommunityMessage(message, false);
  });

  container.scrollTop = container.scrollHeight;
}

function appendCommunityMessage(message, scroll = true) {
  const container = $("#communityMessages");

  if (!container || !message) return;

  if (state.communityIds.has(message.id)) return;

  state.communityIds.add(message.id);

  $(".room-welcome")?.remove();

  const user = message.user || {};

  const name = getDisplayName(user);
  const avatarText = name.charAt(0).toUpperCase();

  const article = document.createElement("article");
  article.className = "community-message";

  const avatar = document.createElement("div");
  avatar.className = "community-avatar";

  if (user.avatar) {
    const image = document.createElement("img");
    image.src = user.avatar;
    image.alt = "";
    image.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:inherit";
    avatar.append(image);
  } else {
    avatar.textContent = avatarText;
  }

  const body = document.createElement("div");
  body.className = "community-message-body";

  const meta = document.createElement("div");
  meta.className = "community-message-meta";

  const author = document.createElement("strong");
  author.textContent = name;

  const role = document.createElement("span");
  role.className = "role-label";
  role.textContent = roleNames[user.role] || "Membre";

  const badges = document.createElement("span");
  badges.className = "badges";
  badges.innerHTML = renderBadges(user.badges);

  const time = document.createElement("time");
  time.textContent = formatTime(message.created_at);

  meta.append(author, role, badges, time);

  const text = document.createElement("p");
  text.innerHTML = formatMessageText(message.content);

  body.append(meta, text);
  article.append(avatar, body);

  container.append(article);

  if (scroll) {
    container.scrollTop = container.scrollHeight;
  }
}

async function sendCommunityMessage(event) {
  event.preventDefault();

  const input = $("#communityInput");
  const content = input?.value.trim();

  if (!content) return;

  const button = $("#communityForm button");

  if (button) button.disabled = true;

  try {
    const result = await api("/api/community/messages", {
      method: "POST",
      body: { content }
    });

    if (result.message) {
      appendCommunityMessage(result.message);
    }

    input.value = "";
  } catch (error) {
    showToast(error.message);
  } finally {
    if (button) button.disabled = false;
    input?.focus();
  }
}

/* =========================================================
   SOCKET.IO
========================================================= */

function connectCommunity() {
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
    console.log("Connecté à la communauté.");
  });

  state.socket.on("community:online", (count) => {
    const online = $("#onlineCount");

    if (online) online.textContent = count;

    const statOnline = $("#statOnline");

    if (statOnline) statOnline.textContent = count;
  });

  state.socket.on("community:message", (message) => {
    appendCommunityMessage(message);
  });

  state.socket.on("community:announcement", (announcement) => {
    showToast(`ANNONCE : ${announcement.content}`);
  });

  state.socket.on("connect_error", (error) => {
    console.warn("Connexion communauté :", error.message);
  });
}

/* =========================================================
   PANNEAU DÉVELOPPEUR
========================================================= */

async function loadDeveloperPanel() {
  if (!isDeveloper()) return;

  try {
    const [stats, usersResult] = await Promise.all([
      api("/api/dev/stats"),
      api("/api/users")
    ]);

    updateDeveloperStats(stats);
    renderAdminUsers(usersResult.users || []);
  } catch (error) {
    showToast(error.message);
  }
}

function updateDeveloperStats(stats) {
  if ($("#statUsers")) {
    $("#statUsers").textContent = stats.users ?? 0;
  }

  if ($("#statMessages")) {
    $("#statMessages").textContent = stats.messages ?? 0;
  }

  if ($("#statConversations")) {
    $("#statConversations").textContent = stats.conversations ?? 0;
  }

  if ($("#statOnline")) {
    $("#statOnline").textContent = stats.online ?? 0;
  }
}

function renderAdminUsers(users) {
  const container = $("#adminUsers");

  if (!container) return;

  if (!users.length) {
    container.textContent = "Aucun utilisateur.";
    return;
  }

  container.innerHTML = users.map((user) => {
    const options = Object.entries(roleNames).map(([value, label]) => `
      <option value="${value}" ${user.role === value ? "selected" : ""}>
        ${label}
      </option>
    `).join("");

    return `
      <div class="admin-user" data-user-id="${escapeHTML(user.id)}">
        <div class="admin-user-info">
          <div class="community-avatar">
            ${escapeHTML(getDisplayName(user).charAt(0).toUpperCase())}
          </div>

          <div>
            <strong>${escapeHTML(getDisplayName(user))}</strong>
            <small>@${escapeHTML(user.username)} · ${escapeHTML(formatDate(user.created_at))}</small>
            <div class="badges">${renderBadges(user.badges)}</div>
          </div>
        </div>

        <div class="admin-actions">
          <select class="admin-role" aria-label="Rôle utilisateur">
            ${options}
          </select>

          <select class="admin-badge" aria-label="Badge utilisateur">
            <option value="">Choisir un badge</option>
            ${Object.entries(badgeNames).map(([value, label]) => `
              <option value="${value}">${escapeHTML(label)}</option>
            `).join("")}
          </select>

          <button class="admin-save" type="button" data-action="save-role">
            Rôle
          </button>

          <button class="admin-save" type="button" data-action="add-badge">
            Ajouter badge
          </button>
        </div>
      </div>
    `;
  }).join("");

  $$(".admin-user").forEach((row) => {
    const id = row.dataset.userId;

    row.querySelector('[data-action="save-role"]')
      ?.addEventListener("click", () => updateUserRole(id, row));

    row.querySelector('[data-action="add-badge"]')
      ?.addEventListener("click", () => addUserBadge(id, row));
  });
}

async function updateUserRole(id, row) {
  const role = row.querySelector(".admin-role")?.value;
  const button = row.querySelector('[data-action="save-role"]');

  if (button) button.disabled = true;

  try {
    await api(`/api/dev/users/${encodeURIComponent(id)}/role`, {
      method: "POST",
      body: { role }
    });

    showToast("Rôle mis à jour.");

    await loadDeveloperPanel();

    if (id === state.user.id) {
      const result = await api("/api/me");
      state.user = result.user;
      updateProfile();
    }
  } catch (error) {
    showToast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

async function addUserBadge(id, row) {
  const badge = row.querySelector(".admin-badge")?.value;
  const button = row.querySelector('[data-action="add-badge"]');

  if (!badge) {
    showToast("Choisis un badge.");
    return;
  }

  if (button) button.disabled = true;

  try {
    await api(`/api/dev/users/${encodeURIComponent(id)}/badges`, {
      method: "POST",
      body: { badge }
    });

    showToast("Badge ajouté.");

    await loadDeveloperPanel();
  } catch (error) {
    showToast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

/* =========================================================
   COMMANDES DÉVELOPPEUR
========================================================= */

async function runDeveloperCommand(command) {
  if (!isDeveloper()) {
    showToast("Accès refusé.");
    return;
  }

  try {
    const result = await api("/api/dev/command", {
      method: "POST",
      body: { command }
    });

    if (result.output) {
      alert(result.output);
    }
  } catch (error) {
    showToast(error.message);
  }
}

function openDeveloperCommand() {
  if (!isDeveloper()) return;

  const command = prompt(
    "Commande développeur :\n/help pour afficher les commandes"
  );

  if (!command) return;

  runDeveloperCommand(command);
}

/* =========================================================
   ÉVÉNEMENTS
========================================================= */

function bindEvents() {
  // Connexion / inscription
  $$(".auth-tab").forEach((button) => {
    button.addEventListener("click", () => {
      setAuthMode(button.dataset.authMode);
    });
  });

  $("#authForm")?.addEventListener("submit", handleAuth);

  // Déconnexion
  $("#logoutBtn")?.addEventListener("click", logout);

  // Navigation
  $$(".nav-item").forEach((button) => {
    button.addEventListener("click", () => {
      showPage(button.dataset.page);
    });
  });

  // Nouvelle discussion
  $("#newChatBtn")?.addEventListener("click", newConversation);

  // Profil
  $("#profileButton")?.addEventListener("click", editProfile);

  // Menu téléphone
  $("#mobileMenu")?.addEventListener("click", () => {
    $("#sidebar")?.classList.toggle("mobile-open");
  });

  // Assistant
  $("#chatForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  // Entrée pour envoyer, Maj + Entrée pour nouvelle ligne
  $("#chatInput")?.addEventListener("keydown", (event) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.isComposing
    ) {
      event.preventDefault();
      $("#chatForm")?.requestSubmit();
    }
  });

  // Ajustement hauteur textarea
  $("#chatInput")?.addEventListener("input", (event) => {
    const input = event.target;

    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  });

  // Suggestions
  $$(".suggestion").forEach((button) => {
    button.addEventListener("click", () => {
      const promptText = button.dataset.prompt;

      if (promptText) {
        sendMessage(promptText);
      }
    });
  });

  // Communauté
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

  // Développeur
  $("#devButton")?.addEventListener("click", () => {
    showPage("developer");
  });

  // Raccourci développeur : Ctrl + Shift + K
  document.addEventListener("keydown", (event) => {
    if (
      event.ctrlKey &&
      event.shiftKey &&
      event.key.toLowerCase() === "k"
    ) {
      event.preventDefault();
      openDeveloperCommand();
    }

    if (event.key === "Escape") {
      $("#sidebar")?.classList.remove("mobile-open");
    }
  });
}

/* =========================================================
   INITIALISATION
========================================================= */

document.addEventListener("DOMContentLoaded", async () => {
  bindEvents();

  setAuthMode("login");

  await restoreSession();
});



