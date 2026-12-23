
const $ = (selector) => document.querySelector(selector);

const messages = [];
let attachment = null;
let isSending = false;
let devToken = sessionStorage.getItem("verso_dev_token") || null;
let developerMode = false;
let conversationId = null;

const profile = {
  pseudo: localStorage.getItem("verso_pseudo") || "Utilisateur"
};

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function saveProfile() {
  localStorage.setItem("verso_pseudo", profile.pseudo);
}

function formatText(text) {
  let safe = escapeHTML(text);

  safe = safe.replace(/```([\s\S]*?)```/g,
    "<pre><code>$1</code></pre>");
  safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
  safe = safe.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/\*(.*?)\*/g, "<em>$1</em>");
  safe = safe.replace(/\n/g, "<br>");

  return safe;
}

function addMessage(role, content) {
  const container = $("#messages");
  if (!container) return;

  $("#welcome").style.display = "none";

  const message = document.createElement("div");
  message.className = `message ${role}`;

  const label = document.createElement("div");
  label.className = "message-label";

  const contentBox = document.createElement("div");
  contentBox.className = "message-content";

  if (role === "user") {
    label.textContent = profile.pseudo;
  } else {
    label.textContent = developerMode
      ? "VersoGPT · Développeur"
      : "VersoGPT";
  }

  contentBox.innerHTML = formatText(content);

  message.append(label, contentBox);
  container.appendChild(message);

  $("#chatArea").scrollTop = $("#chatArea").scrollHeight;
}

function addGeneratedImage(src) {
  if (!src) return;

  const container = $("#messages");
  const message = document.createElement("div");
  message.className = "message assistant";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const content = document.createElement("div");
  content.className = "message-content";

  const image = document.createElement("img");
  image.src = src;
  image.alt = "Image générée";

  content.appendChild(image);
  message.append(label, content);
  container.appendChild(message);
}

function newChat() {
  messages.length = 0;
  conversationId = null;

  $("#messages").innerHTML = "";
  $("#welcome").style.display = "block";

  saveConversation();
}

function saveConversation() {
  try {
    localStorage.setItem(
      "verso_current_messages",
      JSON.stringify(messages)
    );
  } catch (error) {
    console.warn("Historique non sauvegardé", error);
  }
}

function loadConversation() {
  try {
    const saved = JSON.parse(
      localStorage.getItem("verso_current_messages") || "[]"
    );

    if (!Array.isArray(saved)) return;

    messages.push(...saved);

    for (const message of messages) {
      addMessage(message.role, message.content);
    }
  } catch {
    messages.length = 0;
  }
}

function updateStatus(text) {
  const status = $("#connectionStatus");
  if (status) status.textContent = text;
}

function setSending(value) {
  isSending = value;

  const button = $("#sendButton");
  if (button) button.disabled = value;
}

async function sendMessage(text = null) {
  if (isSending) return;

  const input = $("#messageInput");
  const content = (text ?? input.value).trim();

  if (!content && !attachment) return;

  if (content.startsWith("/") && await handleLocalCommand(content)) {
    input.value = "";
    return;
  }

  const userContent = content || "Analyse cette image.";

  addMessage("user", userContent);

  messages.push({
    role: "user",
    content: userContent
  });

  if (attachment) {
    messages.push({
      role: "user",
      image: attachment
    });
  }

  input.value = "";
  saveConversation();

  setSending(true);
  updateStatus("Réflexion...");

  try {
    const recentMessages = messages.slice(-12);

    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: recentMessages,
        pseudo: profile.pseudo
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur");
    }

    const reply = data.reply || "Je n'ai pas reçu de réponse.";

    addMessage("assistant", reply);

    messages.push({
      role: "assistant",
      content: reply
    });

    saveConversation();

  } catch (error) {
    addMessage(
      "assistant",
      "Une erreur est survenue : " + error.message
    );
  } finally {
    attachment = null;
    $("#attachmentPreview").innerHTML = "";
    setSending(false);
    updateStatus("Assistant IA");
  }
}

async function handleLocalCommand(command) {
  const parts = command.trim().split(/\s+/);
  const name = parts[0].toLowerCase();

  if (name === "/new" || name === "/clear") {
    newChat();
    return true;
  }

  if (name === "/help") {
    addMessage("assistant",
      "Commandes disponibles :\n/new ou /clear : nouveau chat\n/help : aide\n/devmodenw : accès développeur");
    return true;
  }

  if (name === "/devmodenw") {
    await unlockDev();
    return true;
  }

  if (name === "/temps" || name === "/dev" ||
      name === "/nwmodepr" || name === "/joueur" ||
      name === "/pr" || name === "/bypr") {

    if (!devToken) {
      addMessage("assistant",
        "Cette commande nécessite un accès développeur.");
      return true;
    }

    const result = await devRequest("/api/dev/command", {
      command: name
    });

    if (result) {
      addMessage("assistant",
        result.output || result.result || JSON.stringify(result));
    }

    return true;
  }

  return false;
}

