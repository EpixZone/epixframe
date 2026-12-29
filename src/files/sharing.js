const MiB = 1024 * 1024;

// Only address the selected revision's files. A playback grant cannot
// silently change sharing. The node owns confirmation and persistence.
export function sharingPaths(link, file) {
  const prefix = "cors-" + link.address + "/";
  if (link.directory) return [prefix + "data/users/" + link.directory + "/" + link.filename];
  if (link.path) return [prefix + link.path];
  return Array.from({length: Math.ceil(file.size / MiB)}, (_, i) =>
    prefix + "data/objects/" + file.object + "/" + i + ".bin");
}

function label(state) {
  if (state.mixed) return "Partly shared";
  if (!state.sharing) return "Sharing off";
  return state.serving ? "Sharing on" : "Sharing paused";
}

function valid(state) {
  return typeof state?.sharing === "boolean" && typeof state.serving === "boolean" && typeof state.mixed === "boolean";
}

export async function addSharing(panel, frame, link, file) {
  const inner_paths = sharingPaths(link, file);
  const {signal} = file;
  let state;
  try {
    state = await frame.cmd("fileSharing", {inner_paths});
  } catch {
    return; // Older nodes have no per-file control.
  }
  if (signal.aborted || !valid(state)) return;
  const group = document.createElement("span");
  group.className = "ep-sharing";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const button = document.createElement("button");
  button.type = "button";
  group.append(status, button);
  function render() {
    status.textContent = label(state);
    group.classList.toggle("enabled", state.serving && state.sharing);
    button.textContent = state.sharing || state.mixed ? "Don’t share" : "Share";
    button.title = "Change peer sharing for this file on your node";
  }
  button.addEventListener("click", async event => {
    event.stopPropagation();
    if (button.disabled || signal.aborted) return;
    button.disabled = true;
    try {
      const result = await frame.cmd("fileSetSharing", {inner_paths, sharing: !(state.sharing || state.mixed)});
      if (!valid(result)) throw new Error("Unavailable");
      state = result;
      render();
    } catch {
      status.textContent = "Could not change sharing";
    } finally {
      button.disabled = false;
    }
  }, {signal});
  render();
  panel.querySelector(".lockr-actions").append(group);
  signal.addEventListener("abort", () => group.remove(), {once: true});
}
