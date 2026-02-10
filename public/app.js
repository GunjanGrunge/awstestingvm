const osSelect = document.getElementById("osSelect");
const ramSelect = document.getElementById("ramSelect");
const freeTierCheckbox = document.getElementById("freeTierCheckbox");
const createForm = document.getElementById("createForm");
const instanceTableBody = document.getElementById("instanceTableBody");
const refreshBtn = document.getElementById("refreshBtn");
const statusMessage = document.getElementById("statusMessage");
const freeTierNote = document.getElementById("freeTierNote");

function setStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "#a01919" : "#5f6f82";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Request failed.");
  }
  return data;
}

function buildActionButton(label, handler, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (className) button.className = className;
  button.addEventListener("click", handler);
  return button;
}

function renderInstances(instances) {
  instanceTableBody.innerHTML = "";

  if (!instances.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 6;
    cell.textContent = "No instances found.";
    row.appendChild(cell);
    instanceTableBody.appendChild(row);
    return;
  }

  for (const instance of instances) {
    const row = document.createElement("tr");

    const instanceIdCell = document.createElement("td");
    instanceIdCell.textContent = instance.instanceId;

    const osCell = document.createElement("td");
    osCell.textContent = instance.os || "-";

    const typeCell = document.createElement("td");
    typeCell.textContent = instance.instanceType || "-";

    const stateCell = document.createElement("td");
    stateCell.textContent = instance.state;

    const ipCell = document.createElement("td");
    ipCell.textContent = instance.publicIp || "-";

    const actionsCell = document.createElement("td");
    actionsCell.className = "actions";

    const startBtn = buildActionButton("Start", async () => {
      await runAction(
        `/api/instances/${instance.instanceId}/start`,
        "POST",
        `Starting ${instance.instanceId}...`
      );
    });

    const stopBtn = buildActionButton("Stop", async () => {
      await runAction(
        `/api/instances/${instance.instanceId}/stop`,
        "POST",
        `Stopping ${instance.instanceId}...`
      );
    });

    const deleteBtn = buildActionButton(
      "Delete",
      async () => {
        const confirmed = window.confirm(
          "This will terminate the instance. Continue?"
        );
        if (!confirmed) return;
        await runAction(
          `/api/instances/${instance.instanceId}`,
          "DELETE",
          `Deleting ${instance.instanceId}...`
        );
      },
      "danger"
    );

    actionsCell.append(startBtn, stopBtn, deleteBtn);

    row.append(
      instanceIdCell,
      osCell,
      typeCell,
      stateCell,
      ipCell,
      actionsCell
    );
    instanceTableBody.appendChild(row);
  }
}

async function runAction(url, method, progressText) {
  try {
    setStatus(progressText);
    const result = await api(url, { method });
    setStatus(result.message || "Done.");
    await loadInstances();
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function loadOptions() {
  try {
    const data = await api("/api/options");
    osSelect.innerHTML = "";
    for (const option of data.os) {
      const node = document.createElement("option");
      node.value = option.key;
      node.textContent = option.label;
      osSelect.appendChild(node);
    }

    ramSelect.innerHTML = "";
    for (const ram of data.ramGbOptions) {
      const node = document.createElement("option");
      node.value = String(ram);
      node.textContent = `${ram} GB`;
      ramSelect.appendChild(node);
    }

    freeTierNote.textContent = data.freeTierNote;
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function loadInstances() {
  try {
    const data = await api("/api/instances");
    renderInstances(data.instances || []);
  } catch (error) {
    setStatus(error.message, true);
  }
}

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    os: osSelect.value,
    ramGb: Number(ramSelect.value),
    useFreeTier: freeTierCheckbox.checked
  };

  try {
    setStatus("Creating instance...");
    const result = await api("/api/instances/create", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    setStatus(result.message || "Instance created.");
    await loadInstances();
  } catch (error) {
    setStatus(error.message, true);
  }
});

refreshBtn.addEventListener("click", async () => {
  setStatus("Refreshing...");
  await loadInstances();
  setStatus("Updated.");
});

await loadOptions();
await loadInstances();
