/* =========================================================
   VERSOGPT V1.3
   Application JavaScript + MODE VOCAL
========================================================= */

const $ = (selector) => document.querySelector(selector);

const state = {
  user: null,
  conversations: [],
  conversationId: null,
  messages: [],
  socket: null,
  page: "assistant",
  sending: false,
  developerUnlocked: false,

  // MODE VOCAL
  voiceMode: false,
  recognition: null,
  voiceListening: false
};

/* =========================================================
   OUTILS
========================================================= */

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function toast(message) {
  const element = $("#toast");
  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    element.classList.remove("show");
  }, 3000);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function avatarHTML(user) {
  if (user?.avatar) {
    return `<img src="${escapeHTML(user.avatar)}" alt="Avatar">`;
  }

  return escapeHTML(
    (user?.displayName || user?.username || "V")[0].toUpperCase()
  );
}

function badgeHTML(user) {
  const names = {
    member: "Membre",
    premium: "Premium",
    developer: "Développeur",
    moderator: "Modérateur",
    verified: "Vérifié",
    early: "Ancien membre"
  };

  return (user?.badges || [])
    .map((badge) => {
      const name = names[badge];
      if (!name) return "";

      return `<span class="badge badge-${escapeHTML(badge)}">
        ${escapeHTML(name)}
      </span>`;
    })
    .join("");
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

/* =========================================================
   AUTHENTIFICATION
========================================================= */

function setAuthMode(mode) {
  document.querySelectorAll(".auth-tab").forEach((tab) => {
    tab.classList.toggle(
      "active",
      tab.dataset.authMode === mode
    );
  });

  $("#authSubmit").textContent =
    mode === "login" ? "Se connecter" : "Créer mon compte";

  $("#authPassword").autocomplete =
    mode === "login" ? "current-password" : "new-password";

  state.authMode = mode;
}

document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    setAuthMode(tab.dataset.authMode);
  });
});

$("#authForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const username = $("#authUsername").value.trim();
  const password = $("#authPassword").value;
  const mode = state.authMode || "login";

  $("#authError").textContent = "";
  $("#authSubmit").disabled = true;

  try {
    const data = await api(
      mode === "login" ? "/api/login" : "/api/register",
      {
        method: "POST",
        body: JSON.stringify({ username, password })
      }
    );

    state.user = data.user;
    await startApplication();
  } catch (error) {
    $("#authError").textContent = error.message;
  } finally {
    $("#authSubmit").disabled = false;
  }
});

/* =========================================================
   DÉMARRAGE
========================================================= */

async function initialize() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
    await startApplication();
  } catch {
    $("#authScreen")?.classList.remove("hidden");
    $("#app")?.classList.add("hidden");
  }
}

async function startApplication() {
  $("#authScreen")?.classList.add("hidden");
  $("#app")?.classList.remove("hidden");

  updateProfile();
  addDeveloperShortcut();

  await loadConversations();
  connectSocket();

  if (!state.conversationId) {
    renderMessages();
  }
}

function updateProfile() {
  if (!state.user) return;

  $("#profileAvatar").innerHTML = avatarHTML(state.user);
  $("#profileName").textContent =
    state.user.displayName || state.user.username;

  $("#profileRole").textContent =
    state.user.roleLabel || "Membre";

  $("#devButton").hidden =
    state.user.role !== "developer";
}

/* =========================================================
   DÉCONNEXION
========================================================= */

$("#logoutBtn")?.addEventListener("click", async () => {
  try {
    stopVoiceMode();
    await api("/api/logout", { method: "POST" });
    location.reload();
  } catch (error) {
    toast(error.message);
  }
});

/* =========================================================
   NAVIGATION
========================================================= */

function navigate(page) {
  if (page === "developer" && !state.developerUnlocked) {
    return openDeveloperLogin();
  }

  state.page = page;

  document.querySelectorAll(".page").forEach((element) => {
    element.classList.add("hidden");
  });

  const target = $(`#${page}Page`);
  target?.classList.remove("hidden");

  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.page === page
    );
  });

  $("#pageTitle").textContent = {
    assistant: "Assistant",
    community: "Communauté",
    developer: "Développeur"
  }[page] || "VersoGPT";

  $("#sidebar")?.classList.remove("open");

  if (page === "community") loadCommunity();
  if (page === "developer") loadDeveloperPanel();
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => {
    navigate(button.dataset.page);
  });
});

