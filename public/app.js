const $ = (id) => document.getElementById(id);

let currentUser = null;
let authToken = localStorage.getItem("versogpt_token");
let conversation = [];

async function api(url, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...options.headers
  };

  const response = await fetch(url, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (response.status === 401) {
      authToken = null;
      localStorage.removeItem("versogpt_token");
    }

    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function showMessage(text, role = "assistant") {
  const messages = $("messages");
  if (!messages) return;

  const item = document.createElement("div");
  item.className = `message ${role}`;
  item.textContent = text;

  messages.appendChild(item);
  messages.scrollTop = messages.scrollHeight;
}

function switchTab(tab) {
  document.querySelectorAll(".page").forEach(page => {
    page.hidden = page.id !== tab;
  });

  document.querySelectorAll(".tab").forEach(button => {
    button.classList.toggle("active", button.dataset.tab === tab);
  });
}

async function startApp() {
  $("login").hidden = true;
  $("appContent").hidden = false;

  const isDeveloper = currentUser.dev === true;

  $("account").textContent =
    currentUser.name + (isDeveloper ? " · Développeur" : "");

  $("devTab").hidden = !isDeveloper;

  await loadPlayers();
  await loadPremium();

  if (isDeveloper) {
    await loadDeveloper();
  }

  switchTab("chat");
}

async function checkLogin() {
  if (!authToken) return;

  try {
    const data = await api("/api/me");
    currentUser = data.player;
    await startApp();
  } catch (error) {
    authToken = null;
    localStorage.removeItem("versogpt_token");
  }
}

async function saveLogin(data) {
  authToken = data.token;
  localStorage.setItem("versogpt_token", authToken);

  currentUser = data.player;
  conversation = [];

  await startApp();
}

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        name: $("name").value.trim()
      })
    });

    await saveLogin(data);
  } catch (error) {
    alert(error.message);
  }
});

$("devForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const data = await api("/api/dev/login", {
      method: "POST",
      body: JSON.stringify({
        password: $("devPassword").value
      })
    });

    await saveLogin(data);
  } catch (error) {
    alert(error.message);
  }
});

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    switchTab(button.dataset.tab);
  });
});

// CHAT

$("chatForm").addEventListener("submit", async event => {
  event.preventDefault();

  const prompt = $("prompt").value.trim();
  if (!prompt) return;

  showMessage(prompt, "user");
  $("prompt").value = "";

  conversation.push({
    role: "user",
    content: prompt
  });

  const sendButton = $("chatForm").querySelector("button");
  sendButton.disabled = true;
  sendButton.textContent = "Réflexion...";

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: conversation.slice(-20)
      })
    });

    const reply = data.reply || "Je n'ai pas reçu de réponse.";

    conversation.push({
      role: "assistant",
      content: reply
    });

    showMessage(reply);
  } catch (error) {
    showMessage("Erreur : " + error.message);
  } finally {
    sendButton.disabled = false;
    sendButton.textContent = "Envoyer ➤";
  }
});

// JOUEURS

async function loadPlayers() {
  try {
    const data = await api("/api/players");
    const container = $("playerList");

    container.replaceChildren();

    (data.players || []).forEach(player => {
      const item = document.createElement("div");
      item.className = "player-card";

      item.textContent = player.name;
      container.appendChild(item);
    });

    if (!container.children.length) {
      container.textContent = "Aucun joueur actif.";
    }
  } catch (error) {
    $("playerList").textContent = error.message;
  }
}

// PREMIUM

async function loadPremium() {
  try {
    const data = await api("/api/premium/players");
    const container = $("premiumList");

    container.replaceChildren();

    const premiumPlayers = data.players || [];

    const count = document.createElement("div");
    count.className = "premium-count";
    count.textContent =
      premiumPlayers.length + " membre(s) Premium";

    container.appendChild(count);

    premiumPlayers.forEach(player => {
      const item = document.createElement("div");
      item.className = "player-card premium";
      item.textContent = "👑 " + player.name;

      container.appendChild(item);
    });
  } catch (error) {
    $("premiumList").textContent = error.message;
  }
}

// PANNEAU DÉVELOPPEUR

async function loadDeveloper() {
  if (!currentUser?.dev) return;

  try {
    const data = await api("/api/dev/stats");
    const container = $("devList");

    container.replaceChildren();

    const players = data.players || [];

    const stats = document.createElement("div");
    stats.className = "player-card";
    stats.textContent =
      `Joueurs : ${data.totalPlayers ?? players.length} | Premium : ${data.premiumPlayers ?? players.filter(p => p.premium).length}`;

    container.appendChild(stats);

    players.forEach(player => {
      const card = document.createElement("div");
      card.className = "player-card";

      const name = document.createElement("strong");
      name.textContent = player.name;

      const status = document.createElement("span");
      status.textContent = player.premium
        ? " 👑 Premium"
        : " · Gratuit";

      const button = document.createElement("button");

      button.textContent = player.premium
        ? "Retirer Premium"
        : "Donner Premium";

      button.addEventListener("click", async () => {
        button.disabled = true;

        try {
          await api(
            `/api/dev/premium/${encodeURIComponent(player.id)}`,
            {
              method: "POST",
              body: JSON.stringify({
                enabled: !player.premium
              })
            }
          );

          await loadDeveloper();
          await loadPremium();
        } catch (error) {
          alert(error.message);
          button.disabled = false;
        }
      });

      card.append(name, status, button);
      container.appendChild(card);
    });

    if (!players.length) {
      const empty = document.createElement("p");
      empty.textContent = "Aucun joueur à afficher.";
      container.appendChild(empty);
    }
  } catch (error) {
    $("devList").textContent = error.message;
  }
}

// DÉMARRAGE

checkLogin();
