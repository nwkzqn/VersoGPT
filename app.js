const $ = id => document.getElementById(id);
let selectedImage = null;
const DEV_FLAG = "versogpt_dev_enabled";

function addMessage(text, role) {
  $("welcome")?.classList.add("hidden");
  const el = document.createElement("div");
  el.className = "msg " + role;
  el.textContent = text;
  $("messages")?.appendChild(el);
  el.scrollIntoView({ behavior: "smooth", block: "end" });
}
function showPanel(id) { $(id)?.classList.remove("hidden"); }
function closePanel(id) { $(id)?.classList.add("hidden"); }

document.querySelectorAll("[data-close]").forEach(b => {
  b.onclick = () => closePanel(b.dataset.close);
});

if ($("premium")) $("premium").onclick = () => showPanel("premiumPanel");
if ($("devOpen")) $("devOpen").onclick = () => showPanel("devPanel");
if ($("pick") && $("image")) $("pick").onclick = () => $("image").click();

if ($("image")) {
  $("image").onchange = e => {
    selectedImage = e.target.files[0] || null;
    if (selectedImage && $("preview")) {
      $("preview").src = URL.createObjectURL(selectedImage);
      $("preview").style.display = "block";
    }
  };
}

async function send() {
  const text = $("input")?.value.trim() || "";
  if (!text && !selectedImage) return;

  if (text.startsWith("/") && !selectedImage && await command(text)) {
    $("input").value = "";
    return;
  }

  addMessage(text || "Image envoyée", "user");
  $("input").value = "";
  const data = new FormData();
  data.append("message", text);

  // Le serveur actuel ne traite pas encore les images envoyées.
  if (selectedImage) {
    addMessage("L'envoi d'images n'est pas encore activé sur le serveur.", "assistant");
    selectedImage = null;
    if ($("image")) $("image").value = "";
    if ($("preview")) $("preview").style.display = "none";
    return;
  }

  const wait = document.createElement("div");
  wait.className = "msg assistant";
  wait.textContent = "VersoGPT réfléchit…";
  $("messages").appendChild(wait);
  if ($("send")) $("send").disabled = true;

  try {
    const r = await fetch("/api/chat", { method: "POST", body: data });
    const j = await r.json();
    wait.textContent = r.ok ? (j.reply || "Réponse vide.") : (j.error || "Une erreur est survenue.");
    if (!r.ok) wait.classList.add("error");
  } catch {
    wait.textContent = "Connexion impossible. Vérifie ta connexion puis réessaie.";
  } finally {
    if ($("send")) $("send").disabled = false;
  }
}

if ($("send")) $("send").onclick = send;
if ($("input")) {
  $("input").addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
}

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if ($("mic")) {
  $("mic").onclick = () => {
    if (!SpeechRecognition) {
      addMessage("La dictée vocale n'est pas prise en charge par ce navigateur. Essaie Chrome en HTTPS.", "assistant");
      return;
    }
    const rec = new SpeechRecognition();
    rec.lang = "fr-FR";
    rec.interimResults = false;
    rec.onresult = e => {
      $("input").value += ($("input").value ? " " : "") + e.results[0][0].transcript;
    };
    rec.onerror = () => addMessage("Micro indisponible. Vérifie l'autorisation du microphone dans ton navigateur.", "assistant");
    rec.start();
  };
}

async function devFetch(url, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) }
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "Erreur");
  return j;
}

function setTextIfExists(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

async function refreshDev() {
  try {
    const j = await devFetch("/api/dev/stats");
    // Compatibilité avec les noms renvoyés par le serveur actuel.
    setTextIfExists("active", j.players ?? j.activeSessions ?? 0);
    setTextIfExists("players", j.players ?? 0);
    setTextIfExists("premiumCount", j.premium ?? 0);
    setTextIfExists("totalSessions", j.totalSessions ?? 0);

    const list = $("cmdList");
    if (list) {
      const result = await fetch("/api/commands");
      const data = await result.json();
      list.replaceChildren();
      (data.commands || []).forEach(c => {
        const d = document.createElement("div");
        d.className = "command";
        d.textContent = (c.command || c.name || "") + " — " + (c.description || "");
        list.appendChild(d);
      });
    }
    setTextIfExists("devError", "");
  } catch (e) {
    setTextIfExists("devError", e.message);
  }
}

if ($("devLoginBtn")) {
  $("devLoginBtn").onclick = async () => {
    try {
      await devFetch("/api/dev/login", {
        method: "POST",
        body: JSON.stringify({ password: $("devPassword")?.value || "" })
      });
      localStorage.setItem(DEV_FLAG, "1");
      $("devLogin")?.classList.add("hidden");
      $("devContent")?.classList.remove("hidden");
      // Le bouton Dev reste accessible après la première connexion sur cet appareil.
      $("devOpen")?.classList.remove("hidden");
      setTextIfExists("devError", "");
      await refreshDev();
    } catch (e) {
      setTextIfExists("devError", e.message);
    }
  };
}

if ($("addCmd")) {
  $("addCmd").onclick = () => {
    setTextIfExists("devError", "L'ajout de commandes personnalisées n'est pas disponible avec la version actuelle du serveur.");
  };
}

if ($("devLogout")) {
  $("devLogout").onclick = async () => {
    try { await fetch("/api/dev/logout", { method: "POST" }); } catch {}
    localStorage.removeItem(DEV_FLAG);
    $("devContent")?.classList.add("hidden");
    $("devLogin")?.classList.remove("hidden");
  };
}

// Restaure l'accès au panneau Dev sur cet appareil ; le serveur vérifie toujours la session.
if (localStorage.getItem(DEV_FLAG) === "1" && $("devOpen")) {
  $("devOpen").classList.remove("hidden");
}

async function command(text) {
  if (text === "/clear") {
    $("messages")?.replaceChildren();
    $("welcome")?.classList.remove("hidden");
    return true;
  }
  if (text === "/help") {
    try {
      const r = await fetch("/api/commands");
      const j = await r.json();
      addMessage((j.commands || []).map(c =>
        (c.command || c.name || "") + " — " + (c.description || "")
      ).join("\n"), "assistant");
    } catch {
      addMessage("Impossible de charger les commandes.", "assistant");
    }
    return true;
  }
  if (text === "/nwpremiummode") {
    showPanel("premiumPanel");
    return true;
  }
  if (text === "/nwdevmode") {
    showPanel("devPanel");
    return true;
  }
  return false;
}
