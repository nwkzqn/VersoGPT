
const $ = (id) => document.getElementById(id);

let currentUser = null;
let isDeveloper = false;

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function showMessage(text, role = "assistant") {
  const messages = $("messages");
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

  $("account").textContent =
    currentUser.name + (currentUser.isDeveloper ? " · Développeur" : "");

  $("devTab").hidden = !currentUser.isDeveloper;

  await loadPlayers();
  await loadPremium();

  if (currentUser.isDeveloper) {
    await loadDeveloper();
  }

  switchTab("chat");
}

async function checkLogin() {
  try {
    const data = await api("/api/me");

    if (data.user) {
      currentUser = data.user;
      await startApp();
    }
  } catch (error) {
    console.log("Pas encore connecté.");
  }
}

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  try {
    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ name: $("name").value.trim() })
    });

    currentUser = data.user;
    await startApp();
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

    currentUser = data.user;
    await startApp();
  } catch (error) {
    alert(error.message);
  }
});

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    switchTab(button.dataset.tab);
  });
});

$("chatForm").addEventListener("submit", async event => {
  event.preventDefault();

  const prompt = $("prompt").value.trim();
  if (!prompt) return;

  showMessage(prompt, "user");
  $("prompt").value = "";

  const sendButton = $("chatForm").querySelector("button");
  sendButton.disabled = true;
  sendButton.textContent = "Réflexion...";

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ message: prompt })
    });

    showMessage(data.reply || "Je n'ai pas reçu de réponse.");
  } catch (error) {
    showMessage("Erreur : " + error.message);
  } finally {
    sendButton.disabled = false;
    sendButton.textContent = "Envoyer ➤";
  }
});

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

async function loadPremium() {
  try {
    const data = await api("/api/premium/players");
    const container = $("premiumList");
    container.replaceChildren();

    (data.players || []).forEach(player => {
      const item = document.createElement("div");
      item.className = "player-card premium";
      item.textContent = "👑 " + player.name;
      container.appendChild(item);
    });

    if (!container.children.length) {
      container.textContent = "Aucun membre Premium actif.";
    }
  } catch (error) {
    $("premiumList").textContent = error.message;
  }
}

async function loadDeveloper() {
  if (!currentUser?.isDeveloper) return;

  try {
    const data = await api("/api/dev/stats");
    const container = $("devList");
    container.replaceChildren();

    (data.players || []).forEach(player => {
      const card = document.createElement("div");
      card.className = "player-card";

      const name = document.createElement("strong");
      name.textContent = player.name;

      const status = document.createElement("span");
      status.textContent = player.isPremium ? " 👑 Premium" : " · Gratuit";

      const button = document.createElement("button");
      button.textContent = player.isPremium
        ? "Retirer Premium"
        : "Donner Premium";

      button.addEventListener("click", async () => {
        try {
          await api(`/api/dev/premium/${encodeURIComponent(player.id)}`, {
            method: "POST",
            body: JSON.stringify({
              premium: !player.isPremium
            })
          });

          await loadDeveloper();
          await loadPremium();
        } catch (error) {
          alert(error.message);
        }
      });

      card.append(name, status, button);
      container.appendChild(card);
    });

    if (!container.children.length) {
      container.textContent = "Aucun joueur à afficher.";
    }
  } catch (error) {
    $("devList").textContent = error.message;
  }
}

$("imageForm").addEventListener("submit", async event => {
  event.preventDefault();

  const prompt = $("imagePrompt").value.trim();
  if (!prompt) return;

  showMessage("🎨 Demande d'image : " + prompt, "user");
  showMessage("La génération d'images sera activée après la configuration du serveur.");

  $("imagePrompt").value = "";
});

checkLogin();