$("#mobileMenu")?.addEventListener("click", () => {
  $("#sidebar")?.classList.toggle("open");
});

/* =========================================================
   HISTORIQUE
========================================================= */

async function loadConversations() {
  try {
    const data = await api("/api/conversations");
    state.conversations = data.conversations || [];
    renderHistory();
  } catch (error) {
    toast(error.message);
  }
}

function renderHistory() {
  const container = $("#historyList");
  if (!container) return;

  container.innerHTML = state.conversations.map((conversation) => `
    <button class="history-item ${
      Number(conversation.id) === Number(state.conversationId)
        ? "active" : ""
    }" data-id="${conversation.id}" type="button">
      <span>${escapeHTML(conversation.title)}</span>
      <span class="history-delete" data-delete="${conversation.id}">×</span>
    </button>
  `).join("");

  container.querySelectorAll(".history-item").forEach((button) => {
    button.addEventListener("click", async (event) => {
      const deleteId = event.target.dataset.delete;

      if (deleteId) {
        event.stopPropagation();
        await deleteConversation(deleteId);
        return;
      }

      await openConversation(button.dataset.id);
    });
  });
}

async function openConversation(id) {
  try {
    const data = await api(`/api/conversations/${id}`);

    state.conversationId = data.conversation.id;
    state.messages = data.messages || [];

    renderMessages();
    renderHistory();
    navigate("assistant");
  } catch (error) {
    toast(error.message);
  }
}

async function deleteConversation(id) {
  try {
    await api(`/api/conversations/${id}`, {
      method: "DELETE"
    });

    if (Number(state.conversationId) === Number(id)) {
      state.conversationId = null;
      state.messages = [];
      renderMessages();
    }

    await loadConversations();
    toast("Discussion supprimée.");
  } catch (error) {
    toast(error.message);
  }
}

$("#newChatBtn")?.addEventListener("click", () => {
  state.conversationId = null;
  state.messages = [];

  renderMessages();
  renderHistory();
  navigate("assistant");
});

/* =========================================================
   MESSAGES ASSISTANT
========================================================= */

function renderMessages() {
  const container = $("#messageList");
  if (!container) return;

  container.innerHTML = state.messages.map((message) => {
    const isUser = message.role === "user";

    return `
      <article class="message ${isUser ? "user-message" : "assistant-message"}">
        <div class="message-author">
          <div class="message-avatar">
            ${isUser ? avatarHTML(state.user) : "V"}
          </div>

          <div class="message-author-info">
            ${isUser ? badgeHTML(state.user) : ""}
            <strong>${isUser
              ? escapeHTML(state.user.displayName || state.user.username)
              : "VersoGPT"}
            </strong>
          </div>
        </div>

        <div class="message-content">${escapeHTML(message.content)
          .replace(/\n/g, "<br>")}</div>
      </article>
    `;
  }).join("");

  container.scrollTop = container.scrollHeight;
}

function appendMessage(role, content) {
  state.messages.push({
    role,
    content,
    createdAt: new Date().toISOString()
  });

  renderMessages();
}

$("#chatForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (state.sending) return;

  const input = $("#chatInput");
  const message = input.value.trim();

  if (!message) return;

  if (message === "/clear") {
    state.messages = [];
    renderMessages();
    input.value = "";
    return;
  }

  if (message.startsWith("/") && state.user.role === "developer") {
    input.value = "";
    await executeDeveloperCommand(message);
    return;
  }

  state.sending = true;
  $("#sendButton").disabled = true;
  input.value = "";

  appendMessage("user", message);

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        message,
        conversationId: state.conversationId
      })
    });

    state.conversationId = data.conversationId;

    appendMessage("assistant", data.reply);

    // LECTURE VOCALE DE LA RÉPONSE GEMINI
    speakVersoGPT(data.reply);

    await loadConversations();
  } catch (error) {
    appendMessage("assistant", `Erreur : ${error.message}`);
  } finally {
    state.sending = false;
    $("#sendButton").disabled = false;

    // Réactive l'écoute si le mode vocal est toujours actif.
    if (state.voiceMode) {
      restartVoiceRecognition();
    }
  }
});

