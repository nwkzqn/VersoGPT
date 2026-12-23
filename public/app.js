const $ = (selector) => document.querySelector(selector);

const elements = {
  chat: $("#chat"),
  messages: $("#messages"),
  welcome: $("#welcome"),
  form: $("#chatForm"),
  input: $("#messageInput"),
  send: $("#sendButton"),
  generate: $("#generateButton"),
  imageInput: $("#imageInput"),
  attachmentPreview: $("#attachmentPreview"),
  history: $("#historyList"),
  overlay: $("#overlay"),
  premiumModal: $("#premiumModal"),
  devModal: $("#devModal")
};

let messages = [];
let attachment = null;
let sending = false;
let developerMode = false;

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatText(value) {
  let safe = escapeHTML(value);

  safe = safe.replace(/```([\s\S]*?)```/g, (_, code) =>
    `<pre><code>${code}</code></pre>`
  );

  safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
  safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  safe = safe.replace(/\n/g, "<br>");

  return safe;
}

function scrollToBottom() {
  elements.chat.scrollTop = elements.chat.scrollHeight;
}

function addMessage(role, content, image = null) {
  elements.welcome.hidden = true;

  const article = document.createElement("article");
  article.className = `message ${role}`;

  const name = role === "assistant" ? "VersoGPT" : "Toi";
  const avatar = role === "assistant" ? "V" : "U";

  article.innerHTML = `
    <div class="message-avatar">${avatar}</div>
    <div class="message-content">
      <div class="message-name">${name}</div>
      <div class="message-text">${formatText(content)}</div>
      ${image ? `<img class="message-image" src="${image}" alt="Image jointe">` : ""}
    </div>
  `;

  elements.messages.appendChild(article);
  scrollToBottom();
}

function saveHistory() {
  try {
    localStorage.setItem("versogpt_messages", JSON.stringify(messages));
    renderHistory();
  } catch (error) {
    console.warn("Historique non sauvegardé :", error);
  }
}

function renderHistory() {
  const conversations = JSON.parse(
    localStorage.getItem("versogpt_messages") || "[]"
  );

  const firstUserMessage = conversations.find(m => m.role === "user");

  elements.history.innerHTML = firstUserMessage
    ? `<button class="history-item">${escapeHTML(firstUserMessage.content.slice(0, 35))}</button>`
    : `<p class="empty-history">Aucune discussion récente</p>`;

  const item = elements.history.querySelector(".history-item");

  if (item) {
    item.addEventListener("click", () => {
      elements.input.value = firstUserMessage.content;
      elements.input.focus();
    });
  }
}

function setLoading(value) {
  sending = value;
  elements.send.disabled = value;
  elements.generate.disabled = value;
  elements.send.textContent = value ? "…" : "➤";
}

async function sendMessage(text = null) {
  if (sending) return;

  const content = (text ?? elements.input.value).trim();
  if (!content && !attachment) return;

  const image = attachment;

  messages.push({
    role: "user",
    content: content || "Que vois-tu sur cette image ?",
    image
  });

  addMessage("user", content || "Que vois-tu sur cette image ?", image);

  elements.input.value = "";
  attachment = null;
  elements.attachmentPreview.innerHTML = "";

  saveHistory();
  setLoading(true);

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ messages: messages.slice(-12) })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Erreur du serveur.");
    }

    const answer = data.reply || data.text || "Je n'ai pas reçu de réponse.";

    messages.push({ role: "assistant", content: answer });
    addMessage("assistant", answer);
    saveHistory();

  } catch (error) {
    addMessage("assistant", `Une erreur est survenue : ${error.message}`);
  } finally {
    setLoading(false);
  }
}

async function generateImage() {
  if (sending) return;

  const prompt = elements.input.value.trim();

  if (!prompt) {
    addMessage("assistant", "Décris l'image que tu souhaites générer dans la zone de message.");
    return;
  }

  setLoading(true);

  try {
    const response = await fetch("/api/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "La génération d'image a échoué.");
    }

    if (!data.image) {
      throw new Error("Le serveur n'a renvoyé aucune image.");
    }

    elements.welcome.hidden = true;

    const article = document.createElement("article");
    article.className = "message assistant";
    article.innerHTML = `
      <div class="message-avatar">V</div>
      <div class="message-content">
        <div class="message-name">VersoGPT</div>
        <div class="message-text">Voici ton image :</div>
        <img class="message-image generated-image" alt="Image générée">
      </div>
    `;

    article.querySelector("img").src = data.image;
    elements.messages.appendChild(article);
    scrollToBottom();

  } catch (error) {
    addMessage("assistant", `Impossible de générer l'image : ${error.message}`);
  } finally {
    setLoading(false);
  }
}

