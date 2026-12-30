// A ZIP is saved as a file, never navigated to or rendered as page content.
function archiveName(name) {
  const base = name.replace(/\.zip$/i, "").replace(/[<>:"|?*]/g, "_")
    .replace(/^\.+|[. ]+$/g, "").trim();
  return (base || "download") + ".zip";
}

export async function saveArchive(reader, status) {
  const step = 1024 * 1024;
  const parts = [];
  await reader.materialize?.();
  for (let start = 0; start < reader.size; start += step) {
    reader.signal.throwIfAborted();
    status.textContent = "Downloading… " + Math.floor(100 * start / reader.size) + "%";
    parts.push(await reader.read(start, Math.min(start + step, reader.size)));
  }
  reader.signal.throwIfAborted();
  const link = document.createElement("a");
  link.download = archiveName(reader.name);
  const url = URL.createObjectURL(new Blob(parts, {type: "application/zip"}));
  link.href = url;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give the browser time to take ownership of the Blob.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}