/* =========================================================
   MODE VOCAL
========================================================= */

function setupVoiceMode() {
  const micButton = $("#voiceMicButton");
  const stopButton = $("#voiceStopButton");

  if (!micButton || !stopButton) {
    console.warn("Boutons vocaux introuvables dans index.html");
    return;
  }

  const SpeechRecognition =
    window.SpeechRecognition ||
    window.webkitSpeechRecognition;

  if (!SpeechRecognition) {
    micButton.disabled = true;
    micButton.title = "Reconnaissance vocale non disponible";
    toast("La reconnaissance vocale n'est pas prise en charge par ce navigateur.");
    return;
  }

  const recognition = new SpeechRecognition();

  recognition.lang = "fr-FR";
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  state.recognition = recognition;

  recognition.onstart = () => {
    state.voiceListening = true;
    micButton.textContent = "🔴";
    micButton.classList.add("voice-active");
  };

  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript.trim();

    if (!transcript) return;

    $("#chatInput").value = transcript;
    $("#chatForm").requestSubmit();
  };

  recognition.onerror = (event) => {
    state.voiceListening = false;

    if (event.error !== "no-speech" && event.error !== "aborted") {
      toast("Erreur du micro : " + event.error);
    }
  };

  recognition.onend = () => {
    state.voiceListening = false;
    micButton.textContent = "🎙";
    micButton.classList.remove("voice-active");

    if (state.voiceMode && !state.sending) {
      setTimeout(restartVoiceRecognition, 500);
    }
  };

  micButton.addEventListener("click", () => {
    if (state.voiceMode) {
      stopVoiceMode();
      return;
    }

    state.voiceMode = true;
    toast("Mode vocal activé.");

    restartVoiceRecognition();
  });

  stopButton.addEventListener("click", () => {
    stopVoiceMode();
  });
}

function restartVoiceRecognition() {
  if (!state.voiceMode || !state.recognition || state.sending) {
    return;
  }

  if (state.voiceListening) return;

  try {
    state.recognition.start();
  } catch {
    // Le navigateur peut encore être en train de terminer une session.
  }
}

function speakVersoGPT(text) {
  if (!state.voiceMode || !("speechSynthesis" in window)) {
    return;
  }

  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(
    String(text || "")
  );

  utterance.lang = "fr-FR";
  utterance.rate = 1;
  utterance.pitch = 1;
  utterance.volume = 1;

  const voices = window.speechSynthesis.getVoices();

  const frenchVoice = voices.find((voice) =>
    voice.lang.toLowerCase().startsWith("fr")
  );

  if (frenchVoice) {
    utterance.voice = frenchVoice;
  }

  utterance.onend = () => {
    if (state.voiceMode) {
      restartVoiceRecognition();
    }
  };

  utterance.onerror = () => {
    if (state.voiceMode) {
      restartVoiceRecognition();
    }
  };

  window.speechSynthesis.speak(utterance);
}

function stopVoiceMode() {
  state.voiceMode = false;
  state.voiceListening = false;

  if (state.recognition) {
    try {
      state.recognition.stop();
    } catch {}
  }

  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }

  const micButton = $("#voiceMicButton");

  if (micButton) {
    micButton.textContent = "🎙";
    micButton.classList.remove("voice-active");
  }

  toast("Mode vocal arrêté.");
}

/* =========================================================
   COMMUNAUTÉ
========================================================= */

async function loadCommunity() {
  try {
    const data = await api("/api/community/messages");

    const container = $("#communityMessages");
    container.innerHTML = "";

    (data.messages || []).forEach(renderCommunityMessage);
  } catch (error) {
    toast(error.message);
  }
}

