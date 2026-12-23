
const $ = (selector) => document.querySelector(selector);

const messagesEl = $("#messages");
const welcomeEl = $("#welcome");
const input = $("#messageInput");
const form = $("#chatForm");
const historyList = $("#historyList");
const imageInput = $("#imageInput");
const attachmentPreview = $("#attachmentPreview");

let conversations = JSON.parse(localStorage.getItem("verso_history") || "[]");
let currentId = null;
let messages = [];
let attachment = null;
let busy = false;

// PROFIL : pseudo et statuts conservés sur cet appareil
let profile = JSON.parse(localStorage.getItem("verso_profile") || "null");

function saveProfile() {
  localStorage.setItem("verso_profile", JSON.stringify(profile));
}

function askPseudo() {
  if (profile?.pseudo) return;

  let pseudo = prompt("Bienvenue sur VersoGPT ! Choisis ton pseudo :");

  while (!pseudo || !pseudo.trim()) {
    pseudo = prompt("Entre un pseudo pour continuer :");
  }

  profile = {
    pseudo: pseudo.trim().slice(0, 20),
    premium: false,
    developer: false
  };

  saveProfile();
}

askPseudo();

function saveHistory() {
  localStorage.setItem("verso_history", JSON.stringify(conversations.slice(0, 40)));
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function newChat() {
  currentId = newId();
  messages = [];
  attachment = null;
  input.value = "";
  attachmentPreview.replaceChildren();
  messagesEl.replaceChildren();
  welcomeEl.hidden = false;
  renderHistory();
  input.focus();
}

function renderHistory() {
  historyList.replaceChildren();

  conversations.forEach(conversation => {
    const button = document.createElement("button");
    button.className = "history-item" +
      (conversation.id === currentId ? " active" : "");
    button.textContent = conversation.title || "Nouvelle conversation";
    button.addEventListener("click", () => loadConversation(conversation.id));
    historyList.appendChild(button);
  });
}

function loadConversation(id) {
  const conversation = conversations.find(item => item.id === id);
  if (!conversation) return;

  currentId = id;
  messages = conversation.messages || [];
  messagesEl.replaceChildren();
  welcomeEl.hidden = messages.length > 0;

  messages.forEach(message => addMessage(message.role, message.content));

  renderHistory();
  closeSidebar();
}

function saveConversation() {
  if (!messages.length) return;

  let conversation = conversations.find(item => item.id === currentId);

  if (!conversation) {
    conversation = {
      id: currentId || newId(),
      title: "Nouvelle conversation",
      messages: []
    };
    currentId = conversation.id;
    conversations.unshift(conversation);
  }

  const firstUser = messages.find(message => message.role === "user");
  if (firstUser) {
    const text = typeof firstUser.content === "string"
      ? firstUser.content
      : firstUser.content.find(part => part.type === "text")?.text || "Image";
    conversation.title = text.slice(0, 42) || "Nouvelle conversation";
  }

  conversation.messages = messages.map(message => ({
    role: message.role,
    content: typeof message.content === "string"
      ? message.content
      : message.content.filter(part => part.type === "text")
  }));

  conversations = conversations.slice(0, 40);
  saveHistory();
  renderHistory();
}

function addMessage(role, content) {
  const row = document.createElement("div");
  row.className = `message ${role}`;

  const body = document.createElement("div");
  body.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = role === "user"
    ? profile.pseudo
    : "VersoGPT";

  if (role === "user" && profile.premium) {
    label.textContent += " ⭐ Premium";
  }

  if (role === "user" && profile.developer) {
    label.textContent += " 🟢 Développeur";
  }

  body.appendChild(label);

  if (typeof content === "string") {
    const text = document.createElement("div");
    text.textContent = content;
    text.style.whiteSpace = "pre-wrap";
    body.appendChild(text);
  } else if (Array.isArray(content)) {
    content.forEach(part => {
      if (part.type === "text") {
        const text = document.createElement("div");
        text.textContent = part.text;
        text.style.whiteSpace = "pre-wrap";
        body.appendChild(text);
      }

      if (part.type === "image_url") {
        const img = document.createElement("img");
        img.src = part.image_url.url;
        img.alt = "Image envoyée";
        body.appendChild(img);
      }
    });
  }

  row.appendChild(body);
  messagesEl.appendChild(row);
  welcomeEl.hidden = true;
  $("#chatArea").scrollTop = $("#chatArea").scrollHeight;
  return body;
}

function addGeneratedImage(src) {
  const row = document.createElement("div");
  row.className = "message assistant";

  const body = document.createElement("div");
  body.className = "message-content";

  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = "VersoGPT";
  body.appendChild(label);

  const img = document.createElement("img");
  img.src = src;
  img.alt = "Image générée par VersoGPT";
  body.appendChild(img);

  row.appendChild(body);
  messagesEl.appendChild(row);
  $("#chatArea").scrollTop = $("#chatArea").scrollHeight;
}

function showError(message) {
  addMessage("assistant", message);
}

async function sendMessage(text) {
  if (busy) return;

  const cleanText = text.trim();
  if (!cleanText && !attachment) return;

  busy = true;
  $("#sendButton").disabled = true;

  if (!currentId) currentId = newId();

  const content = [];
  if (cleanText) content.push({ type: "text", text: cleanText });

  if (attachment) {
    content.push({
      type: "image_url",
      image_url: { url: attachment }
    });
  }

  const userContent = content.length === 1 && content[0].type === "text"
    ? cleanText
    : content;

  messages.push({ role: "user", content: userContent });
  addMessage("user", userContent);

  attachment = null;
  attachmentPreview.replaceChildren();
  input.value = "";
  input.style.height = "auto";

  const loading = addMessage("assistant", "VersoGPT réfléchit…");

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages,
        pseudo: profile.pseudo
      })
    });

    const data = await response.json();
    loading.parentElement.remove();

    if (!response.ok) throw new Error(data.error || "Erreur du serveur.");

    messages.push({ role: "assistant", content: data.reply });
    addMessage("assistant", data.reply);
    saveConversation();
  } catch (error) {
    loading.parentElement.remove();
    showError(error.message || "Impossible de contacter VersoGPT.");
  } finally {
    busy = false;
    $("#sendButton").disabled = false;
    input.focus();
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();

  const text = input.value.trim();

  if (text.startsWith("!dev ")) {
    const command = text.slice(5).trim();
    input.value = "";
    await unlockDev(command);
    return;
  }

  await sendMessage(text);
});

