
"use strict";

const $ = id => document.getElementById(id);

let token = localStorage.getItem("versogpt_token");
let player = null;
let messages = [];
let conversations = [];

function authHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`
  };
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...authHeaders(),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function showView(view) {
  ["chatView", "premiumView", "devView"].forEach(id => {
    $(id).classList.toggle("hidden", id !== view);
  });
}

function updateAccount() {
  $("account").textContent = player.nickname;

  $("userBadge").textContent = player.dev
    ? "◆ DÉVELOPPEUR"
    : player.premium
      ? "★ PREMIUM"
      : "";

  $("userBadge").className = player.dev
    ? "dev-badge"
    : player.premium
      ? "premium-badge"
      : "";

  $("devTab").classList.toggle("hidden", !player.dev);
}

function showApp() {
  $("login").classList.add("hidden");
  $("appContent").classList.remove("hidden");
  updateAccount();
  showView("chatView");
}

function renderMessages() {
  const container = $("messages");
  container.innerHTML = "";

  if (!messages.length) {
    container.innerHTML = `
      <div class="welcome">
        <h1>Que veux-tu faire aujourd'hui ?</h1>
        <p>Pose une question à VersoGPT.</p>
      </div>`;
    return;
  }

  messages.forEach(message => {
    const element = document.createElement("div");
    element.className = `message ${message.role}`;

    const label = document.createElement("strong");
    label.textContent = message.role === "user"
      ? player.nickname
      : "VersoGPT";

    const content = document.createElement("div");
    content.textContent = message.content;

    element.append(label, content);
    container.appendChild(element);
  });

  container.scrollTop = container.scrollHeight;
}

function saveConversation() {
  if (!messages.length) return;

  const first = messages.find(m => m.role === "user");
  const title = first
    ? first.content.slice(0, 40)
    : "Nouvelle conversation";

  const existing = conversations.find(c => c.id === currentConversationId);

  if (existing) {
    existing.messages = [...messages];
    existing.title = title;
  } else {
    currentConversationId = crypto.randomUUID();

    conversations.unshift({
      id: currentConversationId,
      title,
      messages: [...messages]
    });
  }

  localStorage.setItem(
    "versogpt_history",
    JSON.stringify(conversations)
  );

  renderHistory();
}

let currentConversationId = null;

function renderHistory() {
  const history = $("history");
  history.innerHTML = "";

  conversations.forEach(conversation => {
    const button = document.createElement("button");
    button.textContent = conversation.title;
    button.addEventListener("click", () => {
      currentConversationId = conversation.id;
      messages = [...conversation.messages];
      renderMessages();
      showView("chatView");
    });

    history.appendChild(button);
  });
}

function newChat() {
  messages = [];
  currentConversationId = null;
  renderMessages();
  showView("chatView");
}

async function login(event) {
  event.preventDefault();

  const nickname = $("name").value.trim();

  try {
    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ nickname })
    });

    token = data.token;
    player = data.player;

    localStorage.setItem("versogpt_token", token);

    conversations = JSON.parse(
      localStorage.getItem("versogpt_history") || "[]"
    );

    renderHistory();
    showApp();

  } catch (error) {
    alert(error.message);
  }
}

async function sendMessage(event) {
  event.preventDefault();

  const prompt = $("prompt");
  const content = prompt.value.trim();

  if (!content) return;

  prompt.value = "";

  messages.push({
    role: "user",
    content
  });

  renderMessages();

  const button = $("chatForm").querySelector("button");
  button.disabled = true;

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages
      })
    });

    messages.push({
      role: "assistant",
      content: data.reply
    });

    saveConversation();

  } catch (error) {
    messages.push({
      role: "assistant",
      content: "Erreur : " + error.message
    });
  } finally {
    button.disabled = false;
    renderMessages();
  }
}

async function loadAccount() {
  try {
    const data = await api("/api/me");
    player = data.player;

    conversations = JSON.parse(
      localStorage.getItem("versogpt_history") || "[]"
    );

    renderHistory();
    showApp();

  } catch {
    localStorage.removeItem("versogpt_token");
    token = null;
    $("login").classList.remove("hidden");
    $("appContent").classList.add("hidden");
  }
}

async function activateDev(command) {
  try {
    const data = await api("/api/dev/command", {
      method: "POST",
      body: JSON.stringify({ command })
    });

    player = data.player;
    updateAccount();
    alert("Mode développeur activé.");
  } catch (error) {
    alert(error.message);
  }
}

async function loadPlayers() {
  try {
    const data = await api("/api/dev/players");
    const list = $("playerList");
    list.innerHTML = "";

    data.players.forEach(p => {
      const row = document.createElement("div");
      row.className = "player";

      const name = document.createElement("span");
      name.textContent = p.nickname +
        (p.dev ? " ◆ Développeur" : p.premium ? " ★ Premium" : "");

      row.appendChild(name);

      if (!p.dev) {
        const button = document.createElement("button");
        button.textContent = p.premium
          ? "Retirer Premium"
          : "Donner Premium";

        button.addEventListener("click", async () => {
          try {
            await api("/api/dev/premium", {
              method: "POST",
              body: JSON.stringify({
                playerId: p.id,
                enabled: !p.premium
              })
            });

            loadPlayers();
          } catch (error) {
            alert(error.message);
          }
        });

        row.appendChild(button);
      }

      list.appendChild(row);
    });
  } catch (error) {
    alert(error.message);
  }
}

async function logout() {
  try {
    await api("/api/logout", { method: "POST" });
  } catch {}

  localStorage.removeItem("versogpt_token");
  token = null;
  player = null;
  messages = [];

  location.reload();
}

$("loginForm").addEventListener("submit", login);
$("chatForm").addEventListener("submit", sendMessage);
$("newChat").addEventListener("click", newChat);

$("premiumTab").addEventListener("click", () => {
  showView("premiumView");
});

$("devTab").addEventListener("click", () => {
  showView("devView");
  loadPlayers();
});

$("logout").addEventListener("click", logout);

$("prompt").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("chatForm").requestSubmit();
  }
});

// Commande développeur : !dev TON_SECRET
$("prompt").addEventListener("input", () => {
  const value = $("prompt").value.trim();

  if (value.startsWith("!dev ")) {
    $("prompt").value = "";
    activateDev(value.slice(5));
  }
});

if (token) {
  loadAccount();
}