function renderCommunityMessage(message) {
  const container = $("#communityMessages");
  if (!container || !message) return;

  const element = document.createElement("article");
  element.className = "community-message";

  element.innerHTML = `
    <div class="community-avatar">
      ${avatarHTML(message.user)}
    </div>

    <div class="community-message-body">
      <div class="community-author">
        ${badgeHTML(message.user)}
        <strong>${escapeHTML(
          message.user.displayName || message.user.username
        )}</strong>
        <small>${formatDate(message.createdAt)}</small>
      </div>

      <p>${escapeHTML(message.content).replace(/\n/g, "<br>")}</p>
    </div>
  `;

  container.appendChild(element);
  container.scrollTop = container.scrollHeight;
}

$("#communityForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const input = $("#communityInput");
  const content = input.value.trim();

  if (!content) return;

  try {
    await api("/api/community/messages", {
      method: "POST",
      body: JSON.stringify({ content })
    });

    input.value = "";
  } catch (error) {
    toast(error.message);
  }
});

/* =========================================================
   SOCKET.IO
========================================================= */

function connectSocket() {
  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io();

  state.socket.on("community:message", (message) => {
    if (state.page === "community") {
      renderCommunityMessage(message);
    }
  });

  state.socket.on("community:online", (count) => {
    $("#onlineCount").textContent = count;
    $("#communityOnline").textContent = `${count} en ligne`;
  });

  state.socket.on("user:updated", (user) => {
    if (Number(user.id) === Number(state.user.id)) {
      state.user = user;
      updateProfile();
      renderMessages();
    }
  });

  state.socket.on("community:announcement", (data) => {
    toast(data.message || data.content || "Nouvelle annonce.");
  });
}

/* =========================================================
   PROFIL ET PARAMÈTRES
========================================================= */

$("#profileButton")?.addEventListener("click", openSettings);

function openSettings() {
  const modal = document.createElement("div");
  modal.className = "modal-overlay";

  modal.innerHTML = `
    <div class="modal-card">
      <button class="modal-close" type="button">×</button>
      <h2>Personnaliser mon profil</h2>

      <div class="settings-avatar">
        ${avatarHTML(state.user)}
      </div>

      <label>Photo de profil</label>
      <input id="avatarFile" type="file" accept="image/*">

      <label>Pseudo affiché</label>
      <input id="displayNameInput" maxlength="30"
        value="${escapeHTML(state.user.displayName || "")}">

      <label>Biographie</label>
      <textarea id="bioInput" maxlength="180">${escapeHTML(state.user.bio || "")}</textarea>

      <button id="saveProfile" class="primary-button" type="button">
        Enregistrer
      </button>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector(".modal-close").onclick = () => modal.remove();

  modal.addEventListener("click", (event) => {
    if (event.target === modal) modal.remove();
  });

  modal.querySelector("#saveProfile").onclick = async () => {
    try {
      let avatar = state.user.avatar || "";
      const file = modal.querySelector("#avatarFile").files[0];

      if (file) {
        if (!file.type.startsWith("image/")) {
          throw new Error("Choisis un fichier image.");
        }

        avatar = await compressImage(file);
      }

      const data = await api("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({
          avatar,
          displayName: modal.querySelector("#displayNameInput").value,
          bio: modal.querySelector("#bioInput").value
        })
      });

      state.user = data.user;
      updateProfile();
      renderMessages();

      modal.remove();
      toast("Profil mis à jour.");
    } catch (error) {
      toast(error.message);
    }
  };
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const image = new Image();

      image.onload = () => {
        const canvas = document.createElement("canvas");
        const max = 400;

        const ratio = Math.min(
          max / image.width,
          max / image.height,
          1
        );

        canvas.width = Math.round(image.width * ratio);
        canvas.height = Math.round(image.height * ratio);

        const context = canvas.getContext("2d");
        context.drawImage(
          image,
          0,
          0,
          canvas.width,
          canvas.height
        );

        resolve(canvas.toDataURL("image/jpeg", 0.78));
      };

      image.onerror = () => reject(new Error("Image illisible."));
      image.src = reader.result;
    };

    reader.onerror = () => reject(new Error("Lecture impossible."));
    reader.readAsDataURL(file);
  });
}

/* =========================================================
   BOUTON DÉVELOPPEUR
========================================================= */

function addDeveloperShortcut() {
  if ($("#developerShortcut")) return;

  const panel = document.querySelector(".user-panel");
  if (!panel) return;

  const button = document.createElement("button");

  button.id = "developerShortcut";
  button.className = "icon-button developer-shortcut";
  button.type = "button";
  button.title = "Accès développeur";
  button.textContent = "⚡";

  button.style.color = "#f5f5f5";
  button.style.background = "#101010";
  button.style.border = "1px solid rgba(255,255,255,.12)";
  button.style.flexShrink = "0";

  button.addEventListener("click", openDeveloperLogin);

  panel.appendChild(button);
}

/* =========================================================
   CONNEXION DÉVELOPPEUR
========================================================= */

function openDeveloperLogin() {
  if (state.developerUnlocked) {
    navigate("developer");
    return;
  }

  const modal = document.createElement("div");
  modal.className = "modal-overlay";

  modal.innerHTML = `
    <div class="modal-card">
      <button class="modal-close" type="button">×</button>
      <h2>Accès développeur</h2>
      <p>Entre ton mot de passe développeur.</p>

      <input id="developerPassword" type="password"
        placeholder="Mot de passe développeur">

      <p id="developerError" class="error-message"></p>

      <button id="developerLogin" class="primary-button" type="button">
        Déverrouiller
      </button>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector(".modal-close").onclick = () => modal.remove();

  modal.querySelector("#developerLogin").onclick = async () => {
    const password = modal.querySelector("#developerPassword").value;

    try {
      const data = await api("/api/dev/login", {
        method: "POST",
        body: JSON.stringify({ password })
      });

      state.user = data.user;
      state.developerUnlocked = true;

      updateProfile();
      connectSocket();

      modal.remove();
      navigate("developer");
      toast("Accès développeur activé.");
    } catch (error) {
      modal.querySelector("#developerError").textContent =
        error.message;
    }
  };
}

