// Each batch stays in memory until a trusted picker returns stable links.
// A closed session can never deliver a late result to a different draft.
const batchSize = 100;
const blocked = "Allow pop-ups for EpixNet or open Lockr again.";
const unsupported = "Use an updated local EpixNet node to attach files.";

function references(links, validAddress) {
  if (!Array.isArray(links) || !links.length || links.length > batchSize) return null;
  for (const link of links) {
    if (typeof link !== "string" || link.length > 120) return null;
    const match = /^epix:\/\/(epix1[a-z0-9]{38,58})\/\?file=[a-f0-9]{32}$/.exec(link);
    if (!match || !validAddress(match[1])) return null;
  }
  return links;
}

export function createPicker({address, getFrame, validAddress, update, insert}) {
  const queue = [];
  let frame, port, ready = false, sent = false;
  const expired = () => cancel("Connection changed. Reopen Lockr to attach files.");
  const changed = (cmd, data) => {
    if (cmd === "setSiteInfo" && data.params?.event?.[0] === "cert_changed") expired();
  };

  function display(status, percent) {
    const waiting = queue.slice(1).reduce((n, batch) => n + batch.files.length, 0);
    update({status, percent, waiting, busy: queue.length > 0, connected: !!port});
  }

  function disconnect(type) {
    if (!port) return;
    frame.off?.("closeWebsocket", expired);
    frame.off?.("request", changed);
    port.onmessage = port.onmessageerror = port.onclose = null;
    if (type) port.postMessage({type});
    port.close();
    frame = port = null;
    ready = sent = false;
  }

  function cancel(message = "") {
    disconnect("cancel");
    queue.length = 0;
    display(message);
  }

  function retry(message) {
    disconnect("cancel");
    display(message);
  }

  function request() {
    if (!ready || sent || !queue.length) return;
    const {files} = queue[0];
    sent = true;
    display(files.length ? "Check the destination in Lockr." : "Choose files in Lockr.");
    try {
      port.postMessage({type: "request", files});
    } catch {
      retry("Could not send the selected files. Try again.");
    }
  }

  function finish(data) {
    const links = references(data.links, validAddress);
    if (!links) return cancel("Lockr returned an invalid link. Nothing was attached.");
    const batch = queue.shift();
    sent = false;
    if (data.keepOpen !== true) disconnect("done");
    try {
      if (!insert(links, batch.cursor)) return cancel("Draft changed. Reopen Lockr to select the files.");
    } catch {
      return cancel("Could not insert links. Select the saved files in Lockr again.");
    }
    if (queue.length) {
      if (!port) return display("Open Lockr for the next batch.");
      return request();
    }
    const label = links.length === 1 ? "1 file attached." : links.length + " files attached.";
    display(label + (port ? " Automatic uploads on for this draft." : ""));
  }

  function receive({data}) {
    if (data?.type === "cancel") return cancel();
    if (data?.type === "unavailable") return retry(blocked);
    if (data?.type === "ready" && !ready) {
      ready = true;
      request();
      return;
    }
    if (!sent) return;
    if (data?.type === "result") return finish(data);
    if (data?.type !== "progress") return;
    const {done, total} = data;
    if (Number.isFinite(done) && Number.isFinite(total) && done >= 0 && total > 0 && done <= total) {
      const percent = Math.floor(100 * (done / total));
      display(percent === 100 ? "Finishing in Lockr…" : "Uploading · " + percent + "%", percent);
    }
  }

  function connect() {
    frame = getFrame();
    if (typeof frame?.openPicker !== "function") return retry(unsupported);
    try {
      // Keep the top-level user activation. Do not await any commands here.
      port = frame.openPicker(address);
      const current = port;
      port.onmessage = event => {
        if (current === port) receive(event);
      };
      port.onclose = () => cancel();
      port.onmessageerror = () => retry("Could not read the picker response.");
      frame.on?.("closeWebsocket", expired);
      frame.on?.("request", changed);
      display("Opening Lockr…");
    } catch (error) {
      retry(error?.message || blocked);
    }
  }

  function add(files, cursor) {
    if (!files.length && queue.length) {
      if (!port) return connect();
      return port.postMessage({type: "focus"});
    }
    if (files.some(file => file.size === 0)) return display("Choose nonempty files to attach.");
    for (let i = 0; i < files.length; i += batchSize) {
      queue.push({files: files.slice(i, i + batchSize), cursor});
    }
    if (!files.length) queue.push({files, cursor});
    if (!port) return connect();
    if (!files.length) port.postMessage({type: "focus"});
    if (sent) display("Waiting for Lockr…");
    else request();
  }

  return {add, cancel, pending: () => queue.length > 0};
}
