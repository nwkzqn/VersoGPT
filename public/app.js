
const $ = selector => document.querySelector(selector);

const messages = [];
let attachment = null;
let isSending = false;
let devToken = sessionStorage.getItem("verso_dev_token") || null;
let developerMode = false;

const profile = {
  pseudo: localStorage.getItem("verso_pseudo") || "Utilisateur"
};

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#039;"
  })[char]);
}

function formatText(text) {
  let safe = escapeHTML(text);
  safe = safe.replace(/```([\s\S]*?)```/g, "<pre><code>$1</code></pre>");
  safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
  safe = safe.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/\*(.*?)\*/g, "<em>$1</em>");
  return safe.replace(/\n/g, "<br>");
}

function addMessage(role, content) {
  const container = $("#messages");
  if (!container) return;

  $("#welcome").style.display = "none";

  const message = document.createElement("div");
  message.className = `message ${role}`;

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = role === "user"
    ? profile.pseudo
    : developerMode
      ? "VersoGPT · Développeur"
      : "VersoGPT";

  const box = document.createElement("div");
  box.className = "message-content";
  box.innerHTML = formatText(content);

  message.append(label, box);
  container.appendChild(message);

  $("#chatArea").scrollTop = $("#chatArea").scrollHeight;
}

function addGeneratedImage(src) {
  if (!src) return;

  const container = $("#messages");
  if (!container) return;

  $("#welcome").style.display = "none";

  const message = document.createElement("div");
  message.className = "message assistant";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";

  const box = document.createElement("div");
  box.className = "message-content";

  const image = document.createElement("img");
  image.src = src;
  image.alt = "Image générée par VersoGPT";
  image.style.maxWidth = "100%";
  image.style.height = "auto";
  image.style.borderRadius = "12px";

  box.appendChild(image);
  message.append(label, box);
  container.appendChild(message);

  $("#chatArea").scrollTop = $("#chatArea").scrollHeight;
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

function newChat() {
  messages.length = 0;
  $("#messages").innerHTML = "";
  $("#welcome").style.display = "block";
  saveConversation();
}

function loadConversation() {
  try {
    const saved = JSON.parse(
      localStorage.getItem("verso_current_messages") || "[]"
    );

    if (!Array.isArray(saved)) return;

    messages.push(...saved);

    for (const message of messages) {
      addMessage(message.role, message.content || "");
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
  const content = String(text ?? input.value).trim();

  if (!content && !attachment) return;

  if (content.startsWith("/") && await handleLocalCommand(content)) {
    input.value = "";
    return;
  }

  const userContent = content || "Analyse cette image.";

  addMessage("user", userContent);

  messages.push({
    role: "user",
    content: userContent,
    ...(attachment ? { image: attachment } : {})
  });

  input.value = "";
  saveConversation();

  setSending(true);
  updateStatus("Réflexion...");

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: messages.slice(-12),
        pseudo: profile.pseudo
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur");
    }

    const reply = data.reply || "Je n'ai pas reçu de réponse.";

    addMessage("assistant", reply);
    messages.push({ role: "assistant", content: reply });
    saveConversation();

  } catch (error) {
    addMessage("assistant", "Erreur : " + error.message);
  } finally {
    attachment = null;
    $("#attachmentPreview").innerHTML = "";
    $("#imageInput").value = "";
    setSending(false);
    updateStatus("Assistant IA");
  }
}

async function generateImage() {
  if (isSending) return;

  const input = $("#messageInput");
  const prompt = input.value.trim();

  if (!prompt) {
    addMessage("assistant", "Décris l'image que tu souhaites créer.");
    return;
  }

  setSending(true);
  updateStatus("Création de ton image...");

  addMessage("user", "Générer une image : " + prompt);

  try {
    const response = await fetch("/api/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Génération impossible.");
    }

    if (!data.image) {
      throw new Error("Aucune image reçue.");
    }

    addGeneratedImage(data.image);
    input.value = "";

  } catch (error) {
    addMessage("assistant", "Erreur image : " + error.message);
  } finally {
    setSending(false);
    updateStatus("Assistant IA");
  }
}

async function handleLocalCommand(command) {
  const name = command.trim().split(/\s+/)[0].toLowerCase();

  if (name === "/new" || name === "/clear") {
    newChat();
    return true;
  }

  if (name === "/help") {
    addMessage("assistant",
      "Commandes disponibles :\n/new ou /clear : nouveau chat\n/help : aide\n/devmodenw : accès développeur\n/temps : performances\n/nwmodepr : test Premium\n/joueur : utilisateurs actifs\n/pr : utilisateurs Premium\n/bypr : liste Premium");
    return true;
  }

  if (name === "/devmodenw") {
    await unlockDev();
    return true;
  }

  if (["/temps", "/dev", "/nwmodepr", "/joueur", "/pr", "/bypr"].includes(name)) {
    if (!devToken) {
      addMessage("assistant", "Accès développeur requis.");
      return true;
    }

    addMessage("assistant",
      "Les commandes développeur nécessitent une connexion administrateur.");
    return true;
  }

  return false;
}

async function unlockDev() {
  const password = prompt("Mot de passe développeur :");
  if (!password) return;

  try {
    const response = await fetch("/api/dev/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });

    const data = await response.json();

    if (!response.ok || !data.ok) {
      throw new Error(data.error || "Connexion refusée.");
    }

    developerMode = true;
    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");
    $("#devPanel").hidden = false;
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
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });

    const data = await response.json();

    if (!response.ok) throw new Error(data.error || "Accès refusé.");

    return data;
  } catch (error) {
    const output = $("#devStats");
    if (output) output.textContent = error.message;
    return null;
  }
}

async function loadDevStats() {
  const data = await devRequest("/api/dev/stats");
  if (data) $("#devStats").textContent = JSON.stringify(data, null, 2);
}

async function executeDevCommand() {
  const input = $("#devCommandInput");
  const command = input.value.trim();
  if (!command) return;

  const data = await devRequest("/api/dev/command", { command });

  if (data) {
    $("#devStats").textContent =
      data.output || data.result || JSON.stringify(data, null, 2);
  }

  input.value = "";
}

function openModal(id) {
  document.getElementById(id)?.classList.add("open");
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove("open");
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
      alert("Format non pris en charge.");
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

  $("#generateButton").addEventListener("click", generateImage);

  $("#premiumButton").addEventListener("click", () => {
    openModal("premiumModal");
  });

  $("#devButton").addEventListener("click", () => {
    openModal("devModal");
  });

  $("#devStatsButton").addEventListener("click", loadDevStats);
  $("#devCommandButton").addEventListener("click", executeDevCommand);

  $("#devCommandInput").addEventListener("keydown", event => {
    if (event.key === "Enter") executeDevCommand();
  });

  document.querySelectorAll("[data-close]").forEach(button => {
    button.addEventListener("click", () => closeModal(button.dataset.close));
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
    button.addEventListener("click", () => sendMessage(button.dataset.prompt));
  });

  $("#messageInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm").requestSubmit();
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  setupEvents();
  loadConversation();

  if (devToken) loadDevStats();
});
