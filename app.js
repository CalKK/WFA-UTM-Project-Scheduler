const $ = (selector) => document.querySelector(selector);
let plan;
const DRAFT_KEY = "wfa-phase1-plan-draft";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

const parseDate = (value) => {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
};
const isoDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const isWorkingDay = (date, holidays = []) => date.getDay() !== 0 && date.getDay() !== 6 && !holidays.includes(isoDate(date));
const addWorkingDays = (date, days, holidays = []) => {
  const result = new Date(date);
  let remaining = days;
  while (remaining > 0) {
    result.setDate(result.getDate() + 1);
    if (isWorkingDay(result, holidays)) remaining--;
  }
  return result;
};
const durationStart = (date, days, holidays = []) => {
  if (days <= 0) return new Date(date);
  let cursor = new Date(date);
  let count = 0;
  while (count < days) {
    if (isWorkingDay(cursor, holidays)) count++;
    if (count < days) cursor.setDate(cursor.getDate() + 1);
  }
  return cursor;
};

function deriveSchedule(planData) {
  const tasksById = new Map(planData.tasks.map(task => [task.id, task]));
  const predecessors = new Map(planData.tasks.map(task => [task.id, []]));
  planData.links.forEach(link => predecessors.get(link.to)?.push(link.from));
  const memo = new Map();
  const visiting = new Set();
  const holidays = planData.meta.holidays || [];

  function earliest(taskId) {
    if (memo.has(taskId)) return memo.get(taskId);
    if (visiting.has(taskId)) return parseDate(planData.meta.start);
    visiting.add(taskId);
    const task = tasksById.get(taskId);
    let candidate = parseDate(planData.meta.start);
    (predecessors.get(taskId) || []).forEach(parentId => {
      const parent = scheduleOne(parentId);
      const parentTask = tasksById.get(parentId);
      const finish = parentTask.kind === "ms" ? parent.finish : addWorkingDays(parent.finish, 1, holidays);
      if (finish > candidate) candidate = finish;
    });
    if (task.nb) {
      const notBefore = parseDate(task.nb);
      if (notBefore > candidate) candidate = notBefore;
    }
    while (!isWorkingDay(candidate, holidays)) candidate.setDate(candidate.getDate() + 1);
    visiting.delete(taskId);
    const result = { start: candidate, finish: task.kind === "ms" ? new Date(candidate) : durationStart(candidate, task.dur, holidays) };
    memo.set(taskId, result);
    return result;
  }

  function scheduleOne(taskId) {
    if (!memo.has(taskId)) earliest(taskId);
    return memo.get(taskId);
  }

  const schedule = {};
  planData.tasks.forEach(task => schedule[task.id] = scheduleOne(task.id));
  return schedule;
}

function renderStats() {
  const tasks = plan.tasks;
  const milestones = tasks.filter(t => t.kind === "ms").length;
  const assigned = new Set(tasks.flatMap(t => (t.as || []).map(a => a.n))).size;
  const totalDuration = tasks.reduce((sum, t) => sum + (t.dur || 0), 0);
  $("#stats").innerHTML = [
    ["Tasks", tasks.filter(t => t.kind === "task").length],
    ["Milestones", milestones],
    ["Resources", assigned],
    ["Work days", totalDuration]
  ].map(([label, value]) => `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`).join("");
}

function assignedNames(task) {
  return (task.as || []).map(a => `${a.n}${a.u ? ` (${a.u}%)` : ""}`).join(", ");
}

function renderTable() {
  const search = $("#task-search").value.trim().toLowerCase();
  const kind = $("#kind-filter").value;
  const rows = plan.tasks.filter(task => {
    const haystack = `${task.n} ${task.name}`.toLowerCase();
    return (!search || haystack.includes(search)) && (!kind || task.kind === kind);
  }).map(task => `
    <tr data-task="${task.id}">
      <td>${task.n}</td>
      <td><strong>${task.name}</strong></td>
      <td><span class="kind ${task.kind === "ms" ? "ms" : ""}">${task.kind === "ms" ? "Milestone" : "Task"}</span></td>
      <td>${task.dur === 0 ? "—" : `${task.dur} working days`}</td>
      <td>${task.nb || "—"}</td>
      <td>${assignedNames(task) || "—"}</td>
      <td><span class="progress"><i style="width:${task.pct || 0}%"></i></span> ${task.pct || 0}%</td>
    </tr>`).join("");
  $("#task-table").innerHTML = rows || '<tr><td colspan="7">No tasks match the filters.</td></tr>';
  document.querySelectorAll("#task-table tr[data-task]").forEach(row => row.addEventListener("click", () => showTask(row.dataset.task)));
}

function showTask(id) {
  const task = plan.tasks.find(t => t.id === id);
  if (!task) return;
  const form = $("#task-editor");
  form.elements.id.value = task.id;
  form.elements.name.value = task.name || "";
  form.elements.milestone.checked = task.kind === "ms";
  form.elements.ongoing.checked = Boolean(task.ongoing);
  form.elements.dur.value = task.dur || 0;
  form.elements.date.value = task.nb || "";
  form.elements.cost.value = task.cost || 0;
  form.elements.pct.value = task.pct || 0;
  form.elements.notes.value = task.notes || "";

  const assignments = new Map((task.as || []).map(assignment => [assignment.n, assignment.u || 0]));
  $("#resource-editor").innerHTML = plan.resources.map(resource => {
    const selected = assignments.has(resource.name);
    const allocation = selected ? (assignments.get(resource.name) || "") : "";
    return `<div class="resource-edit-row">
      <label><input type="checkbox" name="resource" value="${escapeHtml(resource.name)}" ${selected ? "checked" : ""}> ${escapeHtml(resource.name)}</label>
      <input type="number" name="allocation-${escapeHtml(resource.name)}" min="0" max="100" step="1" value="${escapeHtml(allocation)}" aria-label="${escapeHtml(resource.name)} allocation percent" title="Allocation percent">
    </div>`;
  }).join("");
  $("#task-dialog").showModal();
}

