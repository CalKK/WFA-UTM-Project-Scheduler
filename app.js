const $ = (selector) => document.querySelector(selector);
let plan;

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
  const incoming = plan.links.filter(l => l.to === id).map(l => plan.tasks.find(t => t.id === l.from)?.name).filter(Boolean);
  const outgoing = plan.links.filter(l => l.from === id).map(l => plan.tasks.find(t => t.id === l.to)?.name).filter(Boolean);
  $("#task-detail").innerHTML = `
    <h2>${task.name}</h2>
    <div class="detail-grid">
      <strong>WBS</strong><span>${task.n}</span>
      <strong>Type</strong><span>${task.kind === "ms" ? "Milestone" : "Task"}</span>
      <strong>Duration</strong><span>${task.dur} working days</span>
      <strong>Not before</strong><span>${task.nb || "—"}</span>
      <strong>Ongoing</strong><span>${task.ongoing ? "Yes" : "No"}</span>
      <strong>Assigned</strong><span>${assignedNames(task) || "—"}</span>
      <strong>Progress</strong><span>${task.pct || 0}%</span>
      <strong>Predecessors</strong><span>${incoming.join("<br>") || "—"}</span>
      <strong>Successors</strong><span>${outgoing.join("<br>") || "—"}</span>
      <strong>Notes</strong><span>${task.notes || "—"}</span>
    </div>`;
  $("#task-dialog").showModal();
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
  plan = await response.json();
  $("#plan-name").textContent = plan.meta.name;
  $("#plan-date").textContent = `Starts ${plan.meta.start} · ${plan.meta.cur} · ${plan.meta.hpd} h/day`;
  $("#download-json").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = "plan.json";
    a.download = "Strathmore WFA UTM system phase one (1).json";
    a.click();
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
}

init().catch(error => {
  document.body.innerHTML = `<main><h1>Unable to load plan</h1><p>${error.message}</p></main>`;
});
