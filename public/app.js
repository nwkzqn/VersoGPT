
const $ = id => document.getElementById(id);

let token = localStorage.getItem("versogpt_token");
let player = null;
let messages = [];
let conversations = JSON.parse(
  localStorage.getItem("versogpt_history") || "[]"
);

let paypalLoaded = false;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function saveHistory() {
  localStorage.setItem(
    "versogpt_history",
    JSON.stringify(conversations)
  );
}

function showLogin() {
  $("login").classList.remove("hidden");
  $("appContent").classList.add("hidden");
}

function showApp() {
  $("login").classList.add("hidden");
  $("appContent").classList.remove("hidden");

  $("account").textContent = player.nickname;

  $("userBadge").textContent = player.dev
    ? "◆ Développeur"
    : player.premium
      ? "★ Premium"
      : "";

  $("userBadge").className = player.dev
    ? "badge-dev"
    : player.premium
      ? "badge-premium"
      : "";

  $("devTab").classList.toggle("hidden", !player.dev);

  $("premiumTab").classList.toggle(
    "hidden",
    player.premium || player.dev
  );

  renderHistory();
  renderMessages();
  showView("chatView");
}

// AFFICHAGE DES PAGES
function showView(id) {
  ["chatView", "premiumView", "devView"].forEach(view => {
    $(view).classList.toggle("hidden", view !== id);
  });

  if (id === "premiumView") {
    setupPayPal();
  }

  if (id === "devView" && player?.dev) {
    loadPlayers();
  }
}

// HISTORIQUE
function renderHistory() {
  const container = $("history");
  container.replaceChildren();

  conversations.forEach((conversation, index) => {
    const button = document.createElement("button");

    button.textContent =
      conversation.title || "Nouvelle conversation";

    button.addEventListener("click", () => {
      messages = conversation.messages.map(m => ({ ...m }));
      renderMessages();
      showView("chatView");
    });

    container.appendChild(button);
  });
}

// MESSAGES
function renderMessages() {
  const container = $("messages");
  container.replaceChildren();

  if (!messages.length) {
    const welcome = document.createElement("div");
    welcome.className = "welcome";

    const title = document.createElement("h1");
    title.textContent = "Que veux-tu faire aujourd'hui ?";

    const subtitle = document.createElement("p");
    subtitle.textContent = "Pose une question à VersoGPT.";

    welcome.append(title, subtitle);
    container.appendChild(welcome);
    return;
  }

  messages.forEach(message => {
    if (message.role === "system") return;

    const bubble = document.createElement("div");

    bubble.className =
      `message ${message.role === "user" ? "user" : "assistant"}`;

    const label = document.createElement("strong");

    label.textContent = message.role === "user"
      ? player.nickname
      : "VersoGPT";

    const content = document.createElement("div");

    content.textContent =
      typeof message.content === "string"
        ? message.content
        : "[Contenu multimédia]";

    bubble.append(label, content);
    container.appendChild(bubble);
  });

  container.scrollTop = container.scrollHeight;
}

// CONNEXION NORMALE
$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const nickname = $("name").value.trim();

    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        nickname,
        name: nickname
      })
    });

    token = data.token;
    player = data.player;

    localStorage.setItem("versogpt_token", token);

    messages = [];
    showApp();

  } catch (error) {
    alert(error.message);
  }
});

// COMMANDE SECRÈTE DÉVELOPPEUR
async function executeDevCommand(command) {
  const data = await api("/api/dev/command", {
    method: "POST",
    body: JSON.stringify({ command })
  });

  player = data.player;
  showApp();
}

// NOUVELLE CONVERSATION
function startNewChat() {
  messages = [];
  renderMessages();
  showView("chatView");
  $("prompt").focus();
}

$("newChat").addEventListener("click", startNewChat);

// ENVOI DES MESSAGES
$("chatForm").addEventListener("submit", async event => {
  event.preventDefault();

  const prompt = $("prompt").value.trim();

  if (!prompt) return;

  // Commande développeur : ne pas envoyer à l'IA.
  if (prompt.startsWith("!dev ")) {
    const command = prompt.slice(5).trim();
    $("prompt").value = "";

    try {
      await executeDevCommand(command);
    } catch (error) {
      alert(error.message);
    }

    return;
  }

  $("prompt").value = "";

  messages.push({
    role: "user",
    content: prompt
  });

  renderMessages();

  const sendButton = $("chatForm").querySelector("button");
  sendButton.disabled = true;

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ messages })
    });

    messages.push({
      role: "assistant",
      content: data.reply
    });

    const firstUserMessage = messages.find(
      message => message.role === "user"
    );

    const title = firstUserMessage
      ? firstUserMessage.content.slice(0, 35)
      : "Nouvelle conversation";

    conversations.unshift({
      title,
      messages: messages.map(m => ({ ...m }))
    });

    conversations = conversations.slice(0, 30);

    saveHistory();
    renderHistory();
    renderMessages();

  } catch (error) {
    messages.push({
      role: "assistant",
      content: "Erreur : " + error.message
    });

    renderMessages();

  } finally {
    sendButton.disabled = false;
  }
});

// PREMIUM
$("premiumTab").addEventListener("click", () => {
  showView("premiumView");
});

// DÉVELOPPEUR
$("devTab").addEventListener("click", () => {
  if (!player?.dev) return;
  showView("devView");
});

// LISTE DES JOUEURS
async function loadPlayers() {
  if (!player?.dev) return;

  const container = $("playerList");
  container.textContent = "Chargement...";

  try {
    const data = await api("/api/dev/players");

    container.replaceChildren();

    data.players.forEach(p => {
      const row = document.createElement("div");
      row.className = "player-row";

      const name = document.createElement("span");

      name.textContent =
        p.nickname + (p.premium ? " ★ Premium" : "");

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

      container.appendChild(row);
    });

  } catch (error) {
    container.textContent = error.message;
  }
}

// PAYPAL
function setupPayPal() {
  const message = $("premiumMessage");
  const container = $("paypal-button-container");

  if (player?.premium || player?.dev) {
    message.textContent = "Ton compte possède déjà Premium.";
    container.replaceChildren();
    return;
  }

  if (paypalLoaded) return;

  if (!window.paypal) {
    message.textContent =
      "PayPal n'est pas encore configuré.";
    return;
  }

  paypalLoaded = true;

  window.paypal.Buttons({
    createOrder: async () => {
      const data = await api("/api/paypal/create-order", {
        method: "POST",
        body: JSON.stringify({})
      });

      return data.id;
    },

    onApprove: async data => {
      message.textContent = "Vérification du paiement...";

      try {
        await api("/api/paypal/capture-order", {
          method: "POST",
          body: JSON.stringify({
            orderId: data.orderID
          })
        });

        player.premium = true;

        message.textContent =
          "Paiement confirmé ! Premium est activé.";

        showApp();

      } catch (error) {
        message.textContent = error.message;
      }
    },

    onError: error => {
      console.error(error);

      message.textContent =
        "Une erreur PayPal est survenue.";
    }

  }).render("#paypal-button-container");
}

// DÉCONNEXION
$("logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", {
      method: "POST"
    });
  } catch {}

  localStorage.removeItem("versogpt_token");

  token = null;
  player = null;
  messages = [];

  showLogin();
});

// RESTAURATION DE SESSION
async function restoreSession() {
  if (!token) {
    showLogin();
    return;
  }

  try {
    const data = await api("/api/me");

    player = data.player;

    showApp();

  } catch {
    localStorage.removeItem("versogpt_token");
    token = null;

    showLogin();
  }
}

restoreSession();