function saveTask(form) {
  const task = plan.tasks.find(item => item.id === form.elements.id.value);
  if (!task) return;
  task.name = form.elements.name.value.trim();
  task.kind = form.elements.milestone.checked ? "ms" : "task";
  task.ongoing = form.elements.ongoing.checked;
  task.dur = Number(form.elements.dur.value || 0);
  task.cost = Number(form.elements.cost.value || 0);
  task.pct = Math.min(100, Math.max(0, Number(form.elements.pct.value || 0)));
  task.notes = form.elements.notes.value;
  if (form.elements.date.value) task.nb = form.elements.date.value;
  else delete task.nb;

  task.as = [...form.querySelectorAll('input[name="resource"]:checked')].map(input => {
    const allocationInput = [...form.elements].find(element => element.name === `allocation-${input.value}`);
    return { n: input.value, u: Number(allocationInput?.value || 0) };
  });

  localStorage.setItem(DRAFT_KEY, JSON.stringify(plan));
  $("#task-dialog").close();
  renderStats();
  renderTable();
  renderTimeline();
  renderNetwork();
  renderResources();
}

function renderTimeline() {
  const schedule = deriveSchedule(plan);
  const starts = Object.values(schedule).map(v => v.start.getTime());
  const finishes = Object.values(schedule).map(v => v.finish.getTime());
  const min = Math.min(...starts);
  const max = Math.max(...finishes, min + 86400000);
  const span = max - min;
  $("#timeline-chart").innerHTML = plan.tasks.map(task => {
    const item = schedule[task.id];
    const left = ((item.start.getTime() - min) / span) * 100;
    const width = Math.max(task.kind === "ms" ? 1 : 1.5, ((item.finish.getTime() - item.start.getTime()) / span) * 100);
    return `<div class="timeline-row"><div class="timeline-label" title="${task.name}">${task.n}. ${task.name}</div><div class="timeline-track"><i class="timeline-bar ${task.kind === "ms" ? "ms" : ""}" style="left:${left}%;width:${width}%"></i></div></div>`;
  }).join("");
}

function renderNetwork() {
  const svg = $("#network");
  svg.innerHTML = "";
  const ns = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(ns, "defs");
  defs.innerHTML = '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8793a8"/></marker>';
  svg.appendChild(defs);
  const tasksById = new Map(plan.tasks.map(t => [t.id, t]));
  plan.links.forEach(link => {
    const from = tasksById.get(link.from), to = tasksById.get(link.to);
    if (!from || !to) return;
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", from.x * 1.55 + 210);
    line.setAttribute("y1", from.y + 22);
    line.setAttribute("x2", to.x * 1.55 + 210);
    line.setAttribute("y2", to.y + 22);
    line.setAttribute("stroke", "#8793a8");
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("marker-end", "url(#arrow)");
    svg.appendChild(line);
  });
  plan.tasks.forEach(task => {
    const group = document.createElementNS(ns, "g");
    group.classList.add("network-node");
    if (task.kind === "ms") group.classList.add("ms");
    group.setAttribute("transform", `translate(${task.x * 1.55 + 10},${task.y})`);
    group.innerHTML = `<rect width="200" height="44" rx="5"></rect><text x="10" y="17" class="node-title">${task.n}. ${task.name.length > 24 ? task.name.slice(0, 24) + "…" : task.name}</text><text x="10" y="34">${task.kind === "ms" ? "Milestone" : `${task.dur} working days`}</text>`;
    group.addEventListener("click", () => showTask(task.id));
    svg.appendChild(group);
  });
}

function renderResources() {
  const html = plan.resources.map(resource => {
    const tasks = plan.tasks.filter(task => (task.as || []).some(a => a.n === resource.name));
    return `<article class="resource-card"><h3>${resource.name}</h3><strong>${tasks.length} assigned tasks</strong><ul>${tasks.map(t => `<li>${t.n}. ${t.name}</li>`).join("")}</ul></article>`;
  }).join("");
  $("#resource-list").innerHTML = html;
}

async function init() {
  const response = await fetch("plan.json");
  const sourcePlan = await response.json();
  try {
    plan = JSON.parse(localStorage.getItem(DRAFT_KEY)) || sourcePlan;
  } catch {
    plan = sourcePlan;
  }
  $("#plan-name").textContent = plan.meta.name;
  $("#plan-date").textContent = `Starts ${plan.meta.start} · ${plan.meta.cur} · ${plan.meta.hpd} h/day`;
  $("#download-json").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "Strathmore WFA UTM system phase one (1) - edited.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("#reset-plan").addEventListener("click", () => {
    localStorage.removeItem(DRAFT_KEY);
    location.reload();
  });
  renderStats();
  renderTable();
  renderTimeline();
  renderNetwork();
  renderResources();

  document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
    document.querySelectorAll(".tab,.view").forEach(el => el.classList.remove("active"));
    tab.classList.add("active");
    $(`#${tab.dataset.view}`).classList.add("active");
  }));
  $("#task-search").addEventListener("input", renderTable);
  $("#kind-filter").addEventListener("change", renderTable);
  $(".dialog-close").addEventListener("click", () => $("#task-dialog").close());
  $("#cancel-edit").addEventListener("click", () => $("#task-dialog").close());
  $("#task-editor").addEventListener("submit", event => {
    event.preventDefault();
    saveTask(event.currentTarget);
  });
}

init().catch(error => {
  document.body.innerHTML = `<main><h1>Unable to load plan</h1><p>${error.message}</p></main>`;
});