async function unlockDev(command) {
  try {
    const response = await fetch("/api/dev/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Accès refusé.");

    sessionStorage.setItem("verso_dev_token", data.token);
    profile.developer = true;
    saveProfile();

    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");
    showModal("devModal");
    await loadDevStats();
  } catch (error) {
    showError(error.message);
  }
}

async function loadDevStats() {
  const token = sessionStorage.getItem("verso_dev_token");
  if (!token) {
    $("#devStatus").textContent = "Accès verrouillé";
    $("#devStats").textContent = "";
    return;
  }

  try {
    const response = await fetch("/api/dev/stats", {
      headers: { "Authorization": `Bearer ${token}` }
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Accès refusé.");

    profile.developer = true;
    saveProfile();

    $("#devStatus").textContent = "Accès développeur activé";
    $("#devStatus").classList.add("unlocked");
    $("#devStats").textContent =
      `${data.message}\nSessions actives : ${data.activeSessions}`;
  } catch (error) {
    sessionStorage.removeItem("verso_dev_token");
    profile.developer = false;
    saveProfile();
    $("#devStatus").textContent = error.message;
    $("#devStats").textContent = "";
  }
}

function showModal(id) {
  $("#" + id).classList.add("open");
}

function closeModal(id) {
  $("#" + id).classList.remove("open");
}

function closeSidebar() {
  $("#sidebar").classList.remove("open");
  $("#overlay").style.display = "none";
}

$("#newChat").addEventListener("click", newChat);
$("#premiumButton").addEventListener("click", () => showModal("premiumModal"));
$("#devButton").addEventListener("click", () => {
  showModal("devModal");
  loadDevStats();
});
$("#devStatsButton").addEventListener("click", loadDevStats);

$("#openSidebar").addEventListener("click", () => {
  $("#sidebar").classList.add("open");
  $("#overlay").style.display = "block";
});

$("#closeSidebar").addEventListener("click", closeSidebar);
$("#overlay").addEventListener("click", closeSidebar);

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => closeModal(button.dataset.close));
});

document.querySelectorAll(".suggestion").forEach(button => {
  button.addEventListener("click", () => {
    input.value = button.dataset.prompt;
    sendMessage(input.value);
  });
});

$("#attachButton").addEventListener("click", () => imageInput.click());

imageInput.addEventListener("change", () => {
  const file = imageInput.files[0];
  if (!file) return;

  if (!file.type.startsWith("image/") || file.size > 4 * 1024 * 1024) {
    showError("Choisis une image de 4 Mo maximum.");
    imageInput.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    attachment = reader.result;
    attachmentPreview.replaceChildren();

    const img = document.createElement("img");
    img.src = attachment;
    img.alt = "Aperçu de l'image";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      attachment = null;
      attachmentPreview.replaceChildren();
      imageInput.value = "";
    });

    attachmentPreview.append(img, remove);
  };
  reader.readAsDataURL(file);
});

$("#generateButton").addEventListener("click", async () => {
  const prompt = input.value.trim();
  if (!prompt || busy) {
    showError("Écris d'abord une description pour ton image.");
    return;
  }

  busy = true;
  $("#generateButton").disabled = true;
  const loading = addMessage("assistant", "Création de ton image…");

  try {
    const response = await fetch("/api/images", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();
    loading.parentElement.remove();

    if (!response.ok) throw new Error(data.error || "Génération impossible.");
    if (!data.image) throw new Error("Aucune image reçue.");

    addGeneratedImage(data.image);
    input.value = "";
  } catch (error) {
    loading.parentElement.remove();
    showError(error.message);
  } finally {
    busy = false;
    $("#generateButton").disabled = false;
  }
});

input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
});

input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});

renderHistory();
newChat();
