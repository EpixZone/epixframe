// These references come from the embedding Xite, never from an author's post.
// Check the installed copy first. Only a missing prerequisite can open the
// wrapper's download prompt. Declining it leaves the original file untouched.
async function installViewer(frame, provider, reader, status) {
  const {signal, localOnly} = reader;
  const href = name => "epix://" + provider.address + "/" + name + "?sha512=" + provider.pins[name];
  const script = href("pdf-viewer.js");
  try {
    await frame.loadSharedScript(script, signal);
  } catch (error) {
    if (localOnly) throw error;
    signal.throwIfAborted();
    status.textContent = "Checking the PDF viewer…";
    await frame.ensurePrerequisite(provider.address, signal);
    await frame.loadSharedScript(script, signal);
  }
  return async (file, name) => {
    await frame.loadSharedScript(href("vendor/" + file), signal);
    if (!globalThis[name]) throw new Error("The PDF library could not start.");
    return globalThis[name];
  };
}

export async function openPdf(container, reader, status, fail, provider, frame) {
  if (!provider) throw new Error("Open the original file to view this PDF.");
  try {
    status.textContent = "Opening the PDF viewer…";
    const load = await installViewer(frame, provider, reader, status);
    reader.signal.throwIfAborted();
    status.textContent = "";
    await globalThis.PdfViewer.open(container, reader, reader.signal, fail, load);
  } catch (error) {
    if (reader.signal.aborted) return;
    if (error instanceof Error && /declined|still unavailable/.test(error.message)) throw error;
    throw new Error("The pinned PDF viewer is unavailable. Check the prerequisite or open the original file.");
  }
}