/* =========================================================
   PANNEAU DÉVELOPPEUR
========================================================= */

async function loadDeveloperPanel() {
  if (!state.developerUnlocked) return;

  try {
    const [statsData, usersData] = await Promise.all([
      api("/api/dev/stats"),
      api("/api/dev/users")
    ]);

    const stats = statsData.stats;

    $("#statUsers").textContent = stats.users;
    $("#statMessages").textContent = stats.messages;
    $("#statConversations").textContent = stats.conversations;
    $("#statOnline").textContent = stats.online;

    renderAdminUsers(usersData.users || []);
  } catch (error) {
    toast(error.message);
  }
}

function renderAdminUsers(users) {
  const container = $("#adminUsers");
  if (!container) return;

  container.innerHTML = users.map((user) => `
    <div class="admin-user" data-user-id="${user.id}">
      <div>
        <strong>${escapeHTML(user.displayName || user.username)}</strong>
        <div>${badgeHTML(user)}</div>
      </div>

      <select class="admin-role">
        <option value="member" ${user.role === "member" ? "selected" : ""}>Membre</option>
        <option value="premium" ${user.role === "premium" ? "selected" : ""}>Premium</option>
        <option value="moderator" ${user.role === "moderator" ? "selected" : ""}>Modérateur</option>
        <option value="developer" ${user.role === "developer" ? "selected" : ""}>Développeur</option>
      </select>

      <button class="admin-save" type="button">Modifier</button>
    </div>
  `).join("");

  container.querySelectorAll(".admin-save").forEach((button) => {
    button.addEventListener("click", async () => {
      const row = button.closest(".admin-user");
      const id = row.dataset.userId;
      const role = row.querySelector(".admin-role").value;

      try {
        await api(`/api/dev/users/${id}/role`, {
          method: "PATCH",
          body: JSON.stringify({ role })
        });

        toast("Rôle mis à jour.");
        await loadDeveloperPanel();
      } catch (error) {
        toast(error.message);
      }
    });
  });
}