function openModal(modal) {
  modal.classList.add("open");
  elements.overlay.classList.add("open");
}

function closeModals() {
  document.querySelectorAll(".modal").forEach(modal => {
    modal.classList.remove("open");
  });

  elements.overlay.classList.remove("open");
}

async function checkDeveloperSession() {
  try {
    const response = await fetch("/api/me", {
      credentials: "same-origin"
    });

    const data = await response.json();

    developerMode = Boolean(data.developer);
    $("#devButton").hidden = !developerMode;

    if (developerMode) {
      $("#devLogin").hidden = true;
      $("#devContent").hidden = false;
    }
  } catch {
    developerMode = false;
  }
}

async function developerLogin() {
  const password = $("#devPassword").value;

  if (!password) {
    $("#devError").textContent = "Entre ton mot de passe.";
    return;
  }

  try {
    const response = await fetch("/api/dev/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ password })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Connexion refusée.");
    }

    developerMode = true;
    $("#devLogin").hidden = true;
    $("#devContent").hidden = false;
    $("#devButton").hidden = false;
    $("#devError").textContent = "";

    await loadDeveloperStats();

  } catch (error) {
    $("#devError").textContent = error.message;
  }
}

async function loadDeveloperStats() {
  const response = await fetch("/api/dev/stats", {
    credentials: "same-origin"
  });

  const data = await response.json();

  $("#devStats").textContent = JSON.stringify(data, null, 2);
}

async function runDeveloperCommand() {
  const command = $("#devCommand").value.trim();
  if (!command) return;

  try {
    const response = await fetch("/api/dev/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ command })
    });

    const data = await response.json();
    $("#devResult").textContent = JSON.stringify(data, null, 2);

  } catch (error) {
    $("#devResult").textContent = error.message;
  }
}

async function developerLogout() {
  await fetch("/api/dev/logout", {
    method: "POST",
    credentials: "same-origin"
  }).catch(() => {});

  developerMode = false;
  $("#devLogin").hidden = false;
  $("#devContent").hidden = true;
  $("#devButton").hidden = true;
  closeModals();
}

// Événements
elements.form.addEventListener("submit", event => {
  event.preventDefault();
  sendMessage();
});

elements.generate.addEventListener("click", generateImage);

$("#newChat").addEventListener("click", () => {
  messages = [];
  elements.messages.innerHTML = "";
  elements.welcome.hidden = false;
  elements.input.value = "";
  saveHistory();
});

$("#menuButton").addEventListener("click", () => {
  $("#sidebar").classList.toggle("open");
  elements.overlay.classList.toggle("open");
});

$("#premiumButton").addEventListener("click", () => {
  openModal(elements.premiumModal);
});

$("#devButton").addEventListener("click", () => {
  openModal(elements.devModal);
});

$("#devLoginButton").addEventListener("click", developerLogin);
$("#devCommandButton").addEventListener("click", runDeveloperCommand);
$("#devLogoutButton").addEventListener("click", developerLogout);

elements.overlay.addEventListener("click", closeModals);

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", closeModals);
});

elements.imageInput.addEventListener("change", event => {
  const file = event.target.files[0];
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    addMessage("assistant", "Choisis un fichier image valide.");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    addMessage("assistant", "L'image est trop volumineuse (maximum 5 Mo).");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    attachment = reader.result;
    elements.attachmentPreview.innerHTML = `
      <img src="${reader.result}" alt="Aperçu">
      <button type="button" id="removeAttachment">×</button>
    `;

    $("#removeAttachment").addEventListener("click", () => {
      attachment = null;
      elements.attachmentPreview.innerHTML = "";
      elements.imageInput.value = "";
    });
  };

  reader.readAsDataURL(file);
});

document.querySelectorAll("[data-prompt]").forEach(button => {
  button.addEventListener("click", () => {
    sendMessage(button.dataset.prompt);
  });
});

elements.input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

renderHistory();
checkDeveloperSession();
