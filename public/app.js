const form = document.querySelector("#reel-form");
const input = document.querySelector("#reel-url");
const formNote = document.querySelector("#form-note");
const queue = document.querySelector("#queue");
const refreshButton = document.querySelector("#refresh-button");
const videoStage = document.querySelector("#video-stage");
const selectedMeta = document.querySelector("#selected-meta");
const pageTitle = document.querySelector("#page-title");

let items = [];
let selectedId = null;
let pollTimer = null;

const juheeNames = [
  "Hii, Juhee Primate Connoisseuse 🦧",
  "Heylo, Juhee Orca Kibble 🐋",
  "Waaaaasssssuup, Juhee Da Goat 🐐",
  "Hi Hi, Juhee Da Teach 👩‍🏫",
  "Ayo, Juhee Da Boss 💁‍♀️"
];

function setRandomJuheeName() {
  if (!pageTitle) {
    return;
  }

  const name = juheeNames[Math.floor(Math.random() * juheeNames.length)];
  pageTitle.textContent = name;
  document.title = name;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function hostLabel(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function itemLabel(item) {
  return item.displayTitle || hostLabel(item.sourceUrl);
}

function setNote(message, isError = false) {
  formNote.textContent = message;
  formNote.style.color = isError ? "#9e2e25" : "";
}

function renderVideo(item) {
  selectedId = item.id;

  if (!item.mediaUrl) {
    videoStage.innerHTML = `
      <div class="empty-state">
        <span class="empty-mark" aria-hidden="true"></span>
        <p>This item is not playable yet.</p>
      </div>
    `;
  } else {
    videoStage.innerHTML = `
      <video src="${item.mediaUrl}" controls autoplay playsinline></video>
    `;
  }

  selectedMeta.textContent = `${itemLabel(item)} - ${item.message}`;
  renderQueue();
}

function clearSelectedVideo(message = "Select a downloaded reel to watch it here.") {
  selectedId = null;
  videoStage.innerHTML = `
    <div class="empty-state">
      <span class="empty-mark" aria-hidden="true"></span>
      <p>${escapeHtml(message)}</p>
    </div>
  `;
  selectedMeta.textContent = message;
}

function statusClass(status) {
  return String(status || "").replace(/[^a-z0-9_-]/gi, "");
}

function renderQueue() {
  if (!items.length) {
    queue.innerHTML = `
      <article class="queue-card">
        <p class="message">No links have been submitted yet.</p>
      </article>
    `;
    return;
  }

  queue.innerHTML = items.map((item) => {
    const playable = item.status === "ready" && item.mediaUrl;
    const selected = selectedId === item.id ? "Selected" : "Watch";
    const label = escapeHtml(itemLabel(item));
    const fallbackLabel = escapeHtml(hostLabel(item.sourceUrl));
    const sourceUrl = escapeHtml(item.sourceUrl);
    const message = escapeHtml(item.message);
    const status = escapeHtml(item.status.replace("_", " "));
    return `
      <article class="queue-card">
        <div class="queue-top">
          <p class="source" title="${sourceUrl}">${label}</p>
          <span class="status ${statusClass(item.status)}">${status}</span>
        </div>
        ${item.displayTitle ? `<p class="source-detail">${fallbackLabel}</p>` : ""}
        <p class="message">${message}</p>
        <div class="queue-actions">
          ${playable ? `<button class="small-button" type="button" data-watch="${escapeHtml(item.id)}">${selected}</button>` : ""}
          <a class="small-link" href="${sourceUrl}" target="_blank" rel="noreferrer">Source</a>
          <button class="small-button danger-button" type="button" data-remove="${escapeHtml(item.id)}">Remove</button>
        </div>
      </article>
    `;
  }).join("");
}

async function loadItems() {
  const response = await fetch("/api/reels");
  items = await response.json();
  renderQueue();

  const selected = items.find((item) => item.id === selectedId);
  if (selected && selected.mediaUrl) {
    selectedMeta.textContent = `${itemLabel(selected)} - ${selected.message}`;
  }

  const active = items.some((item) => ["queued", "downloading"].includes(item.status));
  if (active && !pollTimer) {
    pollTimer = setInterval(loadItems, 1600);
  }
  if (!active && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  setNote("Sending the link to the backend...");

  try {
    const response = await fetch("/api/reels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: input.value })
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "Could not add that link.");
    }

    input.value = "";
    setNote("Added. Backend processing has started.");
    await loadItems();
  } catch (error) {
    setNote(error.message, true);
  } finally {
    button.disabled = false;
    input.focus();
  }
});

queue.addEventListener("click", (event) => {
  const removeButton = event.target.closest("[data-remove]");
  if (removeButton) {
    removeItem(removeButton.dataset.remove);
    return;
  }

  const watchButton = event.target.closest("[data-watch]");
  if (!watchButton) {
    return;
  }
  const item = items.find((candidate) => candidate.id === watchButton.dataset.watch);
  if (item) {
    renderVideo(item);
  }
});

async function removeItem(id) {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) {
    return;
  }

  const response = await fetch(`/api/reels/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    setNote(payload.error || "Could not remove that reel.", true);
    return;
  }

  items = items.filter((candidate) => candidate.id !== id);
  if (selectedId === id) {
    clearSelectedVideo("That reel was removed from the cache.");
  }
  setNote("Removed from the queue and local storage.");
  renderQueue();
}

refreshButton.addEventListener("click", loadItems);

setRandomJuheeName();
loadItems();
