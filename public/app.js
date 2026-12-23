
const $ = (selector) => document.querySelector(selector);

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

const badgeNames = {
  verified: "✓ Vérifié",
  premium: "✦ Premium",
  developer: "◆ Développeur",
  moderator: "✚ Modérateur",
  early: "★ Fondateur"
};

const roleNames = {
  member: "Membre",
  moderator: "Modérateur",
  premium: "Premium",
  developer: "Développeur"
};

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatMessage(value) {
  const blocks = [];

  let safe = escapeHTML(value).replace(
    /```([\s\S]*?)```/g,
    (_, code) => {
      blocks.push(`<pre><code>${code.trim()}</code></pre>`);
      return `%%CODE_BLOCK_${blocks.length - 1}%%`;
    }
  );

  safe = safe
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");

  return safe.replace(
    /%%CODE_BLOCK_(\d+)%%/g,
    (_, index) => blocks[Number(index)]
  );
}

function toast(message) {
  const element = $("#toast");
  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(() => {
    element.classList.remove("show");
  }, 2800);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? {
        "Content-Type": "application/json"
      } : {}),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `Erreur HTTP ${response.status}`);
  }

  return data;
}

function showAuth() {
  $("#authScreen")?.classList.remove("hidden");
  $("#app")?.classList.add("hidden");
}

function showApp() {
  $("#authScreen")?.classList.add("hidden");
  $("#app")?.classList.remove("hidden");
}

function setAuthMode(mode) {
  state.authMode = mode;

  document.querySelectorAll(".auth-tab").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.auth === mode
    );
  });

  const submit = $("#authSubmit");
  if (submit) {
    submit.innerHTML = mode === "login"
      ? 'Se connecter <span>→</span>'
      : 'Créer mon compte <span>→</span>';
  }

  const password = $("#authPassword");
  if (password) {
    password.autocomplete =
      mode === "login" ? "current-password" : "new-password";
  }

  if ($("#authError")) {
    $("#authError").textContent = "";
  }
}

async function handleAuth(event) {
  event.preventDefault();

  const username = $("#authUsername").value.trim();
  const password = $("#authPassword").value;

  const submit = $("#authSubmit");
  submit.disabled = true;

  $("#authError").textContent = "";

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
    $("#authError").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function startApplication() {
  showApp();
  updateProfile();

  await loadConversations();
  await loadCommunityMessages();

  connectCommunity();
  showPage("assistant");
}

function updateProfile() {
  if (!state.user) return;

  $("#profileName").textContent = state.user.username;
  $("#profileRole").textContent =
    roleNames[state.user.role] || "Membre";

  $("#profileAvatar").textContent =
    state.user.username.slice(0, 1).toUpperCase();

  $("#welcomeName").textContent = state.user.username;

  $("#devButton").classList.toggle(
    "hidden",
    state.user.role !== "developer"
  );
}

function showPage(page) {
  const isCommunity = page === "community";
  const isDeveloper = page === "developer";

  if (isDeveloper && state.user?.role !== "developer") {
    toast("Accès développeur refusé.");
    return;
  }

  $("#assistantPage").classList.toggle(
    "hidden",
    page !== "assistant"
  );

  $("#communityPage").classList.toggle(
    "hidden",
    !isCommunity
  );

  $("#developerPage").classList.toggle(
    "hidden",
    !isDeveloper
  );

  $("#pageTitle").textContent = isCommunity
    ? "Chat communautaire"
    : isDeveloper
      ? "Développeur"
      : "Assistant IA";

  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.page === page
    );
  });

  if (isDeveloper) loadDeveloperPanel();
  if (isCommunity) loadCommunityMessages();

  $("#sidebar")?.classList.remove("mobile-open");
}

function renderBadges(badges = []) {
  if (!Array.isArray(badges) || !badges.length) return "";

  return `<span class="badges">${badges.map(badge => {
    const label = badgeNames[badge];

    return label
      ? `<span class="badge badge-${escapeHTML(badge)}">${escapeHTML(label)}</span>`
      : "";
  }).join("")}</span>`;
}