/* =========================================================
   COMMANDES DÉVELOPPEUR
========================================================= */

async function executeDeveloperCommand(command) {
  if (!state.developerUnlocked) {
    toast("Accès développeur requis.");
    return;
  }

  try {
    const data = await api("/api/dev/command", {
      method: "POST",
      body: JSON.stringify({ command })
    });

    const output = $("#devCommandOutput");

    if (output) {
      output.textContent = data.result || data.message || "Commande exécutée.";
    }

    if (command.trim() === "/clear") {
      state.messages = [];
      renderMessages();
    }

    if (
      command.startsWith("/ban") ||
      command.startsWith("/unban") ||
      command.startsWith("/premium") ||
      command.startsWith("/unpremium") ||
      command.startsWith("/role") ||
      command.startsWith("/badge") ||
      command.startsWith("/unbadge")
    ) {
      await loadDeveloperPanel();
    }
  } catch (error) {
    toast(error.message);
  }
}

$("#devCommandButton")?.addEventListener("click", async () => {
  const input = $("#devCommandInput");
  const command = input.value.trim();

  if (!command) return;

  input.value = "";
  await executeDeveloperCommand(command);
});

$("#devCommandInput")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    $("#devCommandButton").click();
  }
});

/* =========================================================
   GÉNÉRATION D'IMAGES
========================================================= */

function addImageButton() {
  const composer = document.querySelector(".composer");
  if (!composer || $("#generateImageButton")) return;

  const button = document.createElement("button");

  button.id = "generateImageButton";
  button.type = "button";
  button.className = "icon-button";
  button.textContent = "＋";
  button.title = "Créer une image";

  button.addEventListener("click", openImageGenerator);

  const form = $("#chatForm");
  composer.insertBefore(button, form);
}

function openImageGenerator() {
  const modal = document.createElement("div");
  modal.className = "modal-overlay";

  modal.innerHTML = `
    <div class="modal-card">
      <button class="modal-close" type="button">×</button>
      <h2>Créer une image</h2>
      <p>Décris l'image que tu souhaites générer.</p>

      <textarea id="imagePrompt" maxlength="1500"
        placeholder="Décris ton image..."></textarea>

      <p id="imageError" class="error-message"></p>

      <button id="startImageGeneration" class="primary-button" type="button">
        Générer
      </button>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector(".modal-close").onclick = () => modal.remove();

  modal.querySelector("#startImageGeneration").onclick = async () => {
    const prompt = modal.querySelector("#imagePrompt").value.trim();

    if (!prompt) {
      modal.querySelector("#imageError").textContent =
        "Décris ton image.";
      return;
    }

    const button = modal.querySelector("#startImageGeneration");
    button.disabled = true;
    button.textContent = "Génération...";

    try {
      const data = await api("/api/images/generate", {
        method: "POST",
        body: JSON.stringify({ prompt })
      });

      if (!data.image?.data) {
        throw new Error("Aucune image reçue.");
      }

      modal.remove();

      appendImageMessage(
        data.image.mimeType || "image/png",
        data.image.data,
        prompt
      );
    } catch (error) {
      modal.querySelector("#imageError").textContent =
        error.message;
      button.disabled = false;
      button.textContent = "Réessayer";
    }
  };
}

function appendImageMessage(mimeType, data, prompt) {
  const container = $("#messageList");
  if (!container) return;

  const article = document.createElement("article");
  article.className = "message assistant-message";

  const image = document.createElement("img");
  image.src = `data:${mimeType};base64,${data}`;
  image.alt = prompt;
  image.style.maxWidth = "100%";
  image.style.borderRadius = "12px";

  const description = document.createElement("p");
  description.textContent = `Image générée : ${prompt}`;

  article.appendChild(description);
  article.appendChild(image);
  container.appendChild(article);

  container.scrollTop = container.scrollHeight;
}

/* =========================================================
   INITIALISATION
========================================================= */

addImageButton();
setupVoiceMode();
initialize();



