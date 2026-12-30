import { saveFile } from "./save.js";
import { controlDownload } from "./stream.js";

export function saveArchive(reader, status, validAddress) {
  // Even when a catalog supplied a MIME type, only save a ZIP as .zip.
  const name = (reader.name.replace(/\.zip$/i, "").trim() || "download") + ".zip";
  return saveFile({
    reader, name, controlPage: () => controlDownload(validAddress),
    progress(done, total) {
      status.textContent = "Downloading… " + Math.floor(100 * done / total) + "%";
    }
  });
}