function scrollMessagesToBottom() {
  const list = $("#messageList");
  if (!list) return;

  requestAnimationFrame(() => {
    list.scrollTop = list.scrollHeight;
  });
}

function addChatMessage(role, content) {
  $("#welcome")?.classList.add("hidden");

  const row = document.createElement("article");
  row.className = `message-row ${role}`;

  const avatar = role === "assistant"
    ? "V"
    : (state.user?.username || "?").slice(0, 1).toUpperCase();

  const author = role === "assistant"
    ? "VersoGPT"
    : state.user?.username || "Vous";

  const label = role === "assistant" ? "IA" : "VOUS";

  row.innerHTML = `
    <div class="message-avatar ${role}">${escapeHTML(avatar)}</div>
    <div class="message-content">
      <div class="message-meta">
        <strong>${escapeHTML(author)}</strong>
        <span>${label}</span>
      </div>
      <div class="message-text">${formatMessage(content)}</div>
    </div>
  `;

  $("#messageList").appendChild(row);
  scrollMessagesToBottom();
}

function showTyping() {
  hideTyping();

  const typing = document.createElement("div");
  typing.id = "typingIndicator";
  typing.className = "typing-indicator";

  typing.innerHTML = `
    <div class="message-avatar assistant">V</div>
    <div class="typing-dots"><i></i><i></i><i></i></div>
  `;

  $("#messageList").appendChild(typing);
  scrollMessagesToBottom();
}

function hideTyping() {
  $("#typingIndicator")?.remove();
}

function renderConversation(messages) {
  const list = $("#messageList");
  list.innerHTML = "";

  $("#welcome").classList.toggle(
    "hidden",
    messages.length > 0
  );

  messages.forEach(message => {
    addChatMessage(
      message.role === "assistant" ? "assistant" : "user",
      message.content
    );
  });

  scrollMessagesToBottom();
}

async function sendChatMessage(text) {
  if (state.sending || !text.trim()) return;

  state.sending = true;

  const sendButton = $("#sendButton");
  const input = $("#chatInput");

  sendButton.disabled = true;
  input.value = "";
  input.style.height = "auto";

  addChatMessage("user", text);
  showTyping();

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        conversationId: state.conversationId,
        message: text
      })
    });

    state.conversationId = data.conversationId;

    hideTyping();
    addChatMessage("assistant", data.answer);

    await loadConversations();
  } catch (error) {
    hideTyping();

    addChatMessage(
      "assistant",
      `Je n'ai pas pu répondre : ${error.message}`
    );
  } finally {
    state.sending = false;
    sendButton.disabled = false;
    input.focus();
  }
}

async function loadConversations() {
  try {
    state.conversations = await api("/api/conversations");

    const list = $("#historyList");
    list.innerHTML = "";

    if (!state.conversations.length) {
      list.innerHTML =
        '<div class="empty-history">Tes discussions apparaîtront ici.</div>';
      return;
    }

    state.conversations.forEach(conversation => {
      const button = document.createElement("button");

      button.className = "history-item";
      button.textContent = conversation.title;
      button.title = conversation.title;

      if (
        Number(conversation.id) ===
        Number(state.conversationId)
      ) {
        button.classList.add("selected");
      }

      button.addEventListener("click", () => {
        openConversation(conversation.id);
      });

      list.appendChild(button);
    });
  } catch (error) {
    console.error("Historique :", error);
  }
}

async function openConversation(id) {
  try {
    const data = await api(`/api/conversations/${id}`);

    state.conversationId = data.conversation.id;
    state.messages = data.messages;

    showPage("assistant");
    renderConversation(data.messages);

    await loadConversations();
  } catch (error) {
    toast(error.message);
  }
}

