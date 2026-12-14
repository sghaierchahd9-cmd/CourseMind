const state = {
  courses: [],
  conversations: [],
  conversationId: null,
  settings: null,
  models: { gemini: "", groq: "" },
  busy: false,
  ingestionMode: "existing",
};

const $ = (selector) => document.querySelector(selector);
const welcome = $("#welcome");
const messages = $("#messages");
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
  return data;
}

function defaultSettings() {
  const persisted = localStorage.getItem("coursemind-settings");
  if (persisted) {
    try { return { ...window.courseMindDefaults, ...JSON.parse(persisted) }; } catch { /* use server defaults */ }
  }
  return { ...window.courseMindDefaults };
}

function saveLocalSettings() {
  if (state.settings) localStorage.setItem("coursemind-settings", JSON.stringify(state.settings));
}

function courseName(course) {
  return course.replaceAll("_", " ");
}

function selectedChapterOptions(select, course, current = "") {
  const chapters = state.courses.find((item) => item.course === course)?.chapters ?? [];
  select.replaceChildren(new Option("Tous les chapitres", ""));
  for (const chapter of chapters) {
    select.add(new Option(`${chapter.chapter} · ${chapter.title}`, chapter.chapter));
  }
  select.value = chapters.some((chapter) => chapter.chapter === current) ? current : "";
}

function setSettings(settings) {
  state.settings = { ...defaultSettings(), ...settings };
  syncSettingsControls();
  saveLocalSettings();
}

function syncSettingsControls() {
  const settings = state.settings ?? defaultSettings();
  $("#providerSelect").value = settings.provider;
  $("#modelInput").value = settings.model ?? "";
  $("#filterCourse").replaceChildren(new Option("Toutes les matières", ""));
  for (const course of state.courses) $("#filterCourse").add(new Option(courseName(course.course), course.course));
  $("#filterCourse").value = settings.course ?? "";
  selectedChapterOptions($("#filterChapter"), settings.course, settings.chapter ?? "");
  $("#filterChapter").value = settings.chapter ?? "";
  $("#topK").value = settings.topK;
  $("#topKValue").textContent = settings.topK;
  $("#rerankToggle").checked = settings.rerank;
  $("#modeSelect").value = settings.mode;
  $("#memoryToggle").checked = settings.memoryEnabled;
  $("#summaryToggle").checked = settings.summarize;
  updateModelOptions(settings.provider);
}

function updateModelOptions(provider) {
  const options = $("#modelOptions");
  options.replaceChildren();
  const defaults = state.models[provider] ? [state.models[provider]] : [];
  const presets = provider === "gemini"
    ? ["gemini-2.5-flash", "gemini-2.5-pro"]
    : ["llama-3.3-70b-versatile", "openai/gpt-oss-20b"];
  for (const model of new Set([...defaults, ...presets])) options.append(new Option(model, model));
}

async function loadCourses() {
  const data = await request("/api/courses");
  state.courses = data.courses ?? [];
  const courseList = $("#courseList");
  courseList.replaceChildren();
  for (const course of state.courses) {
    const button = el("button", "course-link");
    const mark = el("span", "course-mark", courseName(course.course).slice(0, 1).toUpperCase());
    const label = el("span", "", courseName(course.course));
    label.append(el("small", "", `${course.chapters.length} chapitre${course.chapters.length === 1 ? "" : "s"}`));
    button.append(mark, label);
    button.addEventListener("click", () => {
      $("#conversationCourseFilter").value = course.course;
      loadConversations(course.course);
      document.body.classList.remove("menu-open");
    });
    courseList.append(button);
  }

  $("#quizCourse").replaceChildren(new Option("Choisir une matière", ""));
  for (const course of state.courses) $("#quizCourse").add(new Option(courseName(course.course), course.course));
  const courseOptions = $("#ingestCourseOptions");
  courseOptions.replaceChildren();
  for (const course of state.courses) courseOptions.append(new Option(course.course, course.course));
  $("#filterCourse").replaceChildren(new Option("Toutes les matières", ""));
  for (const course of state.courses) $("#filterCourse").add(new Option(courseName(course.course), course.course));
  $("#conversationCourseFilter").replaceChildren(new Option("Toutes les matières", ""));
  for (const course of state.courses) $("#conversationCourseFilter").add(new Option(courseName(course.course), course.course));
  syncSettingsControls();
}

