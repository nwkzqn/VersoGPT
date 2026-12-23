
async function versogptGenerateImage() {
  const input = document.querySelector("#messageInput");
  const button = document.querySelector("#generateButton");
  const prompt = input?.value.trim();

  if (!prompt) {
    addMessage("assistant", "Décris d'abord l'image que tu souhaites créer.");
    return;
  }

  button && (button.disabled = true);

  try {
    const response = await fetch("/api/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ prompt })
    });

    const data = await response.json();

    if (!response.ok || !data.image) {
      throw new Error(data.error || "Erreur image.");
    }

    addGeneratedImage(data.image);
  } catch (error) {
    console.error(error);
    addMessage(
      "assistant",
      "La génération d'images rencontre actuellement un problème. Notre créateur travaille à résoudre ce problème. Merci de patienter !"
    );
  } finally {
    button && (button.disabled = false);
  }
}

let developerMode = false;

async function checkDeveloperSession() {
  try {
    const response = await fetch("/api/me", {
      credentials: "same-origin"
    });

    const data = await response.json();
    developerMode = data.developer === true;

    const panel = document.querySelector("#devPanel");
    if (panel) panel.hidden = !developerMode;

    return developerMode;
  } catch {
    developerMode = false;
    return false;
  }
}

async function unlockDev() {
  const password = prompt("Mot de passe développeur :");
  if (!password) return;

  try {
    const response = await fetch("/api/dev/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ password })
    });

    const data = await response.json();

    if (!response.ok) {
      alert(data.error || "Connexion refusée.");
      return;
    }

    developerMode = true;

    const panel = document.querySelector("#devPanel");
    if (panel) panel.hidden = false;

    const modal = document.querySelector("#devModal");
    if (modal) modal.hidden = true;

    addMessage(
      "assistant",
      "Bonjour, Grand Maître Développeur. Que puis-je faire pour vous ?"
    );
  } catch {
    alert("Impossible de contacter le serveur.");
  }
}

async function versogptDevCommand(command) {
  if (!developerMode) {
    addMessage("assistant", "Accès développeur refusé.");
    return;
  }

  if (command === "/clear") {
    const messages = document.querySelector("#messages");
    if (messages) messages.innerHTML = "";
    localStorage.removeItem("versogpt_history");
    return;
  }

  try {
    const response = await fetch("/api/dev/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ command })
    });

    const data = await response.json();

    addMessage(
      "assistant",
      response.ok
        ? JSON.stringify(data, null, 2)
        : data.error || "Erreur de commande."
    );
  } catch {
    addMessage("assistant", "Erreur de connexion au serveur.");
  }
}

async function versogptDevLogout() {
  await fetch("/api/dev/logout", {
    method: "POST",
    credentials: "same-origin"
  });

  developerMode = false;

  const panel = document.querySelector("#devPanel");
  if (panel) panel.hidden = true;
}

document.addEventListener("DOMContentLoaded", () => {
  checkDeveloperSession();

  document.querySelector("#generateButton")
    ?.addEventListener("click", versogptGenerateImage);

  document.querySelector("#devButton")
    ?.addEventListener("click", () => {
      if (developerMode) {
        const panel = document.querySelector("#devPanel");
        if (panel) panel.hidden = !panel.hidden;
      } else {
        unlockDev();
      }
    });

  document.querySelector("#devLogoutButton")
    ?.addEventListener("click", versogptDevLogout);

  document.querySelector("#devCommandButton")
    ?.addEventListener("click", () => {
      const input = document.querySelector("#devCommandInput");
      if (!input) return;

      versogptDevCommand(input.value.trim());
      input.value = "";
    });
});