function newConversation() {
  state.conversationId = null;
  state.messages = [];

  $("#messageList").innerHTML = "";
  $("#welcome").classList.remove("hidden");

  loadConversations();
  showPage("assistant");

  $("#chatInput").focus();
}

function connectCommunity() {
  if (typeof io !== "function") {
    console.warn("Socket.IO indisponible.");
    return;
  }

  state.socket?.disconnect();

  state.socket = io({
    withCredentials: true,
    reconnection: true
  });

  state.socket.on("community:online", data => {
    const count = Number(data.count) || 0;

    $("#onlineCount").textContent = count;
    $("#communityOnline").textContent = count;
  });

  state.socket.on("community:message", message => {
    renderCommunityMessage(message);
  });

  state.socket.on("connect_error", error => {
    console.warn("Communauté :", error.message);
  });
}

function renderCommunityMessage(message) {
  if (!message || message.id == null) return;

  const messageId = String(message.id);

  if (state.communityIds.has(messageId)) return;
  state.communityIds.add(messageId);

  const list = $("#communityMessages");
  $(".room-welcome")?.remove();

  const row = document.createElement("article");
  row.className = "community-message";

  const initial = (message.username || "?")
    .slice(0, 1)
    .toUpperCase();

  const role = roleNames[message.role] || "Membre";

  row.innerHTML = `
    <div class="community-avatar">${escapeHTML(initial)}</div>
    <div class="community-message-body">
      <div class="community-message-meta">
        <strong>${escapeHTML(message.username || "Membre")}</strong>
        <span class="role-label role-${escapeHTML(message.role || "member")}">${escapeHTML(role)}</span>
        ${renderBadges(message.badges || [])}
        <time>${formatTime(message.created_at)}</time>
      </div>
      <p>${formatMessage(message.content)}</p>
    </div>
  `;

  list.appendChild(row);
  list.scrollTop = list.scrollHeight;
}