async function loadPdfFiles(selectedPath = $("#pdfFile").value) {
  const { files } = await request("/api/pdf-files");
  const select = $("#pdfFile");
  select.replaceChildren(new Option(files.length ? "Choisir un fichier PDF" : "Aucun PDF dans data/", ""));
  for (const file of files) select.add(new Option(file, file));
  if (files.includes(selectedPath)) select.value = selectedPath;
  updateIngestionMode(state.ingestionMode);
}

function updateIngestionMode(mode) {
  state.ingestionMode = mode;
  const upload = mode === "upload";
  $("#existingPdfPanel").hidden = upload;
  $("#uploadPdfPanel").hidden = !upload;
  $("#pdfFile").required = !upload;
  $("#pdfUploadFile").required = upload;
  document.querySelectorAll("[data-ingestion-source]").forEach((button) => {
    const active = button.dataset.ingestionSource === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function showSelectedUpload(file) {
  const status = $("#ingestStatus");
  if (!file) {
    $("#uploadFileName").textContent = "PDF uniquement · 25 Mo maximum";
    status.textContent = "";
    return false;
  }
  if (!/\.pdf$/i.test(file.name)) {
    status.textContent = "Choisis un fichier avec l’extension .pdf.";
  } else if (file.type !== "application/pdf") {
    status.textContent = "Le type MIME du fichier doit être application/pdf.";
  } else if (file.size === 0) {
    status.textContent = "Le fichier PDF est vide.";
  } else if (file.size > MAX_UPLOAD_BYTES) {
    status.textContent = "Le fichier dépasse la limite de 25 Mo.";
  } else {
    $("#uploadFileName").textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} Mo`;
    status.textContent = "";
    const match = file.name.match(/^chap(?:itre)?[\s_-]*(\d+)/i);
    if (match && !$("#ingestChapter").value) {
      $("#ingestChapter").value = `chap${match[1].padStart(2, "0")}`;
    }
    if (!$("#ingestTitle").value) {
      $("#ingestTitle").value = file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ");
    }
    return true;
  }
  $("#uploadFileName").textContent = "Fichier non valide · sélectionne un autre PDF";
  $("#pdfUploadFile").value = "";
  return false;
}

function askAboutDocument(course, chapter, title) {
  if (!state.conversationId) void newConversation();
  setSettings({ ...readSettings(), course, chapter });
  void saveSettings();
  $("#settingsPanel").hidden = true;
  $("#messageInput").value = `Aide-moi à réviser ${title || chapter} à partir de mon cours.`;
  $("#messageInput").focus();
}

async function loadConversations(course = "") {
  const query = course ? `?course=${encodeURIComponent(course)}` : "";
  state.conversations = await request(`/api/conversations${query}`);
  renderConversations();
}

function renderConversations() {
  const list = $("#conversationList");
  list.replaceChildren();
  $("#conversationCount").textContent = String(state.conversations.length);
  $("#conversationEmpty").hidden = state.conversations.length > 0;
  for (const conversation of state.conversations) {
    const item = el("div", `conversation-item${conversation.id === state.conversationId ? " active" : ""}`);
    const open = el("button", "conversation-open", conversation.title || "Nouvelle conversation");
    open.title = conversation.title || "";
    open.addEventListener("click", () => loadConversation(conversation.id));
    const rename = el("button", "conversation-action", "✎");
    rename.title = "Renommer";
    rename.addEventListener("click", async () => {
      const title = window.prompt("Nouveau nom de conversation", conversation.title);
      if (!title?.trim()) return;
      try {
        await request(`/api/conversations/${conversation.id}`, {
          method: "PATCH", body: JSON.stringify({ title: title.trim() }),
        });
        await loadConversations($("#conversationCourseFilter").value);
        if (state.conversationId === conversation.id) $("#conversationTitle").textContent = title.trim();
      } catch (error) { showError(error.message); }
    });
    const remove = el("button", "conversation-action", "×");
    remove.title = "Supprimer";
    remove.addEventListener("click", async () => {
      if (!window.confirm("Supprimer cette conversation et son historique ?")) return;
      try {
        await request(`/api/conversations/${conversation.id}`, { method: "DELETE" });
        if (state.conversationId === conversation.id) newConversation();
        await loadConversations($("#conversationCourseFilter").value);
      } catch (error) { showError(error.message); }
    });
    item.append(open, rename, remove);
    list.append(item);
  }
}

function clearMessages() {
  messages.replaceChildren();
  welcome.hidden = false;
  $("#chatError").hidden = true;
}

function showError(message) {
  const box = $("#chatError");
  box.textContent = message;
  box.hidden = false;
}

function addMessage(message, { pending = false } = {}) {
  welcome.hidden = true;
  const row = el("article", `message ${message.role}`);
  const avatar = el("span", "message-avatar", message.role === "assistant" ? "C" : "É");
  const content = el("div", "message-body");
  content.append(el("p", "message-meta", message.role === "assistant" ? "CourseMind" : "Vous"));
  content.append(el("div", pending ? "message-text typing" : "message-text", message.content));
  if (message.role === "assistant" && message.sources?.length) {
    const sources = el("div", "message-sources");
    for (const source of message.sources) {
      const pageEnd = source.pageEnd && source.pageEnd !== source.page ? `–${source.pageEnd}` : "";
      const chip = el("button", "source-chip", `${source.course} · ${source.chapter} · p.${source.page}${pageEnd}`);
      chip.addEventListener("click", () => openCitation(source.course, source.chapter, source.page));
      sources.append(chip);
    }
    content.append(sources);
  }
  if (message.provider) content.append(el("div", "message-provider", message.provider));
  row.append(avatar, content);
  messages.append(row);
  messages.scrollTop = messages.scrollHeight;
  return row;
}

function renderHistory(history) {
  messages.replaceChildren();
  for (const message of history) addMessage(message);
  welcome.hidden = history.length > 0;
}

async function newConversation() {
  state.conversationId = null;
  $("#conversationTitle").textContent = "Nouvelle conversation";
  clearMessages();
  renderConversations();
  $("#messageInput").focus();
}

async function loadConversation(id) {
  try {
    const data = await request(`/api/conversations/${id}/messages`);
    state.conversationId = id;
    $("#conversationTitle").textContent = data.conversation.title || "Conversation";
    setSettings(data.conversation.settings);
    renderHistory(data.messages);
    renderConversations();
    document.body.classList.remove("menu-open");
    $("#chatError").hidden = true;
  } catch (error) { showError(error.message); }
}

function readSettings() {
  const currentProvider = $("#providerSelect").value;
  const model = $("#modelInput").value.trim();
  return {
    provider: currentProvider,
    model: model || null,
    course: $("#filterCourse").value || null,
    chapter: $("#filterChapter").value || null,
    topK: Number($("#topK").value),
    rerank: $("#rerankToggle").checked,
    mode: $("#modeSelect").value,
    memoryEnabled: $("#memoryToggle").checked,
    summarize: $("#summaryToggle").checked,
  };
}

let saveTimer;
async function saveSettings() {
  const next = readSettings();
  state.settings = next;
  saveLocalSettings();
  $("#settingsStatus").textContent = "Enregistrement…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!state.conversationId) {
      $("#settingsStatus").textContent = "Préférences prêtes pour le prochain chat";
      return;
    }
    try {
      const saved = await request(`/api/conversations/${state.conversationId}`, {
        method: "PATCH", body: JSON.stringify({ settings: next }),
      });
      setSettings(saved.settings);
      $("#settingsStatus").textContent = "Configuration enregistrée";
    } catch (error) {
      $("#settingsStatus").textContent = error.message;
    }
  }, 250);
}

async function sendMessage(text) {
  if (state.busy || !text.trim()) return;
  state.busy = true;
  $("#sendButton").disabled = true;
  $("#chatError").hidden = true;
  addMessage({ role: "user", content: text });
  const pending = addMessage({ role: "assistant", content: "Je consulte tes cours…", provider: "" }, { pending: true });
  try {
    const settings = readSettings();
    const result = await request("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        message: text,
        ...(state.conversationId ? { conversationId: state.conversationId } : {}),
        settings,
      }),
    });
    state.conversationId = result.conversationId;
    setSettings(result.settings);
    pending.remove();
    addMessage({ role: "assistant", content: result.answer, sources: result.sources, provider: result.provider });
    const conversation = await request(`/api/conversations/${state.conversationId}/messages`);
    $("#conversationTitle").textContent = conversation.conversation.title || "Conversation";
    await loadConversations($("#conversationCourseFilter").value);
  } catch (error) {
    pending.remove();
    showError(error.message);
  } finally {
    state.busy = false;
    $("#sendButton").disabled = false;
    $("#messageInput").focus();
  }
}

async function openCitation(course, chapter, page) {
  const dialog = $("#sourceDialog");
  $("#sourceTitle").textContent = `${course} · ${chapter} · p.${page}`;
  $("#sourceContent").textContent = "Chargement de l’extrait…";
  dialog.showModal();
  try {
    const result = await request(`/api/citations?course=${encodeURIComponent(course)}&chapter=${encodeURIComponent(chapter)}&page=${page}`);
    const content = $("#sourceContent");
    content.replaceChildren();
    content.append(el("p", "muted", result.title));
    for (const section of result.sections) {
      content.append(el("p", "source-section", section.text));
    }
    if (!result.sections.length) content.append(el("p", "muted", "Aucun extrait disponible pour cette page."));
  } catch (error) { $("#sourceContent").textContent = error.message; }
}

function renderQuiz(result) {
  const box = el("section", "quiz-result");
  box.append(el("h3", "", `QCM · ${courseName(result.quiz.course)} · ${result.quiz.chapter}`));
  result.quiz.questions.forEach((question, index) => {
    const card = el("div", "quiz-question");
    card.append(el("strong", "", `${index + 1}. ${question.question}`));
    const choices = el("ol");
    for (const choice of question.choices) choices.append(el("li", "", choice));
    card.append(choices);
    const answer = document.createElement("details");
    answer.append(el("summary", "", "Voir la réponse et l’explication"));
    answer.append(el("p", "", `${question.choices[question.answer_index]} — ${question.explanation}`));
    card.append(answer);
    const source = el("button", "source-chip", `${question.source.course} · ${question.source.chapter} · p.${question.source.page}`);
    source.addEventListener("click", () => openCitation(question.source.course, question.source.chapter, question.source.page));
    card.append(source);
    box.append(card);
  });
  messages.append(box);
  welcome.hidden = true;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

$("#chatForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("#messageInput");
  const text = input.value.trim();
  input.value = "";
  input.style.height = "auto";
  void sendMessage(text);
});
$("#messageInput").addEventListener("input", (event) => {
  event.target.style.height = "auto";
  event.target.style.height = `${Math.min(event.target.scrollHeight, 125)}px`;
});
$("#messageInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("#chatForm").requestSubmit();
  }
});
$("#newConversation").addEventListener("click", () => {
  void newConversation();
  document.body.classList.remove("menu-open");
});
$("#conversationCourseFilter").addEventListener("change", (event) => void loadConversations(event.target.value));
$("#quizCourse").addEventListener("change", (event) => selectedChapterOptions($("#quizChapter"), event.target.value));
function updateIngestionTarget(course = $("#ingestCourse").value) {
  $("#ingestTargetFolder").textContent = course
    ? `Dossier cible : data/${course}/`
    : "Le PDF sera enregistré dans data/.";
}
$("#ingestCourse").addEventListener("input", (event) => updateIngestionTarget(event.target.value));
$("#ingestCourse").addEventListener("change", (event) => {
  updateIngestionTarget(event.target.value);
  if (!$("#ingestChapter").value) $("#ingestChapter").value = "chap01";
});
document.querySelectorAll("[data-ingestion-source]").forEach((button) => {
  button.addEventListener("click", () => updateIngestionMode(button.dataset.ingestionSource));
});
$("#pdfFile").addEventListener("change", () => {
  const name = $("#pdfFile").value.split(/[\\/]/).pop() ?? "";
  if (!name) return;
  $("#ingestTitle").value = name.replace(/\.pdf$/i, "").replace(/^chap(?:itre)?[\s_-]*\d+[\s_-]*/i, "").replace(/[_-]+/g, " ");
  const match = name.match(/^chap(?:itre)?[\s_-]*(\d+)/i);
  if (match) $("#ingestChapter").value = `chap${match[1].padStart(2, "0")}`;
});
$("#pdfUploadFile").addEventListener("change", () => showSelectedUpload($("#pdfUploadFile").files[0]));
$("#choosePdf").addEventListener("click", (event) => {
  event.stopPropagation();
  $("#pdfUploadFile").click();
});
$("#pdfDropZone").addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  $("#pdfUploadFile").click();
});
$("#pdfDropZone").addEventListener("dragover", (event) => {
  event.preventDefault();
  $("#pdfDropZone").classList.add("drag-over");
});
$("#pdfDropZone").addEventListener("dragleave", () => $("#pdfDropZone").classList.remove("drag-over"));
$("#pdfDropZone").addEventListener("drop", (event) => {
  event.preventDefault();
  $("#pdfDropZone").classList.remove("drag-over");
  const file = event.dataTransfer.files[0];
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  $("#pdfUploadFile").files = transfer.files;
  showSelectedUpload(file);
});
$("#settingsToggle").addEventListener("click", () => { $("#settingsPanel").hidden = !$("#settingsPanel").hidden; });
$("#settingsClose").addEventListener("click", () => { $("#settingsPanel").hidden = true; });
$("#providerSelect").addEventListener("change", () => {
  const provider = $("#providerSelect").value;
  $("#modelInput").value = state.models[provider] || "";
  updateModelOptions(provider);
  void saveSettings();
});
$("#modelInput").addEventListener("change", () => void saveSettings());
$("#filterCourse").addEventListener("change", (event) => {
  selectedChapterOptions($("#filterChapter"), event.target.value);
  void saveSettings();
});
$("#topK").addEventListener("input", () => {
  $("#topKValue").textContent = $("#topK").value;
  void saveSettings();
});
for (const selector of ["#filterChapter", "#rerankToggle", "#modeSelect", "#memoryToggle", "#summaryToggle"]) {
  $(selector).addEventListener("change", () => void saveSettings());
}
$("#mobileMenu").addEventListener("click", () => document.body.classList.toggle("menu-open"));
document.querySelectorAll(".suggestion").forEach((button) => {
  button.addEventListener("click", () => {
    $("#messageInput").value = button.dataset.prompt;
    $("#messageInput").focus();
  });
});

$("#quizForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = $("#quizStatus");
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  status.textContent = "Lecture du chapitre et préparation des questions…";
  try {
    const result = await request("/api/quiz", {
      method: "POST",
      body: JSON.stringify({
        course: $("#quizCourse").value,
        chapter: $("#quizChapter").value,
        n_questions: Number($("#quizCount").value),
        settings: readSettings(),
      }),
    });
    status.textContent = `Quiz prêt avec ${result.provider}.`;
    renderQuiz(result);
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});

$("#ingestForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = $("#ingestStatus");
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const metadata = {
    course: $("#ingestCourse").value,
    chapter: $("#ingestChapter").value,
    title: $("#ingestTitle").value,
  };
  const upload = state.ingestionMode === "upload";
  const file = $("#pdfUploadFile").files[0];
  if (upload && !showSelectedUpload(file)) return;
  const existingChapter = state.courses
    .find((course) => course.course === metadata.course)
    ?.chapters.some((chapter) => chapter.chapter === metadata.chapter);
  if (upload && existingChapter && !window.confirm(
    `${metadata.course} ${metadata.chapter} est déjà indexé. L’ingestion remplacera son PDF actuel. Continuer ?`,
  )) return;

  button.disabled = true;
  $("#ingestAction").replaceChildren();
  status.textContent = "Extraction du PDF et indexation des passages…";
  try {
    let result;
    if (upload) {
      const query = new URLSearchParams({ ...metadata, filename: file.name });
      const response = await fetch(`/api/ingestions/upload?${query}`, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      });
      result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Erreur ${response.status}`);
    } else {
      result = await request("/api/ingestions", {
        method: "POST",
        body: JSON.stringify({ path: $("#pdfFile").value, ...metadata }),
      });
    }
    status.textContent = result.status === "rejected"
      ? `PDF refusé : ${result.reason}`
      : result.status === "unchanged"
        ? "Ce PDF est déjà indexé, aucun recalcul nécessaire."
        : `${result.chunks} passages indexés · ${result.pages_kept} pages conservées.`;
    if (result.pages_skipped?.length) status.textContent += ` ${result.pages_skipped.length} page(s) ignorée(s).`;
    if (upload) {
      await loadPdfFiles(result.file?.path);
      $("#pdfUploadFile").value = "";
      $("#uploadFileName").textContent = "PDF uniquement · 25 Mo maximum";
    }
    if (result.status === "ingested" || result.status === "unchanged") {
      await loadCourses();
      const action = el("button", "ask-pdf-button", "Poser des questions sur ce PDF →");
      action.type = "button";
      action.addEventListener("click", () => askAboutDocument(metadata.course, metadata.chapter, metadata.title));
      $("#ingestAction").append(action);
    }
  } catch (error) {
    status.textContent = error.message;
    if (upload) await loadPdfFiles().catch(() => {});
  }
  finally { button.disabled = false; }
});

async function init() {
  try {
    const config = await request("/api/config");
    window.courseMindDefaults = config.defaults;
    state.models = config.models;
    state.settings = defaultSettings();
    await loadCourses();
    await Promise.all([loadConversations(), loadPdfFiles()]);
    syncSettingsControls();
  } catch (error) {
    showError(`CourseMind n’a pas pu charger les cours : ${error.message}`);
    $("#courseList").textContent = "Vérifie que la base PostgreSQL et le serveur MCP sont disponibles.";
  }
}

void init();
