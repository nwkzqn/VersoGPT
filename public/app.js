const $ = id => document.getElementById(id);

let token = localStorage.getItem("versogpt_token");
let player = null;
let messages = [];
let conversations = JSON.parse(localStorage.getItem("versogpt_history") || "[]");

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
  if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
  return data;
}

function saveHistory() {
  localStorage.setItem("versogpt_history", JSON.stringify(conversations));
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
  $("premiumTab").classList.toggle("hidden", player.premium || player.dev);

  renderHistory();
  showView("chatView");
}

function showView(id) {
  ["chatView", "premiumView", "devView"].forEach(view => {
    $(view).classList.toggle("hidden", view !== id);
  });

  if (id === "premiumView") setupPayPal();
  if (id === "devView") loadPlayers();
}

function renderHistory() {
  const container = $("history");
  container.replaceChildren();

  conversations.forEach((conversation, index) => {
    const button = document.createElement("button");
    button.textContent = conversation.title || "Nouvelle conversation";
    button.addEventListener("click", () => {
      messages = conversation.messages || [];
      renderMessages();
      showView("chatView");
    });
    container.appendChild(button);
  });
}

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
    bubble.className = `message ${message.role === "user" ? "user" : "assistant"}`;

    const label = document.createElement("strong");
    label.textContent = message.role === "user"
      ? player.nickname
      : "VersoGPT";

    const content = document.createElement("div");
    content.textContent = typeof message.content === "string"
      ? message.content
      : "[Contenu multimédia]";

    bubble.append(label, content);
    container.appendChild(bubble);
  });

  container.scrollTop = container.scrollHeight;
}

function startNewChat() {
  messages = [];
  renderMessages();
  showView("chatView");
  $("prompt").focus();
}

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ nickname: $("name").value })
    });

    token = data.token;
    player = data.player;
    localStorage.setItem("versogpt_token", token);
    showApp();
  } catch (error) {
    alert(error.message);
  }
});

$("showDevLogin").addEventListener("click", () => {
  $("loginForm").classList.add("hidden");
  $("devForm").classList.remove("hidden");
});

$("backLogin").addEventListener("click", () => {
  $("devForm").classList.add("hidden");
  $("loginForm").classList.remove("hidden");
});

$("devForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const data = await api("/api/dev/login", {
      method: "POST",
      body: JSON.stringify({ password: $("devPassword").value })
    });

    token = data.token;
    player = data.player;
    localStorage.setItem("versogpt_token", token);
    showApp();
  } catch (error) {
    alert(error.message);
  }
});

$("chatForm").addEventListener("submit", async event => {
  event.preventDefault();

  const prompt = $("prompt").value.trim();
  if (!prompt) return;

  $("prompt").value = "";
  messages.push({ role: "user", content: prompt });
  renderMessages();

  const sendButton = $("chatForm").querySelector("button");
  sendButton.disabled = true;

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ messages })
    });

    messages.push({ role: "assistant", content: data.reply });

    if (!conversations.length || conversations[0].messages !== messages) {
      conversations.unshift({
        title: prompt.slice(0, 35),
        messages
      });
    }

    conversations[0].messages = messages;
    conversations = conversations.slice(0, 30);
    saveHistory();

    renderMessages();
    renderHistory();
  } catch (error) {
    messages.push({
      role: "assistant",
      content: `Erreur : ${error.message}`
    });
    renderMessages();
  } finally {
    sendButton.disabled = false;
  }
});

$("newChat").addEventListener("click", startNewChat);
$("premiumTab").addEventListener("click", () => showView("premiumView"));
$("devTab").addEventListener("click", () => showView("devView"));

$("logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch {}

  localStorage.removeItem("versogpt_token");
  token = null;
  player = null;
  showLogin();
});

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
      name.textContent = p.nickname + (p.premium ? " ★ Premium" : "");

      row.appendChild(name);

      if (!p.dev) {
        const button = document.createElement("button");
        button.textContent = p.premium ? "Retirer Premium" : "Donner Premium";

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

let paypalLoaded = false;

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
    message.textContent = "PayPal doit être configuré avec le Client ID de ton compte marchand.";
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
          body: JSON.stringify({ orderId: data.orderID })
        });

        player.premium = true;
        message.textContent = "Paiement confirmé ! Premium est activé.";
        showApp();
        showView("chatView");
      } catch (error) {
        message.textContent = error.message;
      }
    },

    onError: () => {
      message.textContent = "Le paiement n'a pas pu être effectué.";
    }
  }).render("#paypal-button-container");
}

async function restoreSession() {
  if (!token) return showLogin();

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