async function unlockDev() {
  const code = prompt("Code développeur :");

  if (!code) return;

  try {
    const response = await fetch("/api/dev/unlock", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code })
    });

    const data = await response.json();

    if (!response.ok || !data.token) {
      throw new Error(data.error || "Code incorrect");
    }

    devToken = data.token;
    developerMode = true;

    sessionStorage.setItem("verso_dev_token", devToken);

    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");

    $("#devPanel").hidden = false;
    $("#devStatsButton").textContent = "Actualiser les statistiques";

    $("#devModal").classList.remove("open");

    addMessage("assistant",
      "Bonjour, Grand Maître Développeur. Que puis-je faire pour vous ?");

  } catch (error) {
    alert(error.message);
  }
}

async function devRequest(endpoint, body = null) {
  try {
    const response = await fetch(endpoint, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${devToken}`
      },
      body: body ? JSON.stringify(body) : undefined
    });

    const data = await response.json();

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        devToken = null;
        developerMode = false;
        sessionStorage.removeItem("verso_dev_token");
      }

      throw new Error(data.error || "Accès refusé");
    }

    return data;

  } catch (error) {
    const output = $("#devStats");
    if (output) output.textContent = error.message;

    return null;
  }
}

async function loadDevStats() {
  if (!devToken) return;

  const data = await devRequest("/api/dev/stats");

  if (data) {
    $("#devStats").textContent = JSON.stringify(data, null, 2);
  }
}

async function executeDevCommand() {
  const input = $("#devCommandInput");
  const command = input.value.trim();

  if (!command) return;

  const data = await devRequest("/api/dev/command", {
    command
  });

  if (data) {
    $("#devStats").textContent =
      data.output || data.result || JSON.stringify(data, null, 2);
  }

  input.value = "";
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.add("open");
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.remove("open");
}

function setupEvents() {
  $("#chatForm").addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
  });

  $("#newChat").addEventListener("click", newChat);

  $("#attachButton").addEventListener("click", () => {
    $("#imageInput").click();
  });

  $("#imageInput").addEventListener("change", event => {
    const file = event.target.files[0];

    if (!file) return;

    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      alert("Format d'image non pris en charge.");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      alert("L'image doit faire moins de 5 Mo.");
      return;
    }

    const reader = new FileReader();

    reader.onload = () => {
      attachment = reader.result;

      $("#attachmentPreview").innerHTML = `
        <img src="${reader.result}" alt="Image jointe">
        <button type="button" id="removeAttachment">×</button>
      `;

      $("#removeAttachment").addEventListener("click", () => {
        attachment = null;
        $("#attachmentPreview").innerHTML = "";
        $("#imageInput").value = "";
      });
    };

    reader.readAsDataURL(file);
  });

  $("#premiumButton").addEventListener("click", () => {
    openModal("premiumModal");
  });

  $("#devButton").addEventListener("click", () => {
    openModal("devModal");
  });

  $("#devStatsButton").addEventListener("click", async () => {
    if (!devToken) {
      await unlockDev();
    } else {
      await loadDevStats();
    }
  });

  $("#devCommandButton").addEventListener("click", executeDevCommand);

  $("#devCommandInput").addEventListener("keydown", event => {
    if (event.key === "Enter") executeDevCommand();
  });

  document.querySelectorAll("[data-close]").forEach(button => {
    button.addEventListener("click", () => {
      closeModal(button.dataset.close);
    });
  });

  $("#openSidebar").addEventListener("click", () => {
    $("#sidebar").classList.add("open");
  });

  $("#closeSidebar").addEventListener("click", () => {
    $("#sidebar").classList.remove("open");
  });

  $("#overlay").addEventListener("click", () => {
    $("#sidebar").classList.remove("open");
  });

  document.querySelectorAll(".suggestion").forEach(button => {
    button.addEventListener("click", () => {
      sendMessage(button.dataset.prompt);
    });
  });

  $("#messageInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm").requestSubmit();
    }
  });

  $("#generateButton").addEventListener("click", () => {
    addMessage("assistant",
      "La génération d'images n'est pas encore configurée sur le serveur.");
  });
}

document.addEventListener("DOMContentLoaded", () => {
  setupEvents();
  loadConversation();

  if (devToken) {
    loadDevStats().then(data => {
      if (data) {
        developerMode = true;
        $("#devStatus").textContent = "Accès développeur activé";
        $("#devStatus").classList.add("unlocked");
        $("#devPanel").hidden = false;
      }
    });
  }
});