function formatTime(date) {
  const parsed = new Date(date);

  if (Number.isNaN(parsed.getTime())) return "";

  return parsed.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

async function loadCommunityMessages() {
  try {
    const messages = await api("/api/community/messages");
    const list = $("#communityMessages");

    list.innerHTML = "";
    state.communityIds.clear();

    if (!messages.length) {
      list.innerHTML = `
        <div class="room-welcome">
          <div class="room-welcome-icon">✦</div>
          <h3>Bienvenue dans le salon !</h3>
          <p>Respecte les autres membres et profite de la discussion.</p>
        </div>
      `;
      return;
    }

    messages.forEach(renderCommunityMessage);
    list.scrollTop = list.scrollHeight;
  } catch (error) {
    console.error("Messages communautaires :", error);
  }
}

async function sendCommunityMessage(event) {
  event.preventDefault();

  const input = $("#communityInput");
  const content = input.value.trim();

  if (!content) return;

  input.disabled = true;

  try {
    const data = await api("/api/community/messages", {
      method: "POST",
      body: JSON.stringify({ content })
    });

    renderCommunityMessage(data.message);
    input.value = "";
  } catch (error) {
    toast(error.message);
  } finally {
    input.disabled = false;
    input.focus();
  }
}

async function loadDeveloperPanel() {
  if (state.user?.role !== "developer") return;

  try {
    const stats = await api("/api/dev/stats");

    $("#statUsers").textContent = stats.users;
    $("#statMessages").textContent = stats.messages;
    $("#statConversations").textContent = stats.conversations;
    $("#statOnline").textContent = stats.online;

    const users = await api("/api/users");
    const container = $("#adminUsers");

    container.innerHTML = "";

    users.forEach(user => {
      const card = document.createElement("div");
      card.className = "admin-user";

      const options = Object.entries(roleNames).map(
        ([value, label]) => `
          <option value="${value}" ${
            user.role === value ? "selected" : ""
          }>${escapeHTML(label)}</option>
        `
      ).join("");

      card.innerHTML = `
        <div class="admin-user-info">
          <div class="community-avatar">${escapeHTML(user.username.slice(0, 1).toUpperCase())}</div>
          <div>
            <strong>${escapeHTML(user.username)}</strong>
            <small>ID #${user.id}</small>
          </div>
        </div>
        <div class="admin-actions">
          <select class="role-select" aria-label="Rôle de ${escapeHTML(user.username)}">
            ${options}
          </select>
          <select class="badge-select" aria-label="Badge à attribuer">
            <option value="">Ajouter un badge</option>
            <option value="verified">Vérifié</option>
            <option value="premium">Premium</option>
            <option value="developer">Développeur</option>
            <option value="moderator">Modérateur</option>
            <option value="early">Fondateur</option>
          </select>
          <button class="admin-save">Appliquer</button>
        </div>
      `;

      const roleSelect = card.querySelector(".role-select");
      const badgeSelect = card.querySelector(".badge-select");
      const saveButton = card.querySelector(".admin-save");

      saveButton.addEventListener("click", async () => {
        saveButton.disabled = true;

        try {
          if (roleSelect.value !== user.role) {
            await api(`/api/dev/users/${user.id}/role`, {
              method: "POST",
              body: JSON.stringify({
                role: roleSelect.value
              })
            });
          }

          if (badgeSelect.value) {
            await api(`/api/dev/users/${user.id}/badges`, {
              method: "POST",
              body: JSON.stringify({
                badge: badgeSelect.value
              })
            });
          }

          toast("Modifications enregistrées.");
          await loadDeveloperPanel();
        } catch (error) {
          toast(error.message);
        } finally {
          saveButton.disabled = false;
        }
      });

      container.appendChild(card);
    });
  } catch (error) {
    toast(error.message);
  }
}

async function unlockDeveloperMode() {
  const password = window.prompt(
    "Mot de passe développeur :"
  );

  if (password === null || !password) return;

  try {
    const data = await api("/api/dev/login", {
      method: "POST",
      body: JSON.stringify({ password })
    });

    state.user = data.user;
    updateProfile();

    toast("Mode développeur activé.");
    showPage("developer");
  } catch (error) {
    toast(error.message);
  }
}

function bindEvents() {
  $("#authForm")?.addEventListener("submit", handleAuth);

  document.querySelectorAll(".auth-tab").forEach(button => {
    button.addEventListener("click", () => {
      setAuthMode(button.dataset.auth);
    });
  });

  document.querySelectorAll(".nav-item").forEach(button => {
    button.addEventListener("click", () => {
      showPage(button.dataset.page);
    });
  });

  $("#newChatBtn")?.addEventListener("click", newConversation);

  $("#chatForm")?.addEventListener("submit", event => {
    event.preventDefault();
    sendChatMessage($("#chatInput").value);
  });

  $("#chatInput")?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm").requestSubmit();
    }
  });

  $("#chatInput")?.addEventListener("input", event => {
    const input = event.target;

    input.style.height = "auto";
    input.style.height =
      `${Math.min(input.scrollHeight, 180)}px`;
  });

  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      sendChatMessage(button.dataset.prompt || "");
    });
  });

  $("#communityForm")?.addEventListener(
    "submit",
    sendCommunityMessage
  );

  $("#devButton")?.addEventListener("click", () => {
    showPage("developer");
  });

  $("#logoutBtn")?.addEventListener("click", async () => {
    try {
      await api("/api/logout", { method: "POST" });
    } catch (error) {
      console.error("Déconnexion :", error);
    }

    state.socket?.disconnect();

    state.user = null;
    state.conversationId = null;
    state.conversations = [];
    state.messages = [];
    state.communityIds.clear();

    showAuth();
  });

  $("#mobileMenu")?.addEventListener("click", () => {
    $("#sidebar")?.classList.toggle("mobile-open");
  });
}

async function boot() {
  bindEvents();

  try {
    const data = await api("/api/me");

    state.user = data.user;
    await startApplication();
  } catch {
    showAuth();
  }
}

boot();
